'use strict';

const path = require('node:path');
const fs = require('node:fs');
const catalog = require('../data/catalog.cjs');
const { Store } = require('../core/store.cjs');
const { isolation: journalRecoveryIsolation, resolveActiveTimelineDirectory } =
  require('../core/data-layout.cjs');
const { showStartupRecovery } = require('../startup-recovery-window.cjs');
const { Saves } = require('../core/saves.cjs');
const { detectGame, gameStopped } = require('../core/environment.cjs');
const { createGameEnvironmentCache } = require('../core/environment-cache.cjs');
const { AutoBackup } = require('../core/auto-backup.cjs');
const { Timeline } = require('../core/timeline.cjs');
const { GameBridge, bridgeStateRoot } = require('../core/game-bridge.cjs');
const { Activity } = require('../core/activity.cjs');
const { WindowLayout } = require('../core/window-layout.cjs');
const { UpdateService } = require('../core/app-updates.cjs');
const { ProtectionArchives } = require('../core/protection-archives.cjs');
const { listPending: pendingBackupCare } = require('../core/backup-care.cjs');

function createGameProbe({ isTest, detect = detectGame, now }) {
  return createGameEnvironmentCache({
    detect: () => (isTest ? { installed: false, path: '', build: '' } : detect()),
    ttlMs: 5000,
    now,
  });
}

function bridgeOptions(runtime, { app, isTest, gameCache, bridgeEvent }) {
  return {
    guidanceFile: path.join(app.getPath('userData'), 'live-guidance.json'),
    getGame: (options) => gameCache.get(options),
    stopped: gameStopped,
    blocked: () =>
      !!runtime.protectionJobPromise ||
      !!runtime.saves.pendingRestore() ||
      pendingBackupCare({ saves: runtime.saves }).some((p) => p.blocking !== false),
    notify: bridgeEvent,
    test: isTest,
  };
}

function startGuidancePolling(runtime, { readGuidance, broadcast, schedule = setInterval }) {
  let lastGuidance = '';
  const guidanceTimer = schedule(() => {
    if (runtime.quitRequested) return;
    const state = runtime.store.activeGuidanceInput();
    const guidance = readGuidance(state);
    const key = JSON.stringify([
      state.activeProfileId,
      guidance?.dialogue,
      guidance?.suppressedQuestIds,
      guidance?.npcState?.key || null,
    ]);
    if (key !== lastGuidance) {
      lastGuidance = key;
      broadcast('guidance', { profileId: state.activeProfileId });
    }
  }, 750);
  guidanceTimer.unref();
  return guidanceTimer;
}

function prepareConfiguredTimeline({ store, saves, timeline }) {
  const source = store.get().settings.savePath;
  if (
    !timeline.data.source &&
    !timeline.data.pending &&
    source &&
    !timeline.error &&
    !saves.scan(source).error
  )
    timeline.configure(source, false, 10);
}

function registerSecondInstance(runtime, { app, showMain, launchGame, resultFeedback }) {
  app.on('second-instance', (_event, argv) => {
    if (runtime.recoveryWindow && !runtime.recoveryWindow.isDestroyed()) {
      runtime.recoveryWindow.show();
      if (runtime.recoveryWindow.isMinimized()) runtime.recoveryWindow.restore();
      runtime.recoveryWindow.focus();
      return;
    }
    if (app.isReady() && runtime.store) {
      showMain();
      if (argv.includes('--guard-game')) launchGame().catch((e) => resultFeedback('error', e.message, true));
    }
  });
}

