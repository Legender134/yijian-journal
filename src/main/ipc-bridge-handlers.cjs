'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { prepareUpdateInstall } = require('../core/app-update-install.cjs');
const { QuickStart } = require('../core/quick-start.cjs');
const { listFiles } = require('../core/saves.cjs');
const { enrich } = require('../core/game-data.cjs');

function createBridgeActions(runtime, { isTest, shell, gameCache, resultFeedback, clearOperationFault, broadcast, updateTray }) {
  const timelinePreviews = new Map();
  function releaseTimelinePreview(senderId) {
    timelinePreviews.get(senderId)?.();
    return timelinePreviews.delete(senderId);
  }

  async function launchGame() {
    if (isTest) throw Error('测试环境不启动游戏');
    if (runtime.quitRequested) throw Error('手札正在退出');
    if (runtime.protectionJobPromise) throw Error('正在处理保护资料，请完成后再开始游戏');
    if (runtime.bridge.busy || runtime.bridge.loadQueued || runtime.bridge.quiescing || runtime.saves.busy)
      throw Error('请等待当前存读档完成，再开始游戏');
    if (runtime.timeline.data.pending || runtime.saves.pendingRestore())
      throw Error('请先在存档匣核对上次中断的操作，再开始游戏');
    gameCache.invalidate();
    runtime.bridge.assertLaunchSafe();
    await shell.openExternal('steam://rungameid/1876890');
    resultFeedback(
      'info',
      runtime.timeline.data.enabled ? '已启动游戏，连接后继续自动保存' : '已启动游戏，查询与存档备份可直接使用',
    );
    return true;
  }

  async function quickSave() {
    if (isTest || runtime.quitRequested) return;
    if (runtime.protectionJobPromise) {
      resultFeedback('info', '正在处理保护资料，完成后可手动保存', true);
      return;
    }
    try {
      const record = await runtime.bridge.save();
      clearOperationFault();
      resultFeedback('success', '进度已保存并收藏 · ' + enrich({ map: record.map }).mapName, true);
      broadcast('event', { type: 'timeline', text: '' });
    } catch (e) {
      resultFeedback('error', '手动保存未完成：' + e.message, true);
      broadcast('event', { type: 'error', text: e.message });
    }
    updateTray();
  }

  return { launchGame, quickSave, timelinePreviews, releaseTimelinePreview };
}

