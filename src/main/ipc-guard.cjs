'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { protectionExportReceipt } = require('../core/backup-anomalies.cjs');

const htmlPath = path.join(__dirname, '..', 'renderer', 'index.html');
const validUrl = (url) => {
  try {
    return (
      new URL(url).pathname === new URL(pathToFileURL(htmlPath)).pathname && new URL(url).protocol === 'file:'
    );
  } catch {
    return false;
  }
};

function failureResponse(name, e) {
  const failure = { ok: false, error: e.message || '操作未完成，请重试' };
  for (const key of ['code', 'reasonCode', 'backupId', 'directory', 'diagnostic'])
    if (typeof e[key] === 'string') failure[key] = e[key].slice(0, key === 'diagnostic' ? 4000 : 2000);
  if (typeof e.published === 'boolean') failure.published = e.published;
  if (name === 'protection-export') {
    const receipt = protectionExportReceipt(e.exportResult);
    if (receipt) failure.exportResult = receipt;
  }
  return failure;
}

function createIpcGuard(runtime, { ipcMain, BrowserWindow, isTest = false }) {
  // Intercept registered operations inside the sender/protection checks, in the test main process only.
  const wrappers = isTest === true ? new Map() : null;
  if (wrappers) {
    globalThis.__yijianTestIpc = Object.freeze({
      wrap(channel, wrapper) {
        if (!wrappers.has(channel)) throw Error('Unknown test IPC channel: ' + channel);
        if (typeof wrapper !== 'function') throw TypeError('Expected a test IPC wrapper');
        if (wrappers.get(channel)) throw Error('Test IPC channel already wrapped: ' + channel);
        wrappers.set(channel, wrapper);
      },
      restore(channel) {
        if (!wrappers.has(channel)) throw Error('Unknown test IPC channel: ' + channel);
        wrappers.set(channel, null);
      },
    });
  }
  function isTrustedSender(event) {
    return !!event.senderFrame && event.senderFrame === event.sender.mainFrame && validUrl(event.senderFrame.url);
  }

  function assertTrustedEvent(event) {
    if (!isTrustedSender(event)) throw new Error('界面来源无效');
  }

  function handle(name, fn) {
    const channel = `journal:${name}`;
    function assertAllowed(event) {
      assertTrustedEvent(event);
      if (
        runtime.protectionJobPromise &&
        [
          'choose-saves',
          'use-detected-saves',
          'timeline-save',
          'timeline-load',
          'timeline-configure',
          'start-assistance',
          'launch-game',
          'bridge-install',
          'bridge-disable',
          'restore',
          'recover-restore',
          'timeline-recover',
          'backup',
          'rename-backup',
          'verify-backup',
          'import',
          'export',
        ].includes(name)
      )
        throw Error('正在处理保护资料，请等待完成再操作存档');
    }
    async function invoke(event, ...args) {
      try {
        assertAllowed(event);
        return { ok: true, data: await fn(event, ...args) };
      } catch (error) {
        return failureResponse(name, error);
      }
    }
    ipcMain.handle(channel, async (event, ...args) => {
      const wrapper = wrappers?.get(channel);
      if (!wrapper) return invoke(event, ...args);
      try {
        assertAllowed(event);
        const next = (_wrapperEvent, ...values) => invoke(event, ...values);
        return await wrapper(next, event, ...args);
      } catch (error) {
        return failureResponse(name, error);
      }
    });
    wrappers?.set(channel, null);
  }

  function owner(event) {
    return BrowserWindow.fromWebContents(event.sender) || runtime.mainWindow;
  }

  function broadcast(channel, data) {
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed()) continue;
      const contents = w.webContents;
      if (contents.isDestroyed()) continue;
      if (channel === 'state' && validUrl(contents.getURL())) {
        const factor = (data.settings.readingScale || 100) / 100;
        if (Math.abs(contents.getZoomFactor() - factor) > 0.001) contents.setZoomFactor(factor);
      }
      try {
        contents.send(`journal:${channel}`, data);
      } catch (error) {
        if (!contents.isDestroyed()) throw error;
      }
    }
  }

  return { handle, owner, broadcast, isTrustedSender, assertTrustedEvent };
}

module.exports = { createIpcGuard, htmlPath };
