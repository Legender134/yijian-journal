'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const {
  exportComplete,
  readVolumeSet,
  previewCompleteSet,
  importCompleteSet,
} = require('../core/complete-migration.cjs');
const { exportProtection, readProtectionIndex } = require('../core/migration.cjs');
const { protectionExportReceipt, readBackupManifest } = require('../core/backup-anomalies.cjs');
const { assertPlainDirectory } = require('../core/fs-stable.cjs');
const {
  setBackupLock,
  cleanupExportedBackups,
  listPending: pendingBackupCare,
  finishPending: finishBackupCare,
  rollbackPending: rollbackBackupCare,
} = require('../core/backup-care.cjs');
const { realDirectory } = require('../core/saves.cjs');

function createProtectionJob(runtime, { broadcast }) {
  return async function protectionJob(label, work) {
    if (runtime.protectionJobPromise)
      throw Object.assign(Error('正在处理保护资料，请等待当前操作完成'), { code: 'PROTECTION_NOT_STARTED' });
    if (runtime.bridge?.busy || runtime.bridge?.loadQueued || runtime.bridge?.quiescing)
      throw Object.assign(Error('游戏存读档操作正在进行，请稍后再处理保护资料'), {
        code: 'PROTECTION_NOT_STARTED',
      });
    if (runtime.quitRequested) throw Object.assign(Error('手札正在退出'), { code: 'PROTECTION_NOT_STARTED' });
    broadcast('event', { type: 'protection', busy: true, label });
    const task = Promise.resolve().then(work);
    runtime.protectionJobPromise = task;
    try {
      return await task;
    } finally {
      runtime.protectionJobPromise = null;
      broadcast('event', { type: 'protection', busy: false, label });
    }
  };
}

function createBackupVerifier(runtime, { broadcast, resultFeedback, health }) {
  return function checkedBackup(id, read) {
    let result;
    try {
      result = read();
    } catch (e) {
      runtime.autoBackup?.invalidate(id, e);
      try {
        runtime.saves.recordCheck(id, e.message);
      } catch {
        runtime.activity.warning = '副本校验失败，校验记录暂未保存；请检查手札数据目录及剩余空间。';
      }
      resultFeedback('error', `完整副本校验失败：${e.message}`);
      broadcast('event', { type: 'health', health: health() });
      throw e;
    }
    try {
      runtime.saves.recordCheck(id);
    } catch {
      runtime.activity.warning = '副本校验通过，但校验记录暂未保存；请检查手札数据目录及剩余空间。';
    }
    return result;
  };
}

