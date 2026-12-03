import { when, esc } from '../controllers/renderer-state.js';

export function createSavesProtectionActions(runtime, deps = {}) {
  const { doc, overlay } = deps;

  async function setBackupLock({ action, id }) {
    const result = await deps.call('lockBackup', id, action === 'backup-lock');
    if (!result.cancelled) {
      runtime.environment = result.environment;
      deps.render(true);
      deps.toast(result.locked ? '这份副本已锁定' : '这份副本已解锁，原件继续保留');
    }
  }

  async function finishBackupCleanup({ action, id }) {
    try {
      const result = await deps.call(
        'recoverBackupCleanup',
        id,
        action === 'backup-cleanup-rollback' ? 'rollback' : 'finish',
      );
      if (!result.cancelled) {
        runtime.environment = result.environment;
        deps.toast(
          result.phase === 'rolled-back' ? '全部暂存副本已放回列表' : '这批副本清理已完成，导出留底继续保留',
        );
      }
    } finally {
      await deps.refresh();
    }
  }

  async function inspectProtectionRecord({ action, id }) {
    const history = runtime.protectionView.history;
    if (!history) throw Error('请先打开离线档案');
    const file = await deps.call(
      'protectionInspect',
      history.id,
      action === 'protection-backup-inspect' ? 'backup' : 'timeline',
      action === 'protection-backup-inspect' ? runtime.protectionView.backupId : id,
      action === 'protection-backup-inspect' ? id : undefined,
    );
    if (runtime.protectionView.history !== history || runtime.route !== 'archives') return;
    deps.showOverlay(deps.protectionViews.preview(file), true);
  }

  async function importProtection({ action }) {
    await deps.saveNote();
    const mode = action === 'protection-import-volumes' ? 'directory' : 'files';
    let result;
    try {
      result = await deps.call('importProtection', mode);
    } catch (error) {
      if (error.code === 'PROTECTION_NOT_STARTED') {
        deps.toast(error.message, true);
        return;
      }
      const checksum = error.code === 'PROTECTION_CHECKSUM_MISMATCH';
      const failure = {
        message: checksum
          ? '保护包校验失败，文件可能损坏或没有复制完整。'
          : error.code === 'PROTECTION_FORMAT_UNSUPPORTED'
            ? '这不是逸剑手札保护包。请选择由“导出全部保护资料”生成的文件；若是分卷目录，请使用“导入分卷目录”。'
            : error.code === 'PROTECTION_PACKAGE_TRUNCATED'
              ? '保护包没有复制完整或已损坏，请重新复制完整原包；分卷需要带齐整个目录。'
              : error.code === 'PROTECTION_METADATA_INVALID'
                ? '保护包里的资料清单损坏或不完整，请重新复制完整保护包。'
                : /[\u3400-\u9fff]/.test(error.message)
                  ? error.message
                  : '未能导入这份保护资料，请查看详情并核对文件。',
        diagnostic: error.message,
        mode,
      };
      runtime.protectionView.importFailure = failure;
      runtime.route = 'archives';
      await deps.loadProtectionList();
      if (runtime.protectionView.importFailure === failure) deps.toast(failure.message, true);
      return;
    }
    if (!result.cancelled) {
      runtime.protectionView.importFailure = null;
      runtime.protectionView.archives = result.archives;
      runtime.protectionView.retainedUnverifiedArchives = result.retainedUnverifiedArchives || [];
      runtime.protectionView.loaded = true;
      runtime.protectionView.history = await deps.call('protectionHistory', result.id);
      runtime.protectionView.backupId = '';
      runtime.protectionView.journalProfileId = '';
      runtime.historyJournalView = { query: '', from: '', to: '', kind: '', tag: '', page: 1 };
      runtime.protectionView.nodePage = 0;
      runtime.route = 'archives';
      deps.render();
      deps.toast(
        `离线档案已保存${result.historicalArchives ? `，含 ${result.historicalArchives} 份以前的档案` : ''}${result.reusedArchives ? `；${result.reusedArchives} 份已存档案校验后沿用` : ''}${result.retainedUnverifiedArchives?.length ? `；${result.retainedUnverifiedArchives.length} 份未通过校验的旧档案原样保留，已另存可用档案` : ''}。当前手札与游戏进度未改动`,
      );
    }
  }

  return [
    [
      'save-slot',
      async ({ readingRequest }) => {
        const profileId = deps.profile().id,
          previousOverlay = overlay.firstChild;
        const stillCurrent = () =>
          readingRequest === runtime.handbookRequest &&
          profileId === deps.profile().id &&
          overlay.firstChild === previousOverlay &&
          !runtime.handbookSuspended;
        let fresh;
        try {
          fresh = await deps.call('refresh');
        } catch (error) {
          if (stillCurrent()) throw error;
          return;
        }
        if (!stillCurrent()) return;
        deps.saveSlotModal(fresh.saves.files);
      },
    ],
    [
      'save-slot-save',
      async () => {
        {
          const value = doc.querySelector('#save-slot-select').value;
          await deps.mutation({
            type: 'save-slot',
            value: ['@none', '@latest'].includes(value) ? '' : value,
            mode: value === '@none' ? 'none' : value === '@latest' ? 'latest' : 'slot',
          });
        }
        runtime.referenceSaveName = undefined;
        runtime.referenceSave = null;
        await deps.refresh();
        deps.closeOverlay();
        deps.toast('已更新游戏进度设置');
      },
    ],
    [
      'save-compare',
      ({ id }) => {
        deps.showComparison(id || '');
      },
    ],
    [
      'compare-run',
      async () => {
        await deps.readComparison();
      },
    ],
    [
      'compare-swap',
      async () => {
        const left = doc.querySelector('#compare-left'),
          right = doc.querySelector('#compare-right');
        [left.value, right.value] = [right.value, left.value];
        await deps.readComparison();
      },
    ],
    [
      'compare-refresh',
      async () => {
        const view = runtime.comparisonState,
          drawer = runtime.currentDrawer,
          token = ++runtime.detailRequest;
        await deps.refresh();
        if (
          token === runtime.detailRequest &&
          runtime.currentDrawer === drawer &&
          runtime.comparisonState === view
        )
          deps.showComparison('', { ...view, result: null });
      },
    ],
    [
      'compare-filter',
      ({ id }) => {
        if (runtime.comparisonState?.result) {
          runtime.comparisonState.filter = id;
          overlay
            .querySelectorAll('[data-action="compare-filter"]')
            .forEach((button) => button.classList.toggle('active', button.dataset.id === id));
          doc.querySelector('#compare-inventory-results').innerHTML = deps.comparisonViews.inventory(
            runtime.comparisonState.result,
            runtime.gameIndex,
            runtime.comparisonState.query,
            id,
          );
        }
      },
    ],
    [
      'save-detail',
      async ({ id }) => {
        const request = runtime.handbookRequest,
          token = ++runtime.detailRequest,
          profileId = deps.profile().id;
        const result = await deps.call('saveDetails', id);
        if (
          request !== runtime.handbookRequest ||
          token !== runtime.detailRequest ||
          profileId !== deps.profile().id
        )
          return;
        runtime.selectedSave = result;
        deps.rememberDrawer({ type: 'save', data: result });
        deps.showOverlay(deps.gameViews.saveDetail(result, runtime.gameIndex), true);
      },
    ],
    [
      'save-quest-jump',
      async ({ id }) => {
        if (!runtime.environment.recent?.name) return;
        const request = runtime.handbookRequest,
          token = ++runtime.detailRequest,
          profileId = deps.profile().id;
        const result = await deps.call('saveDetails', runtime.environment.recent.name);
        if (
          request !== runtime.handbookRequest ||
          token !== runtime.detailRequest ||
          profileId !== deps.profile().id
        )
          return;
        runtime.selectedSave = result;
        deps.rememberDrawer({ type: 'save', data: result });
        deps.showOverlay(deps.gameViews.saveDetail(result, runtime.gameIndex), true);
        const section = overlay.querySelector('.save-recorded-quests');
        if (section) section.open = true;
        const target = [...overlay.querySelectorAll('[data-quest-id]')].find(
          (el) => el.dataset.questId === id,
        );
        if (target) {
          target.querySelector('details').open = true;
          target.scrollIntoView({ block: 'center' });
        } else {
          section?.scrollIntoView({ block: 'start' });
          deps.toast('这份存档的任务状态已变化，请核对当前列表');
        }
      },
    ],
    [
      'save-quest-filter',
      ({ id }) => {
        if (runtime.selectedSave?.metadata.quests)
          doc.querySelector('#save-quest-results').innerHTML = deps.gameViews.questList(
            runtime.selectedSave.metadata.quests,
            id,
            runtime.selectedSave.metadata.inventory,
            runtime.gameIndex,
          );
      },
    ],
    [
      'save-quest-goal',
      async ({ id }) => {
        const q = runtime.selectedSave?.metadata.quests?.find((q) => q.id === Number(id));
        if (!q) return;
        const steps = runtime.selectedSave.metadata.quests.filter((c) => c.parentId === q.id && c.step === 1);
        await deps.mutation({
          type: 'goal-add',
          title: q.name,
          source: { type: 'quest', id: `quest-${q.id}` },
          detail:
            `${q.description}\n${steps.map((s) => '· ' + s.name).join('\n')}\n来源：${runtime.selectedSave.name} · ${when(runtime.selectedSave.modifiedAt)}`.slice(
              0,
              2000,
            ),
        });
        deps.toast('已把这项任务记入待办');
      },
    ],
    [
      'save-recap-goal',
      async () => {
        if (!runtime.selectedSave) return;
        const m = runtime.selectedSave.metadata;
        await deps.mutation({
          type: 'goal-add',
          title: `从${m.mapName}继续出发`,
          detail: `存档：${runtime.selectedSave.name}\n保存于：${when(runtime.selectedSave.modifiedAt)}\n同行：${m.team?.map((n) => n.name).join('、') || '未知'}\n主线追踪：${m.mainQuest?.name || '未记录'}\n支线追踪：${m.quest?.name || '未记录'}`,
        });
        deps.toast('这次出发已经记进行囊');
      },
    ],
    [
      'backup',
      async () => {
        if (!runtime.state.settings.savePath && !(await deps.handle('choose-saves'))) return;
        const place =
          deps.profile().stageConfirmed === false
            ? runtime.environment.recent?.mapName || '江湖进度'
            : deps.stage().title;
        deps.modal(
          '给这一刻留个名字',
          '先确认游戏内保存已经完成。将备份当前目录中的所有文件，并逐个校验。',
          `<div class="field"><label for="backup-label">备份名称</label><input id="backup-label" maxlength="100" placeholder="例如：品剑大会前 / 北山村选择前" value="${esc(place.slice(0, 80))} · ${new Date().toLocaleDateString('zh-CN')}"></div>`,
          deps.act('backup-confirm', '创建备份', 'btn primary', '', 'download'),
        );
        doc.querySelector('#backup-label').select();
      },
    ],
    [
      'backup-confirm',
      async () => {
        const label = doc.querySelector('#backup-label').value;
        const result = await deps.call('backup', label);
        runtime.environment = result.environment;
        deps.closeOverlay();
        deps.render(true);
        deps.toast(`已备份并校验 ${result.count} 个文件`);
      },
    ],
    [
      'verify',
      async ({ id }) => {
        const result = await deps.call('verifyBackup', id);
        deps.toast(`完整性校验通过 · ${result.count} 个文件`);
      },
    ],
    [
      'backup-preview',
      async ({ id }) => {
        await deps.inspectBackupPreview(id);
      },
    ],
    [
      'backup-folder',
      async ({ id }) => {
        await deps.call('openBackup', id);
      },
    ],
    [
      'backup-rename',
      ({ id }) => {
        const b = runtime.environment.backups.find((b) => b.id === id);
        runtime.backupRenameDraft =
          runtime.currentDrawer?.type === 'backup' && runtime.currentDrawer.data.id === id
            ? {
                id,
                scroll: overlay.querySelector('.drawer-body')?.scrollTop || 0,
                history: [...runtime.drawerHistory],
              }
            : null;
        deps.modal(
          '修改备份名称',
          '更改名称不会改变备份里的存档内容。',
          `<div class="field"><label for="rename-backup">名称</label><input id="rename-backup" maxlength="100" value="${esc(b?.label || '')}"></div>`,
          deps.act('backup-rename-save', '保存名称', 'btn primary', id),
        );
      },
    ],
    [
      'backup-rename-save',
      async ({ id }) => {
        const r = await deps.call('renameBackup', id, doc.querySelector('#rename-backup').value);
        runtime.environment = r.environment;
        deps.closeOverlay();
        deps.render(true);
        deps.toast('备份名称已更新');
      },
    ],
    [
      'restore',
      async ({ id }) => {
        await deps.restoreBackupPreview(id);
      },
    ],
    [
      'recover-restore',
      async () => {
        const result = await deps.call('recoverRestore');
        if (!result.cancelled) {
          runtime.environment = result.environment;
          deps.render(true);
          deps.toast('中断的恢复已回退，安全副本仍然保留');
        }
      },
    ],
    [
      'reconnect-detected',
      async ({ id }) => {
        const result = await deps.call('useDetectedSaves', id);
        runtime.state = result.state;
        runtime.environment = result.environment;
        deps.invalidateBackupPreview('存档来源已改变，旧预览已失效。请重新校验后再恢复。');
        runtime.referenceSaveName = undefined;
        runtime.referenceSave = null;
        deps.render(true);
        deps.toast('已重新连接存档');
        return true;
      },
    ],
    [
      'choose-saves',
      async () => {
        const result = await deps.call('chooseSaves');
        if (!result.cancelled) {
          runtime.state = result.state;
          runtime.environment = result.environment;
          deps.invalidateBackupPreview('存档来源已改变，旧预览已失效。请重新校验后再恢复。');
          runtime.referenceSaveName = undefined;
          runtime.referenceSave = null;
          deps.render(true);
          deps.toast('已连接存档目录');
        }
        return !result.cancelled;
      },
    ],
    [
      'backup-recheck',
      async () => {
        await deps.call('recheckBackups');
        await deps.refresh();
      },
    ],
    [
      'refresh',
      async () => {
        await deps.refresh();
        deps.toast('已刷新本机存档');
      },
    ],
    [
      'backup-page',
      ({ id }) => {
        deps.invalidateBackupPreview('列表页已改变，旧预览已失效。请重新校验后再恢复。');
        runtime.backupView.page = Math.max(0, Number(id) || 0);
        deps.render(true);
      },
    ],
    [
      'historical-backup-page',
      ({ id }) => {
        runtime.historyBackupView.page = Math.max(0, Number(id) || 0);
        deps.render(true);
      },
    ],
    [
      'backup-selection',
      ({ id }) => {
        const selected = new Set(runtime.backupView.selected);
        if (selected.has(id)) selected.delete(id);
        else {
          if (selected.size >= 1000) throw Error('每批最多选择 1000 份，请先导出这一批');
          selected.add(id);
        }
        runtime.backupView.selected = [...selected];
        deps.render(true);
      },
    ],
    [
      'backup-select-page',
      () => {
        const filtered = deps.backupViews.filtered(runtime.environment.backups, runtime.backupView);
        const page = Math.min(runtime.backupView.page, Math.max(0, Math.ceil(filtered.length / 20) - 1));
        const selected = new Set(runtime.backupView.selected);
        for (const backup of filtered.slice(page * 20, page * 20 + 20)) selected.add(backup.id);
        if (selected.size > 1000) throw Error('每批最多选择 1000 份，请先导出这一批');
        runtime.backupView.selected = [...selected];
        deps.render(true);
      },
    ],
    [
      'backup-selection-clear',
      () => {
        runtime.backupView.selected = [];
        deps.render(true);
      },
    ],
    ['backup-lock', setBackupLock],
    ['backup-unlock', setBackupLock],
    [
      'backup-cleanup-selected',
      async () => {
        await deps.saveNote();
        const ids = [...runtime.backupView.selected];
        try {
          const result = await deps.call('cleanupBackups', ids);
          if (result.environment) runtime.environment = result.environment;
          if (!result.cancelled) {
            runtime.backupView.selected = runtime.backupView.selected.filter((id) => !ids.includes(id));
            deps.toast('所选 ' + result.count + ' 份副本已导出留底并清理');
          } else if (result.exported) deps.toast('保护包已导出，所选本机副本继续保留');
        } finally {
          await deps.refresh();
        }
      },
    ],
    ['backup-cleanup-rollback', finishBackupCleanup],
    ['backup-cleanup-finish', finishBackupCleanup],
    [
      'backup-export-selected',
      async () => {
        await deps.saveNote();
        const ids = runtime.backupView.selected.filter((id) =>
          runtime.environment.backups.some((b) => b.id === id),
        );
        const result = await deps.call('exportSelectedBackups', ids);
        if (!result.cancelled)
          deps.toast('所选 ' + result.backups.length + ' 份完整备份及手札已校验并导出，原件保留');
      },
    ],
    [
      'auto-backup',
      async () => {
        await deps.mutation({ type: 'settings', value: { autoBackup: !runtime.state.settings.autoBackup } });
        deps.toast(
          runtime.state.settings.autoBackup
            ? '完整自动备份已开启，立即检查存档，之后每分钟核对'
            : '自动备份已关闭',
        );
      },
    ],
    [
      'folder',
      async ({ id }) => {
        await deps.call('openFolder', id);
      },
    ],
    [
      'source',
      async ({ id }) => {
        await deps.call('openSource', id);
      },
    ],
    [
      'protection-open',
      async () => {
        await deps.saveNote();
        runtime.route = 'archives';
        deps.closeOverlay();
        await deps.loadProtectionList();
      },
    ],
    [
      'protection-history',
      async ({ id }) => {
        const token = ++runtime.protectionRequest;
        runtime.protectionView.error = '';
        const history = await deps.call('protectionHistory', id);
        if (token !== runtime.protectionRequest) return;
        runtime.protectionView.history = history;
        runtime.protectionView.backupId = '';
        runtime.protectionView.journalProfileId = '';
        runtime.historyJournalView = { query: '', from: '', to: '', kind: '', tag: '', page: 1 };
        runtime.protectionView.nodePage = 0;
        runtime.route = 'archives';
        deps.render();
      },
    ],
    [
      'protection-backup-select',
      ({ id }) => {
        runtime.protectionView.backupId = id;
        deps.render(true);
      },
    ],
    [
      'protection-archive-page',
      ({ id }) => {
        runtime.protectionView.archivePage = Math.max(0, Number(id) || 0);
        deps.render(true);
      },
    ],
    [
      'protection-node-page',
      ({ id }) => {
        runtime.protectionView.nodePage = Math.max(0, Number(id) || 0);
        deps.render(true);
      },
    ],
    ['protection-backup-inspect', inspectProtectionRecord],
    ['protection-node-inspect', inspectProtectionRecord],
    [
      'protection-history-export',
      async ({ id }) => {
        const result = await deps.call('exportHistoricalProtection', id);
        if (!result.cancelled)
          deps.toast(`历史保护包已校验 · ${result.backups.length} 份备份 · ${result.nodes} 个节点`);
      },
    ],
    [
      'protection-export',
      async () => {
        if (runtime.protectionView.exportResultOverride?.status === 'running') {
          deps.toast('正在导出全部保护资料，请等待本次操作完成。', true);
          return;
        }
        const request = ++runtime.protectionExportRequest;
        const previousResult = runtime.protectionView.exportResultOverride;
        deps.captureJournalDraft();
        deps.captureIntentDrafts();
        await deps.flushJournalDrafts();
        await deps.flushIntentDrafts();
        await Promise.all([...runtime.drafts.keys()].map(deps.saveNote));
        if (request !== runtime.protectionExportRequest) return;
        const attemptAt = Date.now();
        runtime.protectionView.exportResultOverride = {
          schema: 1,
          status: 'running',
          at: attemptAt,
          file: '',
          message: '本次完整导出正在选择、校验或生成中，尚未确认完成。',
        };
        deps.render(true);
        let result;
        try {
          result = await deps.call('exportProtection');
        } catch (error) {
          if (request !== runtime.protectionExportRequest) return;
          runtime.protectionView.exportResultOverride = error.exportResult || {
            schema: 1,
            status: 'failed',
            at: Date.now(),
            file: '',
            code: error.code,
            message: error.message,
            backupId: error.backupId,
            diagnostic: error.message,
            published: !!error.published,
            recordNotSaved: true,
          };
          deps.render();
          await deps.refresh().catch(() => {});
          if (request !== runtime.protectionExportRequest) return;
          deps.toast(
            error.published
              ? '保护包已生成，但结果记录未保存。请核对目标文件并查看诊断。'
              : '完整导出未完成，请查看页面中的具体原因；原件仍保留。',
            true,
          );
          return;
        }
        if (request !== runtime.protectionExportRequest) return;
        runtime.protectionView.exportResultOverride =
          result.exportResult || (result.cancelled ? previousResult : null);
        if (!result.cancelled) {
          runtime.protectionView.omittedArchives = result.omittedArchives || [];
          deps.render(true);
          await deps.refresh();
          if (request !== runtime.protectionExportRequest) return;
          deps.render(true);
          deps.toast(
            `保护包已校验${result.volumes > 1 ? ' · ' + result.volumes + ' 卷，请完整带走分卷目录' : ''} · 本机 ${result.backups.length} 份完整备份 · ${result.nodes} 个节点${result.historicalArchives ? ` · ${result.historicalArchives} 份已校验历史档案` : ''}${result.omittedArchives?.length ? ` · 未包含 ${result.omittedArchives.length} 份异常历史档案，原件仍在本机` : ''}`,
          );
        } else deps.render(true);
      },
    ],
    ['protection-import-volumes', importProtection],
    ['protection-import', importProtection],
    [
      'protection-import-error-dismiss',
      () => {
        runtime.protectionView.importFailure = null;
        deps.render();
      },
    ],
    [
      'protection-use-journal',
      async ({ id }) => {
        deps.captureJournalDraft();
        deps.captureIntentDrafts();
        await deps.flushJournalDrafts();
        await deps.flushIntentDrafts();
        await Promise.all([...runtime.drafts.keys()].map(deps.saveNote));
        const result = await deps.call('useHistoricalJournal', id);
        if (!result.cancelled) {
          runtime.state = result.state;
          await deps.refresh();
          deps.toast('历史手札已使用，替换前的本机手札副本已保留');
        }
      },
    ],
    [
      'protection-restore',
      async ({ id }) => {
        const history = runtime.protectionView.history;
        if (!history) throw Error('请先打开离线档案');
        const result = await deps.call('restoreHistoricalBackup', history.id, id);
        if (!result.cancelled) {
          runtime.environment = result.environment;
          deps.render(true);
          deps.toast('完整备份已恢复，恢复前的完整进度已保留');
        }
      },
    ],
  ];
}
