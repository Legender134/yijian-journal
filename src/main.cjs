'use strict';
const path = require('node:path');
const {
  app, BrowserWindow, ipcMain, dialog, shell, globalShortcut, session,
  Tray, Menu, nativeImage, Notification, screen,
} = require('electron');
const { createIpcGuard } = require('./main/ipc-guard.cjs');
const { createWindowManager } = require('./main/window-manager.cjs');
const { createQuitCoordinator } = require('./main/quit-coordinator.cjs');
const { createOverviewService } = require('./main/overview-service.cjs');
const { registerJournalHandlers } = require('./main/ipc-journal-handlers.cjs');
const {
  createProtectionJob, createBackupVerifier, registerProtectionHandlers,
} = require('./main/ipc-protection-handlers.cjs');
const { createBridgeActions, registerBridgeHandlers } = require('./main/ipc-bridge-handlers.cjs');
const { createGameProbe, initializeApp, registerSecondInstance } = require('./main/startup-controller.cjs');

app.setName('YijianJournal');
if (process.env.YIJIAN_TEST_DATA) app.setPath('userData', path.resolve(process.env.YIJIAN_TEST_DATA));
const isTest = !!process.env.YIJIAN_TEST_DATA;
const ownsInstance = isTest || app.requestSingleInstanceLock();
if (!ownsInstance) app.quit();

// Startup publishes the services here in order. Event callbacks also observe live window,
// migration and shutdown state throughout dialogs, renderer handoffs and recovery.
const runtime = {
  game: null, mainWindow: null, recoveryWindow: null, recoveredIsolation: null,
  startupRecoveryActive: false, shortcutReady: false, quitRequested: false, quitGranted: false,
  protectionJobPromise: null, pendingAppUpdate: null,
};
const gameCache = createGameProbe({ isTest });
const rendererReady = new Set();
const ipc = createIpcGuard(runtime, { ipcMain, BrowserWindow, isTest });
const overview = createOverviewService(runtime, { app, isTest, gameCache, broadcast: ipc.broadcast });
const protectionJob = createProtectionJob(runtime, ipc);
const windows = createWindowManager(runtime, {
  app, BrowserWindow, dialog, screen, globalShortcut, Tray, Menu, nativeImage, Notification,
  isTest, backgroundAllowed: !isTest || process.env.YIJIAN_TEST_TRAY === '1', gameCache, rendererReady,
  ...ipc, ...overview,
  releaseTimelinePreview: (id) => bridgeActions.releaseTimelinePreview(id),
  quickSave: () => bridgeActions.quickSave(),
  requestQuit: () => quit.requestQuit(),
  cancelQuit: () => quit.cancelQuit(),
});
const quit = createQuitCoordinator(runtime, {
  app, BrowserWindow, globalShortcut, rendererReady, owner: ipc.owner, broadcast: ipc.broadcast,
  health: overview.health, updateTray: windows.updateTray, showMain: windows.showMain,
});
const bridgeActions = createBridgeActions(runtime, {
  isTest, shell, gameCache, broadcast: ipc.broadcast, updateTray: windows.updateTray,
  resultFeedback: windows.resultFeedback, clearOperationFault: windows.clearOperationFault,
});
const checkedBackup = createBackupVerifier(runtime, {
  broadcast: ipc.broadcast, health: overview.health, resultFeedback: windows.resultFeedback,
});

function registerHandlers() {
  const handlers = { ...ipc, ...overview, app, dialog, shell, isTest, gameCache };
  registerJournalHandlers(runtime, handlers);
  registerProtectionHandlers(runtime, {
    ...handlers, protectionJob, checkedBackup, resultFeedback: windows.resultFeedback,
  });
  registerBridgeHandlers(runtime, {
    ...handlers, ...bridgeActions, requestQuit: quit.requestQuit,
    resultFeedback: windows.resultFeedback, clearOperationFault: windows.clearOperationFault,
  });
  windows.registerHandlers(ipc.handle);
  quit.registerHandlers(ipc.handle);
}

registerSecondInstance(runtime, {
  app, showMain: windows.showMain, launchGame: bridgeActions.launchGame, resultFeedback: windows.resultFeedback,
});
quit.registerLifecycle();
app.whenReady().then(() => {
  if (!ownsInstance) return;
  return initializeApp(runtime, {
    app, BrowserWindow, ipcMain, dialog, session, isTest, gameCache, registerHandlers,
    ...overview, broadcast: ipc.broadcast, openWindows: windows.openWindows,
    bridgeEvent: windows.bridgeEvent, launchGame: bridgeActions.launchGame, resultFeedback: windows.resultFeedback,
  });
});