function registerBridgeHandlers(runtime, {
  handle, owner, app, dialog, shell, isTest, gameCache, updateState, requestQuit,
  broadcast, overview, clearOperationFault, resultFeedback, launchGame, timelinePreviews, releaseTimelinePreview,
  health, assertSaveSelectionReady, detected,
}) {
  const { appUpdates, store, bridge, saves, timeline, activity } = runtime;
  let preparingAppUpdate = false;

  handle('update-check', async () => {
    if (preparingAppUpdate || runtime.quitRequested) throw Error('正在准备重启，请稍候');
    await appUpdates.check();
    return updateState();
  });
  handle('update-download', async () => {
    if (preparingAppUpdate || runtime.quitRequested) throw Error('正在准备重启，请稍候');
    await appUpdates.download();
    return updateState();
  });
  handle('update-cancel', () => {
    if (preparingAppUpdate || runtime.quitRequested) throw Error('正在准备重启，请稍候');
    return updateState(appUpdates.cancel());
  });
  handle('update-install', async () => {
    if (isTest) throw Error('界面测试不安装或重启个人软件');
    if (!app.isPackaged || process.platform !== 'win32') throw Error('请在 Windows 安装版中更新');
    if (preparingAppUpdate || runtime.quitRequested) throw Error('正在准备重启，请稍候');
    if (runtime.protectionJobPromise || bridge.busy || bridge.loadQueued || saves.busy)
      throw Error('请等待当前存读档或备份完成，再重启更新');
    preparingAppUpdate = true;
    try {
      const updatePackage = await appUpdates.readyPackage();
      runtime.pendingAppUpdate = await prepareUpdateInstall({
        package: updatePackage,
        cacheDir: path.join(app.getPath('userData'), 'app-updates'),
        currentExe: app.getPath('exe'),
        processId: process.pid,
      });
      await requestQuit();
      return { restarting: runtime.quitGranted };
    } finally {
      preparingAppUpdate = false;
    }
  });
  handle('node-draft', (_event, id, value, expected, expectedDraft) => {
    if (value !== null && expected !== undefined) timeline.checkNodeVersion(id, expected);
    return activity.draft(id, value, expectedDraft);
  });
  handle('shortcuts-configure', (_event, value) => {
    if (runtime.quitRequested) throw Error('手札正在退出');
    runtime.shortcuts.configure(value, (next) => store.setShortcuts(next));
    gameCache.invalidate();
    broadcast('state', store.get());
    return { state: store.get(), environment: overview() };
  });
  const quickStart = new QuickStart({
    store,
    saves,
    timeline,
    bridge,
    quitting: () => runtime.quitRequested,
    confirm: async () => false,
  });
  handle('start-assistance', async (event) => {
    if (isTest) throw Error('测试环境不接入或启动实际游戏');
    if (runtime.recoveredIsolation && !store.get().settings.savePath)
      throw Error('手札刚从备份恢复，请先明确选择本机存档目录，再确认自动存档权限');
    if (quickStart.running) throw Error('正在准备游戏助手，请等待完成');
    quickStart.confirm = async () => {
      const answer = await dialog.showMessageBox(owner(event), {
        type: 'question',
        title: '开始游戏，自动留住进度',
        message: '开始游戏时，自动留住进度？',
        detail:
          '将自动准备游戏组件，每 10 秒在游戏允许保存时留存进度；战斗、对话和菜单中暂停。以后打开手札即可沿用，无需再配置。\n\n自动保存使用 29 号手动槽。会先校验完整保护副本，并把该槽的原有进度独立收藏，再将它用于自动存档。请勿在游戏中手动覆盖 29 号槽。\n\n也可以先直接开始游戏，软件会记住你的选择；以后可在首页展开选项开启自动存档。',
        buttons: ['取消', '直接开始游戏', '开启自动存档并开始游戏'],
        defaultId: 2,
        cancelId: 0,
        noLink: true,
      });
      return answer.response === 1 ? 'launch-only' : answer.response === 2;
    };
    gameCache.invalidate();
    const result = await quickStart.start();
    if (result.cancelled) return result;
    if (!result.launchOnly) clearOperationFault();
    broadcast('state', store.get());
    await launchGame();
    return { ...result, state: store.get(), environment: overview() };
  });
  handle('bridge-install', async (event) => {
    if (isTest) throw Error('测试环境不安装游戏组件');
    const answer = await dialog.showMessageBox(owner(event), {
      type: 'question',
      title: '接入现场提醒',
      message: '安装或更新已校验的游戏接入组件？',
      detail:
        '安装后可只读显示关键选项建议。会新增游戏目录下的组件文件，原游戏程序和资源包保留。请先退出游戏。\n\n安装前会建立完整存档保护副本。现场提醒不占用 29 号槽、不自动保存；时间线存读档需要另行明确开启。',
      buttons: ['取消', '保护存档并接入'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response !== 1) return { cancelled: true };
    if (!bridge.canStop()) throw Error('请先退出游戏');
    gameCache.invalidate();
    const backup = saves.capture(store.get().settings.savePath, '游戏接入前保护副本', 'safety');
    saves.verify(backup.id);
    const installed = bridge.install();
    bridge.connect(store.get().settings.savePath);
    return { installed, backupId: backup.id, environment: overview() };
  });
  handle('bridge-disable', async (event) => {
    if (isTest) throw Error('测试环境不修改游戏组件');
    const answer = await dialog.showMessageBox(owner(event), {
      type: 'question',
      title: '停用游戏接入',
      message: '停用原生存读档组件？',
      detail: '请先退出游戏。会停用本工具新增的加载文件，时间线历史和保护副本保留。',
      buttons: ['取消', '停用组件'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response !== 1) return { cancelled: true };
    bridge.disable();
    return { environment: overview() };
  });
  handle('timeline-configure', async (event, value) => {
    if (runtime.quitRequested) throw Error('手札正在退出');
    if (
      !value ||
      typeof value.enabled !== 'boolean' ||
      ![10, 20, 30, 60, 120, 300].includes(value.interval)
    )
      throw Error('时间线设置无效');
    if (bridge.busy || bridge.loadQueued) throw Error('请等待当前存读档完成');
    if (isTest && value.enabled) throw Error('测试环境不启用游戏自动保存');
    gameCache.invalidate();
    const source = store.get().settings.savePath;
    if (value.enabled && !timeline.data.enabled) {
      const installed = bridge.installation();
      if (!installed.installed) throw Error(installed.reason);
      const answer = await dialog.showMessageBox(owner(event), {
        type: 'question',
        title: '开启时间线自动保存',
        message: `每 ${value.interval} 秒尝试保存当前游戏进度？`,
        detail:
          '游戏运行且处于可保存状态时，使用原生接口静默保存到 29 号手动槽。提供 11 个目标时间点，最多轮换 47 份自动候选；卡片标明实际时间和偏差，偏差超限时不可用。收藏和最近一次读档前保护另存。菜单、战斗、对话和过场会跳过。\n\n开启前会建立完整保护副本。请不要在游戏中手动覆盖 29 号槽。关闭主窗口后在托盘继续自动保存，选择“退出手札”后停止。',
        buttons: ['取消', '保护存档并开启'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1) return { cancelled: true };
      saves.capture(source, '开启时间线前保护副本', 'safety');
    }
    timeline.configure(source, value.enabled, value.interval);
    if (!isTest) bridge.connect(source);
    bridge.error = '';
    bridge.nextSaveAt = 0;
    if (value.enabled) clearOperationFault();
    resultFeedback('info', value.enabled ? '已开启自动保存，连接后在可保存状态下运行' : '已关闭自动保存');
    return { environment: overview() };
  });
  handle('timeline-save', async () => {
    if (isTest) throw Error('测试环境不执行游戏保存');
    if (!timeline.data.source) throw Error('请先连接存档目录');
    try {
      const record = await bridge.save();
      clearOperationFault();
      resultFeedback('success', '进度已保存并收藏 · ' + enrich({ map: record.map }).mapName, true);
      return { record, environment: overview() };
    } catch (e) {
      resultFeedback('error', '手动保存未完成：' + e.message, true);
      throw e;
    }
  });
  handle('timeline-inspect', (event, id) => {
    const result = timeline.inspect(id);
    const release = timeline.pin(id);
    releaseTimelinePreview(event.sender.id);
    timelinePreviews.set(event.sender.id, release);
    let compared;
    try {
      compared = timeline.comparison(id);
    } catch (e) {
      compared = { comparisonError: e.message };
    }
    return {
      record: result.record,
      metadata: result.metadata,
      ...compared,
      draft: activity.get().drafts[id],
      readiness: health().timeline,
    };
  });
  handle('timeline-update', (_event, id, value, expected, expectedDraft) => {
    if (Object.hasOwn(value, 'label') || Object.hasOwn(value, 'note'))
      activity.checkDraftVersion(id, expectedDraft);
    const record = timeline.updateNode(id, value, expected);
    if (Object.hasOwn(value, 'label') || Object.hasOwn(value, 'note')) {
      try {
        activity.draft(id, null, expectedDraft);
      } catch (e) {
        activity.warning = '节点已正式保存，但旧草稿暂未清除：' + e.message;
      }
    }
    broadcast('event', { type: 'timeline', text: '' });
    return { record, environment: overview() };
  });
  handle('timeline-release', (event) => ({ released: releaseTimelinePreview(event.sender.id) }));
  handle('timeline-recover', () => {
    if (isTest) throw Error('测试环境不核对实际游戏接入');
    bridge.recover();
    clearOperationFault();
    return { environment: overview() };
  });
  handle('timeline-load', async (event, id) => {
    if (isTest) throw Error('测试环境不执行游戏读档');
    const release = timeline.pin(id);
    try {
      const checkpoint = timeline.inspect(id);
      bridge.assertReady();
      const answer = await dialog.showMessageBox(owner(event), {
        type: 'warning',
        title: '读回历史进度',
        message: `读回 ${new Date(checkpoint.record.at).toLocaleString('zh-CN')} 的进度？`,
        detail: `场景：${checkpoint.metadata.mapName}。\n\n会先通过游戏接口保存当前进度，并建立经过校验的完整保护副本，再读入这个历史节点。你可以从“返回读档前进度”中读回刚才的进度。`,
        buttons: ['取消', '保护当前进度并读档'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1) return { cancelled: true };
      const result = await bridge.loadConfirmed(id, () => {
        const backup = saves.capture(store.get().settings.savePath, '时间线读档前完整保护', 'safety');
        saves.verify(backup.id);
        return backup;
      });
      resultFeedback('success', '已读回历史进度 · ' + enrich({ map: result.record.map }).mapName);
      return { ...result, environment: overview() };
    } finally {
      release();
    }
  });
  handle('choose-saves', async (event) => {
    assertSaveSelectionReady();
    const localRoot = isTest
      ? app.getPath('userData')
      : process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local');
    const defaultPath = [
      store.get().settings.savePath,
      path.join(localRoot, 'Wandering_Sword', 'Saved'),
      isTest ? app.getPath('userData') : app.getPath('home'),
    ].find((folder) => folder && fs.existsSync(folder));
    const selected = await dialog.showOpenDialog(owner(event), {
      title: '选择逸剑风云决 SaveGames 文件夹',
      properties: ['openDirectory'],
      defaultPath,
    });
    if (selected.canceled) return { cancelled: true };
    assertSaveSelectionReady();
    const root = timeline.validateSource(selected.filePaths[0]);
    listFiles(root);
    if (!timeline.error) timeline.configure(root, false, timeline.data.interval);
    const state = store.setPath('savePath', root);
    gameCache.invalidate();
    if (!isTest && !timeline.error) {
      try {
        bridge.connect(root);
        bridge.error = '';
      } catch (e) {
        bridge.error = timeline.data.enabled ? e.message : '';
      }
    }
    runtime.autoBackup?.reset();
    runtime.autoBackup?.check();
    broadcast('state', state);
    return { state, environment: overview() };
  });
  handle('use-detected-saves', (_event, value) => {
    assertSaveSelectionReady();
    if (!detected().includes(value)) throw new Error('不是已检测到的存档目录');
    const root = timeline.validateSource(value);
    listFiles(root);
    if (!timeline.error) timeline.configure(root, false, timeline.data.interval);
    const state = store.setPath('savePath', value);
    gameCache.invalidate();
    if (!timeline.error) {
      try {
        bridge.connect(root);
        bridge.error = '';
      } catch (e) {
        bridge.error = timeline.data.enabled ? e.message : '';
      }
    }
    runtime.autoBackup?.reset();
    runtime.autoBackup?.check();
    broadcast('state', state);
    return { state, environment: overview() };
  });
  handle('open-folder', async (_event, type) => {
    const folders = {
      data: app.getPath('userData'),
      backups: saves.root,
      saves: store.get().settings.savePath,
      game: runtime.game.path,
      timeline: timeline.root,
    };
    if (!Object.hasOwn(folders, type) || !folders[type]) throw new Error('目录尚未找到');
    const error = await shell.openPath(folders[type]);
    if (error) throw new Error(error);
    return true;
  });
  handle('launch-game', launchGame);
}

module.exports = { createBridgeActions, registerBridgeHandlers };
