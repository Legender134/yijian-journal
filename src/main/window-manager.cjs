'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { GameWindow } = require('../core/game-window.cjs');
const { CompanionWindow } = require('../core/companion-window.cjs');
const { fitBounds, applyBounds } = require('../core/window-layout.cjs');
const { Shortcuts, DEFAULTS: DEFAULT_SHORTCUTS } = require('../core/shortcuts.cjs');
const { handbookContext } = require('../core/handbook-context.cjs');
const { htmlPath } = require('./ipc-guard.cjs');

function createMainPresenter(runtime, { makeWindow, nativePaintReady }) {
  return function showMain() {
    if (!runtime.mainWindow || runtime.mainWindow.isDestroyed()) {
      runtime.mainWindow = makeWindow();
      runtime.mainWindow.on('closed', () => {
        runtime.mainWindow = null;
      });
    } else if (nativePaintReady.has(runtime.mainWindow)) {
      runtime.mainWindow.show();
      if (runtime.mainWindow.isMinimized()) runtime.mainWindow.restore();
      runtime.mainWindow.focus();
    }
    return runtime.mainWindow;
  };
}

function registerWindowActions(runtime, {
  handle, owner, showMain, rendererReady, pendingActions, nativePaintReady, mainPaintWaiters,
  releaseTimelinePreview, gameCache, broadcast, screen, requestQuit,
  parseContext = handbookContext, paintTimeoutMs = 30000,
}) {
  async function handoffToMain(w, context) {
    const reading = context === undefined ? null : parseContext(context);
    if (reading && reading.profileId !== runtime.store.get().activeProfileId)
      throw Error('手札周目已变化，请重新打开');
    const main = showMain();
    // Restore the destination before hiding the window handling this click.
    if (w === runtime.companion.window) {
      if (!nativePaintReady.has(main)) {
        let waiting = mainPaintWaiters.get(main);
        if (!waiting) {
          waiting = new Promise((resolve, reject) => {
            const contents = main.webContents;
            const finish = (error) => {
              clearTimeout(timer);
              mainPaintWaiters.delete(main);
              main.removeListener('ready-to-show', ready);
              main.removeListener('closed', closed);
              contents.removeListener('did-fail-load', failed);
              if (error) {
                // A failed fresh window must not be reused as a ready page
                // by the next request. The companion still owns the edits.
                if (!main.isDestroyed()) main.destroy();
                reject(error);
              } else resolve();
            };
            const ready = () => {
              nativePaintReady.add(main);
              main.show();
              main.focus();
              finish();
            };
            const closed = () => finish(Error('主窗口已关闭，请重试'));
            const failed = () => finish(Error('主窗口加载失败，请重试'));
            const timer = setTimeout(() => finish(Error('主窗口打开超时，请重试')), paintTimeoutMs);
            main.once('ready-to-show', ready);
            main.once('closed', closed);
            contents.once('did-fail-load', failed);
          });
          mainPaintWaiters.set(main, waiting);
        }
        await waiting;
      }
      if (reading && reading.profileId !== runtime.store.get().activeProfileId)
        throw Error('手札周目已变化，请重新打开');
      await runtime.companion.collapse(false);
    }
    if (reading) {
      const message = { action: 'handbook', context: reading };
      if (rendererReady.has(main.webContents.id)) main.webContents.send('journal:action', message);
      else pendingActions.set(main.webContents.id, message);
    }
  }

  handle('window', async (event, action, context) => {
    const w = owner(event);
    if (action === 'minimize') w.minimize();
    else if (action === 'maximize') w.isMaximized() ? w.unmaximize() : w.maximize();
    else if (action === 'close') w.close();
    else if (action === 'main') {
      await handoffToMain(w, context);
    } else if (action === 'tuck' || action === 'untuck') {
      if (w !== runtime.companion.window) throw Error('只可收放随行面板');
      if (action === 'tuck') {
        releaseTimelinePreview(event.sender.id);
        await runtime.companion.tuck();
      } else if (runtime.companion.mode === 'tucked') runtime.companion.expand();
    } else if (action === 'quit') requestQuit();
    else if (action === 'reset-layout') {
      if (w === runtime.companion.window) {
        const state = runtime.store.mutate({ type: 'settings', value: { companionPosition: 'top-right' } });
        gameCache.invalidate();
        runtime.companion.resetLayout();
        broadcast('state', state);
      } else {
        if (w.isMaximized()) w.unmaximize();
        runtime.windowLayout.reset('main');
        const area = screen.getPrimaryDisplay().workArea;
        w.setMinimumSize(Math.min(760, area.width), Math.min(520, area.height));
        applyBounds(
          w,
          fitBounds(
            {
              x: area.x + Math.round((area.width - Math.min(1340, area.width)) / 2),
              y: area.y + Math.round((area.height - Math.min(880, area.height)) / 2),
              width: 1340,
              height: 880,
            },
            area,
            { width: 760, height: 520 },
          ),
        );
      }
    } else throw new Error('窗口操作无效');
    return true;
  });
}

