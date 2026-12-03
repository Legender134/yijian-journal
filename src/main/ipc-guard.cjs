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

function createIpcGuard(runtime, { ipcMain, BrowserWindow }) {
  function isTrustedSender(event) {
    return !!event.senderFrame && event.senderFrame === event.sender.mainFrame && validUrl(event.senderFrame.url);
  }

  function assertTrustedEvent(event) {
    if (!isTrustedSender(event)) throw new Error('界面来源无效');
  }

  function handle(name, fn) {
    ipcMain.handle(`journal:${name}`, async (event, ...args) => {
      try {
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
        return { ok: true, data: await fn(event, ...args) };
      } catch (e) {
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
    });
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
