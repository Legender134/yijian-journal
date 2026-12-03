import { esc } from '../controllers/renderer-state.js';

export function createTimelineBridgeActions(runtime, deps = {}) {
  const { doc, root, overlay, clearTimeout = globalThis.clearTimeout } = deps;

  async function configureBridge({ action }) {
    const result = await deps.call(action === 'bridge-install' ? 'bridgeInstall' : 'bridgeDisable');
    if (!result.cancelled) {
      runtime.environment = result.environment;
      deps.render(true);
      deps.toast(action === 'bridge-install' ? '组件已接入，请重启游戏' : '游戏接入已停用，历史副本保留');
    }
  }

  async function updateTimelineNode({ action, id, target }) {
    const drawer = runtime.currentDrawer;
    if (drawer?.type !== 'timeline' || drawer.data.record.id !== id)
      throw Error('节点预览已变更，请重新选择');
    if (runtime.submittingNodes.has(id)) throw Error('这个节点正在保存，请稍候');
    if (action === 'timeline-edit-save' && drawer.data.draftConflict)
      throw Error('请先转存保留的输入，再继续编辑');
    const r = drawer.data.record;
    const bookmarkFormDraft =
      action === 'timeline-bookmark'
        ? {
            label: doc.querySelector('#timeline-label')?.value ?? drawer.data.draft?.label ?? r.label ?? '',
            note: doc.querySelector('#timeline-note')?.value ?? drawer.data.draft?.note ?? r.note ?? '',
          }
        : null;
    const value =
      action === 'timeline-bookmark'
        ? { bookmarked: !(r.bookmarked === true || (r.kind === 'manual' && r.bookmarked !== false)) }
        : {
            label: doc.querySelector('#timeline-label').value,
            note: doc.querySelector('#timeline-note').value,
          };
    if (target?.dataset.retain === 'true') value.bookmarked = true;
    const controls = [
      ...overlay.querySelectorAll(
        '#timeline-label,#timeline-note,[data-action="timeline-edit-save"],[data-action="timeline-bookmark"],[data-action="timeline-draft-discard"]',
      ),
    ];
    runtime.submittingNodes.add(id);
    for (const control of controls) control.disabled = true;
    try {
      await deps.captureNodeDraft().catch(() => {});
      const result = await deps.call(
        'timelineUpdate',
        id,
        value,
        { label: r.label || '', note: r.note || '' },
        drawer.data.observedDraft,
      );
      const pending = runtime.pendingNodeDrafts.get(id);
      if (action === 'timeline-edit-save' && pending?.label === value.label && pending?.note === value.note)
        deps.removePendingNodeDraft(id);
      runtime.environment = result.environment;
      deps.render(true);
      const completedDrawer = runtime.currentDrawer;
      if (completedDrawer?.type === 'timeline' && completedDrawer.data.record.id === id) {
        const inspected = await deps.call('timelineInspect', id);
        if (runtime.currentDrawer === completedDrawer) {
          runtime.currentDrawer = null;
          deps.rememberDrawer({ type: 'timeline', data: inspected }, true);
          deps.showOverlay(deps.timelineViews.preview(inspected), true);
        }
      }
      deps.toast(
        action === 'timeline-bookmark'
          ? value.bookmarked
            ? '已收藏，节点单独保留'
            : '已取消收藏，后续参与轮换'
          : '名称与备注已保存',
      );
    } catch (error) {
      if (!deps.isNodeEditConflict(error)) throw error;
      if (action === 'timeline-edit-save' || drawer.data.draft) {
        const pendingLocal = runtime.pendingNodeDrafts.get(id);
        const local =
          action === 'timeline-edit-save'
            ? value
            : pendingLocal || {
                label: bookmarkFormDraft?.label ?? drawer.data.draft.label,
                note: bookmarkFormDraft?.note ?? drawer.data.draft.note,
              };
        runtime.pendingNodeDrafts.set(id, { label: local.label, note: local.note });
        runtime.pendingNodeDraftBases.set(id, { label: r.label || '', note: r.note || '' });
        runtime.pendingNodeDraftOwners.set(id, drawer.data);
      }
      await deps.reloadTimelineDrawer(drawer);
      deps.toast('另一窗口已更新，未保存的输入仍保留', true);
    } finally {
      runtime.submittingNodes.delete(id);
      for (const control of controls) if (control.isConnected) control.disabled = false;
      deps.nodeControlsDisabled(id, false);
    }
  }

  return [
    [
      'updates',
      () => {
        deps.modal('软件更新', '', deps.updatePanel(), '', false, '关闭');
      },
    ],
    [
      'update-check',
      async () => {
        deps.renderUpdateStatus(await deps.call('checkUpdates'));
      },
    ],
    [
      'update-download',
      async () => {
        deps.renderUpdateStatus(await deps.call('downloadUpdate'));
      },
    ],
    [
      'update-cancel',
      async () => {
        deps.renderUpdateStatus(await deps.call('cancelUpdate'));
      },
    ],
    [
      'update-auto',
      async () => {
        await deps.mutation({
          type: 'settings',
          value: { checkUpdatesOnStart: runtime.state.settings.checkUpdatesOnStart === false },
        });
        deps.renderUpdateStatus();
      },
    ],
    [
      'update-install',
      async ({ target }) => {
        if (target) target.disabled = true;
        try {
          const result = await deps.call('installUpdate');
          if (!result.restarting) deps.toast('已取消重启，下载的更新继续保留');
        } finally {
          if (target?.isConnected) target.disabled = false;
        }
      },
    ],
    [
      'start-assistance',
      async () => {
        if (runtime.startingAssistance) return;
        runtime.startingAssistance = true;
        runtime.assistanceError = '';
        deps.render(true);
        try {
          const result = await deps.call('startAssistance');
          if (!result.cancelled) {
            runtime.state = result.state;
            runtime.environment = result.environment;
            deps.toast(
              result.launchOnly
                ? '已开始游戏，以后将直接启动；自动存档可稍后开启'
                : '已准备好，进入游戏后会自动留住进度',
            );
          }
        } catch (error) {
          runtime.assistanceError = error.message;
          deps.toast(error.message, true);
        } finally {
          runtime.startingAssistance = false;
          await deps.refresh();
        }
      },
    ],
    ['bridge-install', configureBridge],
    ['bridge-disable', configureBridge],
    [
      'timeline-toggle',
      async () => {
        const result = await deps.call('timelineConfigure', {
          enabled: !runtime.environment.timeline.enabled,
          interval: Number(doc.querySelector('#timeline-interval').value),
        });
        if (!result.cancelled) {
          runtime.environment = result.environment;
          deps.render(true);
          deps.toast(
            runtime.environment.timeline.enabled ? '时间线已开启，可保存时自动记录' : '时间线自动保存已关闭',
          );
        }
      },
    ],
    [
      'timeline-save',
      async ({ id }) => {
        deps.toast('正在通过游戏保存进度…');
        const result = await deps.call('timelineSave');
        if (id === 'attempt') {
          const updated = await deps.call('timelineUpdate', result.record.id, {
            bookmarked: true,
            label: '尝试起点 · ' + new Date().toLocaleString('zh-CN'),
            note: '重复尝试时，从这个收藏节点读回。返回入口只代表最近一次读档前。',
          });
          result.environment = updated.environment;
        }
        runtime.environment = result.environment;
        deps.render(true);
        deps.toast(
          id === 'attempt' ? '尝试起点已收藏，可反复从这里读回' : '游戏进度已保存并收藏，历史副本校验通过',
        );
      },
    ],
    [
      'timeline-preview',
      async ({ id }) => {
        const request = runtime.handbookRequest,
          token = ++runtime.detailRequest,
          profileId = deps.profile().id;
        const result = await deps.call('timelineInspect', id);
        if (
          request !== runtime.handbookRequest ||
          token !== runtime.detailRequest ||
          profileId !== deps.profile().id
        )
          return;
        deps.rememberDrawer({ type: 'timeline', data: result });
        deps.showOverlay(deps.timelineViews.preview(result), true);
      },
    ],
    [
      'timeline-load',
      async ({ id }) => {
        if (runtime.timelineLoadInFlight) throw Error('正在确认或执行上一次读档，请等待完成');
        runtime.timelineLoadInFlight = true;
        deps.updateHealth(runtime.environment.health);
        try {
          const result = await deps.call('timelineLoad', id);
          if (!result.cancelled) {
            runtime.environment = result.environment;
            deps.closeOverlay();
            deps.render(true);
            deps.toast('历史进度已读入，读档前进度和完整保护副本已保留');
          }
        } finally {
          runtime.timelineLoadInFlight = false;
          deps.updateHealth(runtime.environment.health);
        }
      },
    ],
    [
      'timeline-target',
      ({ id }) => {
        runtime.timelineView.target = Number(id);
        deps.render(true);
      },
    ],
    [
      'timeline-reload',
      async ({ id }) => {
        if (runtime.currentDrawer?.type !== 'timeline' || runtime.currentDrawer.data.record.id !== id)
          throw Error('节点预览已变更，请重新选择');
        await deps.captureNodeDraft().catch(() => {});
        await deps.reloadTimelineDrawer();
      },
    ],
    [
      'node-pending-review',
      async ({ id }) => {
        const value = runtime.pendingNodeDrafts.get(id);
        if (!value) throw Error('这份输入已不在待保存列表');
        const request = runtime.handbookRequest,
          token = ++runtime.detailRequest,
          profileId = deps.profile().id,
          drawer = runtime.currentDrawer,
          presentation = overlay.firstElementChild;
        const stillCurrent = () =>
          request === runtime.handbookRequest &&
          token === runtime.detailRequest &&
          profileId === deps.profile().id &&
          runtime.currentDrawer === drawer &&
          overlay.firstElementChild === presentation &&
          runtime.pendingNodeDrafts.get(id) === value;
        let result;
        try {
          result = await deps.call('timelineInspect', id);
        } catch {
          if (!stillCurrent()) return;
          deps.modal(
            '未保存的节点输入',
            '原节点暂不可读，输入仍保留。',
            '<p class="preserve-text">' + esc(value.label + String.fromCharCode(10) + value.note) + '</p>',
            deps.act('node-pending-to-note', '转存到随手记', 'btn primary', id),
          );
          return;
        }
        if (!stillCurrent()) return;
        runtime.currentDrawer = null;
        deps.rememberDrawer({ type: 'timeline', data: result });
        deps.showOverlay(deps.timelineViews.preview(result), true);
      },
    ],
    [
      'node-pending-discard',
      async ({ id }) => {
        await runtime.nodeDraftQueue.catch(() => {});
        deps.removePendingNodeDraft(id);
        if (runtime.currentDrawer?.type === 'timeline' && runtime.currentDrawer.data.record.id === id)
          await deps.reloadTimelineDrawer();
        deps.toast('已放弃这份未保存输入');
      },
    ],
    [
      'node-pending-to-note',
      async ({ id }) => {
        await runtime.nodeDraftQueue.catch(() => {});
        const value = runtime.pendingNodeDrafts.get(id),
          drawer = runtime.currentDrawer,
          profileId = deps.profile().id;
        if (!value) throw Error('这份输入已不在待保存列表');
        await deps.saveNote(profileId);
        const owner = runtime.state.profiles.find((p) => p.id === profileId);
        if (!owner) throw Error('原周目已不存在，输入仍然保留');
        await deps.mutation({
          type: 'note',
          profileId,
          value: owner.notes + '\n\n节点未保存输入\n' + value.label + '\n' + value.note,
        });
        if (runtime.pendingNodeDrafts.get(id) === value) deps.removePendingNodeDraft(id);
        if (runtime.currentDrawer === drawer && drawer?.type === 'timeline' && drawer.data.record.id === id)
          await deps.reloadTimelineDrawer(drawer);
        deps.toast('输入已转存到随手记');
      },
    ],
    [
      'node-draft-review',
      async ({ id }) => {
        const draft = runtime.environment.activity?.drafts[id];
        if (!draft) throw Error('草稿已不存在，请刷新');
        if (runtime.environment.timeline.history.some((r) => r.id === id))
          await deps.handle('timeline-preview', id);
        else
          deps.modal(
            '找回节点草稿',
            '这个节点已不在当前时间线中，草稿文字仍然保留。',
            `<p class="preserve-text">${esc(draft.label)}\n${esc(draft.note)}</p>`,
            deps.act('node-draft-to-note', '转存到本周目随手记', 'btn primary', id),
          );
      },
    ],
    [
      'node-draft-to-note',
      async ({ id }) => {
        const draft = runtime.environment.activity?.drafts[id];
        if (!draft) throw Error('草稿已不存在');
        await deps.saveNote();
        await deps.mutation({
          type: 'note',
          value: deps.profile().notes + '\n\n' + draft.label + '\n' + draft.note,
        });
        deps.closeOverlay();
        deps.toast('草稿文字已转存，原草稿仍然保留');
      },
    ],
    [
      'node-draft-remove',
      async ({ id }) => {
        await runtime.nodeDraftQueue.catch(() => {});
        const activity = await deps.call(
          'nodeDraft',
          id,
          null,
          undefined,
          runtime.environment.activity?.drafts[id] || null,
        );
        runtime.environment.activity = activity;
        deps.removePendingNodeDraft(id);
        await deps.flushNodeDrafts().catch((e) => deps.toast('仍有草稿未保存：' + e.message, true));
        deps.render(true);
        deps.toast('这份草稿已放弃');
      },
    ],
    [
      'timeline-draft-discard',
      async ({ id }) => {
        const drawer = runtime.currentDrawer;
        await runtime.nodeDraftQueue.catch(() => {});
        try {
          const activity = await deps.call(
            'nodeDraft',
            id,
            null,
            undefined,
            drawer.data.observedDraft,
          );
          runtime.environment.activity = activity;
        } catch (error) {
          if (!deps.isNodeEditConflict(error)) throw error;
          deps.removePendingNodeDraft(id);
          await deps.reloadTimelineDrawer(drawer);
          deps.toast('另一窗口已更新，较新的草稿仍保留', true);
          return;
        }
        deps.removePendingNodeDraft(id);
        drawer.data.draft = null;
        if (runtime.currentDrawer === drawer) await deps.reloadTimelineDrawer(drawer);
        deps.toast('已放弃这份草稿');
      },
    ],
    [
      'save-feedback',
      async () => {
        await deps.mutation({
          type: 'settings',
          value: { saveFeedback: !runtime.state.settings.saveFeedback },
        });
      },
    ],
    [
      'timeline-page',
      ({ id }) => {
        runtime.timelineView.page = Math.max(0, Number(id) || 0);
        deps.render(true);
      },
    ],
    ['timeline-bookmark', updateTimelineNode],
    ['timeline-edit-save', updateTimelineNode],
    [
      'shortcuts-save',
      async () => {
        const result = await deps.call('configureShortcuts', {
          save: doc.querySelector('#shortcut-save').value,
          history: doc.querySelector('#shortcut-history').value,
        });
        runtime.state = result.state;
        runtime.environment = result.environment;
        deps.render(true);
        deps.toast('快捷键设置已保存');
        runtime.shortcutDrafts = {};
        deps.render(true);
      },
    ],
    [
      'window-quit',
      async () => {
        if (await deps.prepareQuit()) await deps.call('window', 'quit');
      },
    ],
    [
      'reading-scale-reset',
      async () => {
        await deps.changeReadingScale('reset');
      },
    ],
    [
      'window-quit-discard',
      async () => {
        await runtime.nodeDraftQueue.catch(() => {});
        await runtime.journalDraftQueue.catch(() => {});
        await runtime.intentDraftQueue.catch(() => {});
        clearTimeout(runtime.journalDraftTimer);
        clearTimeout(runtime.intentDraftTimer);
        if (runtime.activeIntentEditor) runtime.activeIntentEditor.committed = true;
        for (const editor of runtime.itineraryIntentEditors.values()) editor.committed = true;
        runtime.pendingIntentDrafts.clear();
        runtime.pendingJournalDrafts.clear();
        runtime.pendingNodeDrafts.clear();
        runtime.pendingNodeDraftBases.clear();
        runtime.pendingNodeDraftOwners.clear();
        await Promise.all([...runtime.drafts.keys()].map(deps.saveNote));
        await deps.call('window', 'quit');
      },
    ],
    [
      'timeline-recover',
      async () => {
        const result = await deps.call('timelineRecover');
        runtime.environment = result.environment;
        deps.render(true);
        deps.toast('中断记录已核对，自动保存保持关闭');
      },
    ],
    [
      'launch',
      async () => {
        await deps.call('launchGame');
        deps.toast('已请求 Steam 启动逸剑风云决');
      },
    ],
    [
      'compact',
      async () => {
        await deps.saveNote();
        await deps.call('compact');
      },
    ],
    [
      'window-layout-reset',
      async () => {
        await deps.call('window', 'reset-layout');
        if (overlay.querySelector('[data-companion-layout]')) deps.closeOverlay();
        deps.toast(runtime.compact ? '随行窗口已恢复默认布局' : '主窗口已恢复默认布局');
      },
    ],
    [
      'companion-display',
      () => {
        const selected = new Set(
          runtime.state.settings.companionSections || ['advice', 'opportunities', 'milestones'],
        );
        deps.modal(
          '随行首页显示什么',
          '当前行动与关键提醒始终保留；其他内容按你的习惯选择。',
          [
            ['advice', '顺路建议'],
            ['opportunities', '未接任务线索'],
            ['milestones', '下一主线节点与阶段变化'],
          ]
            .map(
              ([key, label]) =>
                `<label class="companion-section-option"><input type="checkbox" id="companion-section-${key}" ${selected.has(key) ? 'checked' : ''}>${label}</label>`,
            )
            .join(''),
          deps.act('companion-display-save', '保存显示偏好', 'btn primary'),
        );
      },
    ],
    [
      'companion-display-save',
      async () => {
        const companionSections = ['advice', 'opportunities', 'milestones'].filter(
          (key) => overlay.querySelector('#companion-section-' + key)?.checked,
        );
        await deps.mutation({ type: 'settings', value: { companionSections } });
        deps.closeOverlay();
      },
    ],
    [
      'companion-collapse',
      async () => {
        deps.closeOverlay();
        await deps.call('companionCollapse');
      },
    ],
    [
      'companion-tuck',
      async () => {
        runtime.companionTuckedScroll = root.querySelector('.compact-body')?.scrollTop || 0;
        if (overlay.firstChild) deps.closeOverlay();
        await deps.call('window', 'tuck');
      },
    ],
    [
      'companion-untuck',
      async () => {
        await deps.call('window', 'untuck');
      },
    ],
    [
      'companion-enabled',
      async () => {
        await deps.mutation({
          type: 'settings',
          value: { companionEnabled: runtime.state.settings.companionEnabled === false },
        });
      },
    ],
    [
      'companion-layout',
      () => {
        deps.modal(
          '随行布局与显示',
          '拖动标题栏移动，拖动边缘调整大小；随行会记住你选的位置。',
          `<div data-companion-layout><div class="row wrap mb">${deps.act('navigate', '备料清单', 'btn', 'materials', 'bag')}${deps.act('navigate', '地图', 'btn', 'world', 'map')}</div><p class="small muted">恢复默认仅调整窗口的位置与大小。</p>${deps.act('window-layout-reset', '恢复默认位置与大小', 'btn', '', 'reset')}${deps.act('companion-display', '选择首页内容', 'btn', '', 'eye')}${deps.act('navigate', '设置', 'btn', 'settings', 'settings')}${deps.act('updates', '软件更新', 'btn', '', 'download')}</div>`,
          '',
        );
      },
    ],
    [
      'window-minimize',
      async () => {
        await deps.saveNote();
        await deps.call('window', 'minimize');
      },
    ],
    [
      'window-maximize',
      async () => {
        await deps.call('window', 'maximize');
      },
    ],
    [
      'window-close',
      async () => {
        await deps.flushAllDrafts();
        await deps.call('window', 'close');
      },
    ],
  ];
}