async function initializeApp(runtime, {
  app, BrowserWindow, ipcMain, dialog, session, isTest, gameCache, broadcast, updateState,
  initializeGameEnvironment, connectDetectedSaves, bridgeEvent, registerHandlers, openWindows,
  autoBackupBlocked, readGuidance, launchGame, resultFeedback, recoverJournal = showStartupRecovery,
}) {
  try {
    try {
      runtime.store = new Store(app.getPath('userData'), catalog);
    } catch (error) {
      if (error.code !== 'JOURNAL_RECOVERY_REQUIRED') throw error;
      runtime.startupRecoveryActive = true;
      const restored = await recoverJournal({
        app,
        BrowserWindow,
        ipcMain,
        dialog,
        session,
        catalog,
        hidden: isTest && !!process.env.YIJIAN_TEST_HIDDEN,
        onWindow: (window) => {
          runtime.recoveryWindow = window;
        },
      });
      runtime.recoveryWindow = null;
      if (!restored) {
        app.quit();
        return;
      }
      runtime.store = new Store(app.getPath('userData'), catalog);
      runtime.store.warning =
        '本机手札已重新建立，损坏原件另存保留。请在设置中重新确认本机存档目录；原生时间线需另外明确开启。';
    }
    runtime.recoveredIsolation = journalRecoveryIsolation(app.getPath('userData'));
    runtime.windowLayout = new WindowLayout(app.getPath('userData'));
    runtime.activity = new Activity(app.getPath('userData'));
    const updateOptions = {
      currentVersion: app.getVersion(),
      cacheDir: path.join(app.getPath('userData'), 'app-updates'),
      onChange: (updates) => broadcast('event', { type: 'app-update', updates: updateState(updates) }),
    };
    // GUI regression fixtures live only inside the explicitly isolated test directory.
    // Production checks always use the pinned HTTPS channel and signing key.
    if (isTest) {
      updateOptions.request = async () => {
        throw Error('测试环境不访问更新服务器');
      };
      if (process.env.YIJIAN_TEST_UPDATES === '1') {
        const fixtureRoot = path.join(app.getPath('userData'), 'update-fixture');
        const fixture = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'fixture.json'), 'utf8'));
        updateOptions.config = { ...require('../data/update-channel.json'), publicKey: fixture.publicKey };
        updateOptions.request = async (url) => {
          const name = new URL(url).pathname.split('/').at(-1);
          if (name !== 'latest.json' && !/^YijianJournal-\d+\.\d+\.\d+-windows-x64\.zip$/.test(name))
            throw Error('测试更新地址无效');
          const file = path.join(fixtureRoot, name);
          const stream = fs.createReadStream(file);
          stream.statusCode = 200;
          stream.headers = {};
          return stream;
        };
      }
    }
    runtime.appUpdates = new UpdateService(updateOptions);
    runtime.saves = new Saves(path.join(app.getPath('userData'), 'save-backups'), { allowUnavailable: true });
    runtime.protectionArchives = new ProtectionArchives(app.getPath('userData'), () => runtime.store.get().settings.savePath);
    initializeGameEnvironment();
    runtime.timeline = new Timeline(
      resolveActiveTimelineDirectory(
        app.getPath('userData'),
        runtime.recoveredIsolation?.timelineDirectory || 'game-timeline',
      ).directory,
    );
    connectDetectedSaves();
    prepareConfiguredTimeline(runtime);
    const bridgeRoot = runtime.recoveredIsolation
      ? path.join(app.getPath('userData'), runtime.recoveredIsolation.bridgeDirectory)
      : bridgeStateRoot(runtime.game, app.getPath('userData'), isTest);
    runtime.bridge = new GameBridge(bridgeRoot, runtime.timeline, bridgeOptions(runtime, { app, isTest, gameCache, bridgeEvent }));
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) =>
      callback(false),
    );
    session.defaultSession.setPermissionCheckHandler(() => false);
    registerHandlers();
    openWindows();
    runtime.autoBackup = new AutoBackup(runtime.store, runtime.saves, (event) => broadcast('event', event), {
      ...(isTest && process.env.YIJIAN_TEST_AUTO_FAST ? { intervalMs: 150, settleMs: 100 } : {}),
      // Connected native checkpoints change slot 29 frequently. While waiting
      // for the game, keep protecting saved files and incoming cloud progress.
      isBlocked: autoBackupBlocked,
    });
    runtime.autoBackup.start();
    runtime.bridge.start();
    runtime.guidanceTimer = startGuidancePolling(runtime, { readGuidance, broadcast });
    runtime.appUpdates
      .restoreDownloaded()
      .then(() => {
        if (
          ((app.isPackaged && !isTest) || (isTest && process.env.YIJIAN_TEST_UPDATES === '1')) &&
          runtime.store.get().settings.checkUpdatesOnStart !== false
        )
          return runtime.appUpdates.check();
      })
      .catch(() => {});
    if (!isTest && process.argv.includes('--guard-game'))
      launchGame().catch((e) => resultFeedback('error', e.message, true));
  } catch (error) {
    dialog.showErrorBox('逸剑手札无法启动', error.message);
    app.quit();
  }
}

module.exports = { createGameProbe, bridgeOptions, startGuidancePolling, prepareConfiguredTimeline, registerSecondInstance, initializeApp };
