'use strict';

const { QuitHandoff } = require('../core/quit-handoff.cjs');
const { launchUpdateInstall } = require('../core/app-update-install.cjs');

function createQuitCoordinator(runtime, {
  app, BrowserWindow, globalShortcut, owner, broadcast, health, updateTray, showMain, rendererReady,
  quitHandoff = new QuitHandoff(), launchInstaller = launchUpdateInstall,
}) {
  function requestQuit() {
    if (runtime.quitPromise) return runtime.quitPromise;
    runtime.quitRequested = true;
    broadcast('event', { type: 'health', health: health() });
    updateTray();
    runtime.quitPromise = (async () => {
      try {
        await runtime.protectionJobPromise?.catch(() => {});
        const prepared = await quitHandoff.prepare(
          BrowserWindow.getAllWindows().filter(
            (win) => !win.isDestroyed() && rendererReady.has(win.webContents.id),
          ),
        );
        if (!prepared) {
          cancelQuit();
          return;
        }
        await runtime.bridge?.quiesce();
        if (runtime.pendingAppUpdate) {
          await launchInstaller(runtime.pendingAppUpdate);
          runtime.pendingAppUpdate = null;
        }
        runtime.quitGranted = true;
        app.quit();
      } catch (e) {
        cancelQuit();
        broadcast('event', { type: 'error', text: e.message });
      }
    })();
    return runtime.quitPromise;
  }
  function cancelQuit() {
    runtime.pendingAppUpdate = null;
    quitHandoff.cancel();
    runtime.quitRequested = false;
    runtime.quitGranted = false;
    runtime.quitPromise = null;
    if (runtime.bridge) runtime.bridge.quiescing = false;
    showMain();
    broadcast('event', { type: 'health', health: health() });
    updateTray();
  }

  function registerHandlers(handle) {
    handle('quit-ready', (event, value) => {
      const accepted = quitHandoff.acknowledge(event.sender.id, value);
      if (!value.ready && owner(event) === runtime.companion.window) runtime.companion.showEdits();
      return accepted;
    });
  }

  function registerLifecycle() {
    app.on('window-all-closed', () => {
      if (runtime.startupRecoveryActive) return;
      if (!runtime.tray || runtime.quitGranted) app.quit();
    });
    app.on('before-quit', (event) => {
      if (!runtime.quitGranted && runtime.bridge) {
        event.preventDefault();
        requestQuit();
      }
    });
    app.on('will-quit', () => {
      runtime.appUpdates?.cancel();
      clearInterval(runtime.trayTimer);
      clearInterval(runtime.guidanceTimer);
      runtime.tray?.destroy();
      runtime.autoBackup?.dispose();
      runtime.bridge?.dispose();
      runtime.companion?.dispose();
      globalShortcut.unregisterAll();
    });
  }

  return { requestQuit, cancelQuit, registerHandlers, registerLifecycle };
}

module.exports = { createQuitCoordinator };