function createOperationFeedback(runtime, { broadcast, isTest, Notification, updateTray }) {
  let lastNotificationAt = 0;

  function clearOperationFault() {
    try {
      runtime.activity.clearFault();
    } catch {
      runtime.activity.warning = '保存已完成，但操作记录无法更新。请检查本机数据目录可写及剩余空间。';
    }
  }
  function resultFeedback(level, message, notify = false) {
    let result;
    try {
      result = runtime.activity.record(level, message);
    } catch {
      runtime.activity.warning = '操作结果未能写入本机，请检查数据目录及剩余空间。';
      result = { level, message: message + '；操作结果记录未能写入', at: Date.now() };
    }
    broadcast('event', { type: 'operation', result });
    if (
      notify &&
      !isTest &&
      runtime.store.get().settings.saveFeedback &&
      Date.now() - lastNotificationAt > 1000 &&
      Notification.isSupported()
    ) {
      new Notification({ title: '逸剑手札', body: message, silent: true }).show();
      lastNotificationAt = Date.now();
    }
    updateTray();
    return result;
  }
  function bridgeEvent(event) {
    if (event.type === 'error') resultFeedback('error', event.text, true);
    if (event.type === 'timeline') clearOperationFault();
    broadcast('event', event);
    updateTray();
  }

  return { resultFeedback, clearOperationFault, bridgeEvent };
}