function registerProtectionHandlers(runtime, {
  handle, owner, app, dialog, shell, isTest, overview, resultFeedback, broadcast, protectionJob, checkedBackup,
  exportCollection = exportComplete, listBackupCare = pendingBackupCare,
  assertTargetDirectory = assertPlainDirectory, resolveDirectory = realDirectory,
}) {
  const { store, saves, bridge, timeline, protectionArchives } = runtime;

  handle('backup-recheck', () => {
    runtime.autoBackup?.reset();
    runtime.autoBackup?.check();
    broadcast('event', { type: 'auto-status', text: '' });
    return true;
  });
  handle('backup', (_event, label) => {
    const result = saves.capture(store.get().settings.savePath, label);
    runtime.autoBackup?.accept(result);
    broadcast('event', { type: 'backup', text: '存档备份完成，校验通过' });
    return { id: result.id, count: result.files.length, environment: overview() };
  });
  handle('verify-backup', (_event, id) => {
    const { manifest } = checkedBackup(id, () => saves.verify(id));
    return { count: manifest.files.length, label: manifest.label };
  });
  handle('inspect-backup', (_event, id) =>
    checkedBackup(id, () => saves.inspect(id, store.get().settings.savePath)),
  );
  handle('rename-backup', (_event, id, label) => {
    const result = saves.rename(id, label);
    return { ...result, environment: overview() };
  });
  handle('open-backup', async (_event, id) => {
    const directory = saves.directory(id);
    const error = await shell.openPath(directory);
    if (error) throw Error(error);
    return true;
  });
  handle('recover-restore', async (event) => {
    const recovery = saves.pendingRestore();
    if (!recovery) throw Error('没有需要处理的中断恢复');
    if (recovery.error) throw Error(recovery.error);
    if (!bridge.canStop()) throw Error('请先退出逸剑风云决再处理');
    const answer = await dialog.showMessageBox(owner(event), {
      type: 'warning',
      title: '处理上次中断的恢复',
      message: '回退到上次恢复开始前的存档？',
      detail: `上次恢复在 ${recovery.createdAt} 中断。将使用已校验的安全副本回退可能写入的 ${recovery.count} 个文件。\n\n目标目录：${recovery.source}\n\n若发现中断后又产生的新修改，会停止回退以保留新进度。`,
      buttons: ['取消', '核对文件并回退'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response !== 1) return { cancelled: true };
    const result = saves.recoverRestore(() => bridge.canStop());
    resultFeedback(
      'success',
      `中断的恢复已回退 ${result.restored} 个文件；目标：${recovery.source.slice(0, 220)}；恢复前安全副本：${result.safetyId}`,
    );
    broadcast('event', { type: 'backup', text: '已回退中断的恢复，安全副本仍然保留' });
    return { ...result, environment: overview() };
  });
  handle('restore', async (event, id) => {
    const { manifest } = checkedBackup(id, () => saves.verify(id));
    if (!bridge.canStop()) throw new Error('请先退出逸剑风云决，再恢复存档');
    const answer = await dialog.showMessageBox(owner(event), {
      type: 'warning',
      title: '恢复这份游戏存档？',
      message: `恢复「${manifest.label}」`,
      detail: `将覆盖当前存档目录中的 ${manifest.files.length} 个同名文件。恢复前会自动建立并校验安全副本，其他文件会保留。\n\n请确认游戏已退出、Steam 云同步已完成。恢复后若 Steam 提示冲突，请核对时间再选择本地存档。`,
      buttons: ['取消', '备份当前存档并恢复'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response !== 1) return { cancelled: true };
    const source = store.get().settings.savePath;
    const result = saves.restore(id, source, () => bridge.canStop());
    resultFeedback(
      'success',
      `完整备份「${manifest.label}」已恢复 ${result.restored} 个文件；目标：${source.slice(0, 220)}；恢复前安全副本：${result.safetyId}`,
    );
    broadcast('event', { type: 'backup', text: '存档恢复完成，恢复前副本已保留' });
    return { ...result, environment: overview() };
  });
  handle('protection-list', () => protectionArchives.list());
  handle('protection-history', (_event, id) =>
    protectionJob('正在校验离线档案', () => protectionArchives.history(id, store)),
  );
  handle('protection-inspect', (_event, id, type, recordId, name) =>
    protectionJob('正在读取历史存档', () => protectionArchives.inspect(id, type, recordId, name)),
  );
  handle('protection-export', (event) =>
    protectionJob('正在导出本机保护资料', async () => {
      if (listBackupCare({ saves }).some((p) => p.blocking !== false))
        throw Error('请先在存档匣处理未完成的副本清理，再导出全部保护资料');
      const selected = await dialog.showSaveDialog(owner(event), {
        title: '导出手札、完整备份、时间线与全部历史档案',
        defaultPath: path.join(
          isTest ? app.getPath('userData') : app.getPath('documents'),
          `逸剑保护资料-${new Date().toISOString().replace(/[:.]/g, '-')}.yijian-protection`,
        ),
        filters: [{ name: '逸剑离线保护包', extensions: ['yijian-protection'] }],
      });
      if (selected.canceled) return { cancelled: true };
      protectionArchives.assertSeparated(selected.filePath);
      let result;
      try {
        const options = {
          archives: protectionArchives,
          dataRoot: app.getPath('userData'),
          timelineDirectory: runtime.recoveredIsolation?.timelineDirectory || 'game-timeline',
          file: selected.filePath,
          recordResult: true,
        };
        try {
          result = await exportCollection(options);
        } catch (error) {
          if (error.code !== 'HISTORY_EXPORT_CONFIRMATION_REQUIRED') throw error;
          const failed = error.failedArchives;
          const answer = await dialog.showMessageBox(owner(event), {
            type: 'warning',
            title: '部分历史档案无法校验',
            message: `本次仅带走已校验资料，保留 ${failed.length} 份异常历史档案在本机？`,
            detail:
              failed
                .map((archive) => `「${archive.label}」\n${archive.id}\n${archive.reason}`)
                .join('\n\n') +
              '\n\n这些档案的完整性尚未确认，本次导出不会包含它们。当前手札、完整备份、时间线与其余已校验历史会重新校验后导出。异常原件不会改写或删除；换机前请另外保留本机原始数据目录，并用完好的原保护包恢复。取消不会发布任何保护包。',
            buttons: ['取消，保留全部原件', '导出已校验资料，异常原件留在本机'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          });
          if (answer.response !== 1)
            return { cancelled: true, exportResult: protectionExportReceipt(error.exportResult) };
          result = await exportCollection({
            ...options,
            excludedArchiveIds: failed.map((archive) => archive.id),
            confirmationToken: error.confirmationToken,
          });
        }
      } catch (e) {
        if (['EPERM', 'ENOTSUP', 'ENOSYS'].includes(e.code))
          throw Object.assign(e, {
            message: '此磁盘不支持安全发布保护包，请导出到本机 NTFS 磁盘后再复制。已有文件未覆盖。',
          });
        throw e;
      }
      resultFeedback(
        'info',
        `离线保护资料已校验：本机 ${result.backups.length} 份完整备份、${result.nodes} 个时间线节点${result.historicalArchives ? `，及 ${result.historicalArchives} 份历史档案` : ''}${result.volumes > 1 ? `。共 ${result.volumes} 卷，请一并带走目录 ${result.file}` : ''}${result.omittedArchives?.length ? `。本次未包含 ${result.omittedArchives.length} 份异常历史档案，原件仍在本机；换机前请另行保留原始数据目录。` : ''}`,
      );
      return result;
    }),
  );
  handle('backup-lock', (event, id, locked) =>
    protectionJob('正在调整副本锁定', async () => {
      if (typeof locked !== 'boolean') throw Error('副本锁定状态无效');
      let manifest;
      try {
        manifest = readBackupManifest(saves.root, id);
      } catch {
        throw Error('完整备份已不存在');
      }
      const currentlyLocked =
        manifest.locked === true || (manifest.kind === 'safety' && manifest.locked !== false);
      if (!locked && currentlyLocked) {
        const answer = await dialog.showMessageBox(owner(event), {
          type: 'warning',
          title: '解锁完整备份',
          message: '解锁「' + manifest.label + '」？',
          detail:
            '解锁后可以选择导出并清理这份本机副本。当前副本和游戏进度继续保留，解锁本身不会删除文件。',
          buttons: ['取消', '解锁这份副本'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (answer.response !== 1) return { cancelled: true };
      }
      const result = setBackupLock({ saves, id, locked });
      return { ...result, environment: overview() };
    }),
  );
  handle('backup-cleanup', (event, ids) =>
    protectionJob('正在导出并核对所选副本', async () => {
      if (
        saves.busy ||
        saves.pendingRestore() ||
        listBackupCare({ saves }).some((p) => p.blocking !== false)
      )
        throw Error('请先完成当前存档恢复或副本清理');
      const available = new Map(saves.list().map((b) => [b.id, b]));
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 1000 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== 'string' || !available.has(id))
      )
        throw Error('请选择 1 至 1000 份仍在本机的完整备份');
      const backups = ids.map((id) => available.get(id));
      if (backups.some((b) => b.locked))
        throw Error('所选副本含已锁定的保护记录，请先取消选择或逐份明确解锁');
      const selected = await dialog.showSaveDialog(owner(event), {
        title: '先导出所选副本，再确认清理',
        defaultPath: path.join(
          isTest ? app.getPath('userData') : app.getPath('documents'),
          '逸剑清理留底-' + Date.now() + '.yijian-protection',
        ),
        filters: [{ name: '逸剑离线保护包', extensions: ['yijian-protection'] }],
      });
      if (selected.canceled) return { cancelled: true };
      protectionArchives.assertSeparated(selected.filePath);
      const exported = await exportProtection({
        dataRoot: app.getPath('userData'),
        file: selected.filePath,
        backupIds: ids,
        includeTimeline: false,
      });
      const answer = await dialog.showMessageBox(owner(event), {
        type: 'warning',
        title: '保护包已校验，确认清理所选副本',
        message: '清理这 ' + backups.length + ' 份本机完整备份？',
        detail:
          '已导出并校验：' +
          exported.file +
          '\n\n仅删除以下所选副本，游戏存档、其他备份、时间线、离线档案和导出保护包继续保留。删除后需要导入上述保护包才能恢复这些副本。\n\n' +
          backups.map((b) => b.label + ' · ' + b.createdAt + ' · ' + b.count + ' 个文件').join('\n'),
        buttons: ['保留本机副本', '清理所列副本'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1)
        return { cancelled: true, exported: true, file: exported.file, environment: overview() };
      for (const id of ids) runtime.autoBackup?.forget(id);
      const result = await cleanupExportedBackups({
        saves,
        ids,
        packageFile: exported.file,
        expectedPackageHash: exported.packageHash,
      });
      runtime.autoBackup?.check();
      resultFeedback('info', '所选 ' + result.count + ' 份完整备份已导出留底并清理');
      return { ...result, file: exported.file, environment: overview() };
    }),
  );
  handle('backup-cleanup-recover', (event, id, mode) =>
    protectionJob('正在核对未完成的副本清理', async () => {
      const pending = listBackupCare({ saves }).find((p) => p.id === id);
      if (
        !pending ||
        pending.error ||
        pending.blocking === false ||
        (mode === 'finish' && pending.canFinish === false) ||
        !['rollback', 'finish'].includes(mode)
      )
        throw Error('副本清理状态无法操作，请保留管理目录并重新核对');
      let result;
      if (mode === 'rollback') {
        if (!pending.canRollback) throw Error('副本已开始删除，请选择原保护包继续完成');
        result = rollbackBackupCare({ saves, id });
      } else {
        const selected = await dialog.showOpenDialog(owner(event), {
          title: '选择这次清理留底的原保护包',
          properties: ['openFile'],
          filters: [{ name: '逸剑离线保护包', extensions: ['yijian-protection'] }],
        });
        if (selected.canceled) return { cancelled: true };
        const file = selected.filePaths[0];
        protectionArchives.assertSeparated(file);
        const verified = await readProtectionIndex({ file });
        if (verified.packageHash !== pending.packageHash)
          throw Error('这不是原先确认的保护包，请重新选择，暂存副本继续保留');
        const answer = await dialog.showMessageBox(owner(event), {
          type: 'warning',
          title: '继续未完成的副本清理',
          message: '原保护包已校验，继续清理这 ' + pending.ids.length + ' 份副本？',
          detail:
            pending.backups.map((b) => b.label + ' · ' + b.createdAt).join('\n') +
            '\n\n导出保护包和游戏存档继续保留。',
          buttons: ['取消', '继续所列清理'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (answer.response !== 1) return { cancelled: true };
        result = await finishBackupCare({
          saves,
          id,
          packageFile: file,
          expectedPackageHash: pending.packageHash,
        });
      }
      if (result.phase === 'complete') for (const backupId of result.ids) runtime.autoBackup?.forget(backupId);
      runtime.autoBackup?.check();
      return { ...result, environment: overview() };
    }),
  );
  handle('protection-selected-export', (event, ids) =>
    protectionJob('正在导出所选完整备份', async () => {
      const available = new Set(saves.list().map((b) => b.id));
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 1000 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== 'string' || !available.has(id))
      )
        throw Error('请选择 1 至 1000 份仍在本机的完整备份');
      if (listBackupCare({ saves }).some((p) => p.blocking !== false))
        throw Error('请先在存档匣处理未完成的副本清理，再导出保护资料');
      const selected = await dialog.showSaveDialog(owner(event), {
        title: `导出全部手札与所选 ${ids.length} 份完整备份`,
        defaultPath: path.join(
          isTest ? app.getPath('userData') : app.getPath('documents'),
          `逸剑备份选集-${Date.now()}.yijian-protection`,
        ),
        filters: [{ name: '逸剑离线保护包', extensions: ['yijian-protection'] }],
      });
      if (selected.canceled) return { cancelled: true };
      protectionArchives.assertSeparated(selected.filePath);
      const result = await exportProtection({
        dataRoot: app.getPath('userData'),
        file: selected.filePath,
        backupIds: ids,
        includeTimeline: false,
      });
      resultFeedback('info', `所选 ${result.backups.length} 份完整备份和手札已校验并导出，原副本保留`);
      return result;
    }),
  );
  handle('protection-history-export', (event, id) =>
    protectionJob('正在导出历史保护资料', async () => {
      await protectionArchives.history(id, store);
      const selected = await dialog.showSaveDialog(owner(event), {
        title: '导出这份离线档案',
        defaultPath: path.join(
          isTest ? app.getPath('userData') : app.getPath('documents'),
          `逸剑历史保护-${id}-${Date.now()}.yijian-protection`,
        ),
        filters: [{ name: '逸剑离线保护包', extensions: ['yijian-protection'] }],
      });
      if (selected.canceled) return { cancelled: true };
      try {
        return await protectionArchives.export(id, selected.filePath);
      } catch (e) {
        if (['EPERM', 'ENOTSUP', 'ENOSYS'].includes(e.code))
          throw Error('请导出到本机 NTFS 磁盘后再复制。已有文件未覆盖。');
        throw e;
      }
    }),
  );
  handle('protection-import', (event, mode = 'files') =>
    protectionJob('正在校验并导入保护资料', async () => {
      if (!['files', 'directory'].includes(mode)) throw Error('保护资料导入方式无效');
      const selected = await dialog.showOpenDialog(owner(event), {
        title: mode === 'directory' ? '选择完整的换机分卷目录' : '导入保护包，可同时选择多份',
        properties: mode === 'directory' ? ['openDirectory'] : ['openFile', 'multiSelections'],
        filters: [{ name: '逸剑离线保护包', extensions: ['yijian-protection'] }],
      });
      if (selected.canceled) return { cancelled: true };
      const volumeSet =
          mode === 'directory'
            ? await readVolumeSet({ archives: protectionArchives, directory: selected.filePaths[0] })
            : null,
        files = volumeSet ? volumeSet.files : selected.filePaths,
        preview = await previewCompleteSet({
          archives: protectionArchives,
          files,
          ...(volumeSet
            ? {
                receipt: volumeSet.receipt,
                directory: volumeSet.directory,
                receiptSha256: volumeSet.receiptSha256,
              }
            : {}),
        });
      const answer = await dialog.showMessageBox(owner(event), {
        type: 'question',
        title: '导入离线保护资料',
        message: `从 ${preview.volumes} 份保护包保存 ${preview.profiles.length} 个周目、${preview.backups.length} 份完整备份和 ${preview.nodes} 个历史节点${preview.historicalArchives ? `，以及 ${preview.historicalArchives} 份补充历史档案` : ''}？`,
        detail: `会另建只读离线档案，不替换当前手札和游戏存档。保留 ${preview.bookmarks} 个书签及节点说明。${preview.historicalArchives ? `另有历史完整备份 ${preview.historicalBackups} 份、时间线节点 ${preview.historicalNodes} 个、书签 ${preview.historicalBookmarks} 个，一并导入。` : ''}重复档案经完整校验后沿用；未通过校验的旧档案会原样保留，从本次完好保护包另存可用副本。旧机器的存档目录、账户和自动存读档权限不会启用。\n\n导入后可以浏览记录，再分别确认使用手札或恢复完整备份。保护包含私人游戏进度，请妥善保管。`,
        buttons: ['取消', '保存离线档案'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1) return { cancelled: true };
      const result = await importCompleteSet({ archives: protectionArchives, files, preview });
      const retainedUnverifiedArchives = result.retainedUnverifiedArchives || [];
      resultFeedback(
        'info',
        '离线保护资料已校验并保存，当前游戏进度未改动' +
          (retainedUnverifiedArchives.length
            ? `；${retainedUnverifiedArchives.length} 份未通过校验的旧档案原样保留，已从完好保护包另存可用档案`
            : ''),
      );
      return {
        id: result.id,
        archives: protectionArchives.list(),
        historicalArchives: result.historicalArchives || 0,
        reusedArchives: result.reusedArchives || 0,
        retainedUnverifiedArchives,
      };
    }),
  );
  handle('protection-use-journal', (event, id) =>
    protectionJob('正在核对历史手札', async () => {
      const history = await protectionArchives.history(id, store);
      if (!history.compatible) throw Error('历史手札与当前资料不兼容：' + history.compatibilityError);
      const beforeRevision = store.revision;
      const journalDigest = (journal) => crypto.createHash('sha256').update(JSON.stringify(journal)).digest('hex');
      const previewDigest = journalDigest(history.journal);
      const answer = await dialog.showMessageBox(owner(event), {
        type: 'question',
        title: '使用这份历史手札',
        message: `用离线档案的 ${history.journal.profiles.length} 个周目替换当前手札？`,
        detail:
          '当前手札会另存保护副本。本机路径、显示设置与备份开关继续使用当前设置；历史周目暂不绑定本机存档，可在手札设置的游戏进度中选择。游戏文件和时间线权限不会改变。',
        buttons: ['取消', '保留当前副本并使用'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1) return { cancelled: true };
      const checked = await protectionArchives.history(id, store);
      if (!checked.compatible || journalDigest(checked.journal) !== previewDigest)
        throw Error('历史手札已变化，请重新核对');
      if (store.revision !== beforeRevision)
        throw Error('确认期间当前手札发生了新修改，已取消替换。请保存或关闭其他编辑后重新核对。');
      const state = store.importData(checked.journal);
      broadcast('state', state);
      return { state };
    }),
  );
  handle('protection-restore', (event, id, backupId) =>
    protectionJob('正在准备迁移备份恢复', async () => {
      if (
        bridge.busy ||
        bridge.loadQueued ||
        bridge.quiescing ||
        timeline.data.pending ||
        saves.busy ||
        saves.pendingRestore()
      )
        throw Error('请先完成或核对当前存读档操作');
      if (!bridge.canStop()) throw Error('请先退出逸剑风云决，再恢复迁移备份');
      const configuredSavePath = store.get().settings.savePath;
      assertTargetDirectory(configuredSavePath);
      const source = resolveDirectory(configuredSavePath);
      const history = await protectionArchives.history(id, store),
        backup = history.backups.find((b) => b.id === backupId);
      if (!backup) throw Error('历史完整备份不存在');
      const answer = await dialog.showMessageBox(owner(event), {
        type: 'warning',
        title: '将历史备份恢复到本机',
        message: `恢复「${backup.label}」到当前连接的存档目录？`,
        detail: `将覆盖 ${backup.files.length} 个同名文件：${backup.files.map((f) => f.name).join('、')}。其他文件保留。\n\n目标目录：${source}\n\n会先建立并校验当前完整存档的安全副本，再恢复历史字节。请确认游戏已退出、Steam 云同步已完成，且这是要恢复的游戏账户。历史槽位权限不会用于原生读档；恢复后仍需在游戏内选择存档。`,
        buttons: ['取消', '保护当前进度并恢复'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1) return { cancelled: true };
      const bound = await protectionArchives.prepareRecovery(id, backupId, saves, source, () =>
        bridge.canStop(),
      );
      const result = saves.restore(bound.id, source, () => bridge.canStop());
      resultFeedback(
        'success',
        `历史备份「${backup.label}」已恢复 ${result.restored} 个文件；目标：${source.slice(0, 220)}；恢复前安全副本：${result.safetyId}`,
      );
      broadcast('event', { type: 'backup', text: '历史备份恢复完成，当前进度安全副本已保留' });
      return { ...result, environment: overview() };
    }),
  );
}

module.exports = { registerProtectionHandlers, createProtectionJob, createBackupVerifier };