function createWindowManager(runtime, {
  app, BrowserWindow, dialog, screen, globalShortcut, Tray, Menu, nativeImage, Notification,
  isTest, backgroundAllowed, gameCache, owner, broadcast, rendererReady,
  readCompanion, refreshGameEnvironment, health, releaseTimelinePreview, requestQuit, cancelQuit, quickSave,
}) {
  const nativePaintReady = new WeakSet(), mainPaintWaiters = new WeakMap();
  const pendingActions = new Map(), trayImages = new Map();
  const showMain = createMainPresenter(runtime, { makeWindow, nativePaintReady });
  const feedback = createOperationFeedback(runtime, { broadcast, isTest, Notification, updateTray });
  const { resultFeedback } = feedback;

  function makeWindow(compact = false) {
    const savedLayout = !compact && runtime.windowLayout?.get('main');
    const display = savedLayout ? screen.getDisplayMatching(savedLayout) : screen.getPrimaryDisplay();
    const area = display.workArea;
    const initial = fitBounds(
      savedLayout || {
        x: area.x + Math.round((area.width - Math.min(1340, area.width)) / 2),
        y: area.y + Math.round((area.height - Math.min(880, area.height)) / 2),
        width: 1340,
        height: 880,
      },
      area,
      { width: 760, height: 520 },
    );
    const win = new BrowserWindow({
      ...(!compact ? initial : { width: 460, height: 660 }),
      minWidth: compact ? 200 : Math.min(760, area.width),
      minHeight: compact ? 90 : Math.min(520, area.height),
      frame: false,
      show: false,
      title: compact ? '逸剑手札 · 随行' : '逸剑手札',
      backgroundColor: '#f5f3ec',
      icon: path.join(__dirname, '..', 'assets', 'icon.png'),
      autoHideMenuBar: true,
      skipTaskbar: compact,
      resizable: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        zoomFactor: (runtime.store.get().settings.readingScale || 100) / 100,
      },
    });
    win.setMenu(null);
    if (!compact) {
      const remember = () => {
        if (win.isDestroyed() || win.isMinimized()) return;
        runtime.windowLayout.remember('main', win.getNormalBounds(), win.isMaximized());
        try {
          runtime.windowLayout.save();
        } catch (error) {
          resultFeedback('error', '窗口布局暂未保存：' + error.message);
        }
      };
      for (const event of ['moved', 'resized', 'maximize', 'unmaximize', 'close']) win.on(event, remember);
    }
    if (!compact)
      win.on('close', (event) => {
        if (runtime.tray && !runtime.quitGranted) {
          event.preventDefault();
          win.hide();
          releaseTimelinePreview(senderId);
          win.webContents.send('journal:action', { action: 'hide' });
        }
      });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('will-attach-webview', (event) => event.preventDefault());
    const senderId = win.webContents.id;
    win.webContents.on('will-prevent-unload', () => {
      if (!runtime.quitRequested) return;
      // Edits made after the acknowledgement still cancel exit without relying on health delivery.
      cancelQuit();
    });
    win.webContents.once('destroyed', () => {
      releaseTimelinePreview(senderId);
      rendererReady.delete(senderId);
      pendingActions.delete(senderId);
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      if (compact) {
        win.destroy();
        return;
      }
      if (!isTest)
        dialog.showErrorBox('逸剑手札', `界面意外退出（${details.reason}）。记录已保存在本机，请重新打开。`);
    });
    win.loadFile(htmlPath, { query: compact ? { compact: '1' } : {} });
    if (compact) {
      win.setAlwaysOnTop(true, 'floating');
      win.setFocusable(false);
      win.setIgnoreMouseEvents(true);
    }
    win.once('ready-to-show', () => {
      nativePaintReady.add(win);
      if (!compact) applyBounds(win, initial);
      if (!compact && savedLayout?.maximized) win.maximize();
      if (!compact && (!isTest || !process.env.YIJIAN_TEST_HIDDEN)) win.show();
    });
    return win;
  }
  function toggleCompact() {
    return runtime.companion.expand();
  }

  function sendAction(action) {
    if (runtime.quitRequested) return;
    let w;
    if (
      runtime.windowMonitor?.state?.gameForeground ||
      (runtime.companion?.mode === 'expanded' && runtime.windowMonitor?.state?.available && runtime.windowMonitor.state.ownForeground)
    ) {
      if (runtime.companion.mode !== 'expanded') runtime.companion.expand();
      w = runtime.companion.window;
    } else w = showMain();
    if (rendererReady.has(w.webContents.id)) w.webContents.send('journal:action', { action });
    else pendingActions.set(w.webContents.id, action);
  }

  function updateTray() {
    if (!runtime.tray || runtime.tray.isDestroyed()) return;
    refreshGameEnvironment();
    const snapshot = health(),
      t = snapshot.timeline,
      protection = snapshot.protection,
      status = protection.label;
    const state = protection.warning ? 'warning' : protection.ready ? 'ready' : 'pending';
    if (!trayImages.has(state)) {
      const image = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', `tray-${state}-16.png`));
      for (const size of [20, 24, 32])
        image.addRepresentation({
          scaleFactor: size / 16,
          buffer: fs.readFileSync(path.join(__dirname, '..', 'assets', `tray-${state}-${size}.png`)),
        });
      trayImages.set(state, image);
    }
    runtime.tray.setImage(trayImages.get(state));
    runtime.tray.setToolTip(
      '逸剑手札 · ' +
        status +
        (protection.at
          ? '\n' +
            protection.detail +
            ' ' +
            new Date(protection.at).toLocaleTimeString('zh-CN', { hour12: false })
          : ''),
    );
    runtime.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开逸剑手札', click: () => showMain() },
        { label: status, enabled: false },
        { label: protection.reason, enabled: false },
        { label: runtime.activity?.get().events[0]?.message || '尚无手动操作结果', enabled: false },
        { type: 'separator' },
        {
          label: '立即保存进度',
          enabled: !runtime.quitRequested && !!t?.ready && !t.busy && !t.pending,
          click: quickSave,
        },
        { label: '查看历史存档', enabled: !runtime.quitRequested, click: () => sendAction('history') },
        {
          label: '查看读档前进度',
          enabled: !runtime.quitRequested && !!runtime.timeline?.summary().returnRecord,
          click: () => sendAction('return'),
        },
        { type: 'separator' },
        { label: '退出手札（停止自动保存）', click: () => requestQuit() },
      ]),
    );
  }
  function createTray() {
    if (!backgroundAllowed) return;
    try {
      runtime.tray = new Tray(
        nativeImage
          .createFromPath(path.join(__dirname, '..', 'assets', 'icon.png'))
          .resize({ width: 16, height: 16 }),
      );
      runtime.tray.on('double-click', () => showMain());
      updateTray();
      runtime.trayTimer = setInterval(updateTray, 5000);
    } catch {
      runtime.tray = null;
      broadcast('event', { type: 'error', text: '托盘创建失败，关闭主窗口将退出；请保持窗口运行以自动保存' });
    }
  }

  function openWindows() {
    runtime.windowMonitor = new GameWindow(
      app.isPackaged
        ? path.join(process.resourcesPath, 'YijianWindow.exe')
        : path.join(__dirname, '..', '..', '.build', 'YijianWindow.exe'),
      !isTest && runtime.game.path
        ? path.join(runtime.game.path, 'Wandering_Sword', 'Binaries', 'Win64', 'JH-Win64-Shipping.exe')
        : null,
    );
    runtime.companion = new CompanionWindow({
      create: () => makeWindow(true),
      monitor: runtime.windowMonitor,
      screen,
      settings: () => runtime.store.get().settings,
      layout: runtime.windowLayout,
      layoutError: (error) => resultFeedback('error', '随行布局暂未保存：' + error.message),
      quiet: () => runtime.bridge.hintQuiet(),
    });
    const fitWindows = () => {
      if (runtime.mainWindow && !runtime.mainWindow.isDestroyed() && !runtime.mainWindow.isMaximized()) {
        const current = runtime.mainWindow.getNormalBounds();
        const area = screen.getDisplayMatching(current).workArea;
        runtime.mainWindow.setMinimumSize(Math.min(760, area.width), Math.min(520, area.height));
        applyBounds(runtime.mainWindow, fitBounds(current, area, { width: 760, height: 520 }));
      }
      runtime.companion.update();
    };
    screen.on('display-removed', fitWindows);
    screen.on('display-metrics-changed', fitWindows);
    showMain();
    runtime.startupRecoveryActive = false;
    if (!isTest) runtime.windowMonitor.start();
    if (!isTest) runtime.shortcutReady = globalShortcut.register('CommandOrControl+Alt+J', toggleCompact);
    runtime.shortcuts = new Shortcuts(
      globalShortcut,
      { save: quickSave, history: () => sendAction('history') },
      !isTest,
    );
    runtime.shortcuts.start(runtime.store.get().settings.shortcuts || DEFAULT_SHORTCUTS);
    createTray();
  }

  function registerHandlers(handle) {
    handle('companion-snapshot', () => readCompanion());
    handle('companion-collapse', (event) => {
      if (owner(event) !== runtime.companion.window) throw Error('只可收起随行面板');
      releaseTimelinePreview(event.sender.id);
      return runtime.companion.collapse();
    });
    handle('ready', (event) => {
      // Recreated windows may inherit Chromium's previous page zoom after navigation.
      event.sender.setZoomFactor((runtime.store.get().settings.readingScale || 100) / 100);
      rendererReady.add(event.sender.id);
      if (owner(event) === runtime.companion.window) runtime.companion.rendererReady();
      const action = pendingActions.get(event.sender.id);
      pendingActions.delete(event.sender.id);
      if (action) event.sender.send('journal:action', typeof action === 'string' ? { action } : action);
      return true;
    });
    handle('compact', () => toggleCompact());
    registerWindowActions(runtime, {
      handle, owner, showMain, rendererReady, pendingActions, nativePaintReady, mainPaintWaiters,
      releaseTimelinePreview, gameCache, broadcast, screen, requestQuit,
    });
  }

  return { makeWindow, showMain, toggleCompact, updateTray, openWindows, registerHandlers, ...feedback };
}

module.exports = { createWindowManager, createMainPresenter, registerWindowActions, createOperationFeedback };
