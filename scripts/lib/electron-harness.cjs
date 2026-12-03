'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');

async function closeApp(
  session,
  { kill = process.kill, gracefulTimeoutMs = 15000, forceTimeoutMs = 2000 } = {},
) {
  const closing = session.app;
  const closingPid = session.appPid;
  if (!closing) return;
  let timer, exitTimer;
  let closed = false;
  closing.once('close', () => {
    closed = true;
  });
  try {
    await Promise.race([
      closing.close(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error('Smoke application did not finish graceful shutdown')),
          gracefulTimeoutMs,
        );
      }),
    ]);
  } catch (error) {
    // A failed synthetic run must not wait forever or leave another test instance.
    try {
      await Promise.race([
        closing.evaluate(({ app }, expected) => {
          if (app.getPath('userData') !== expected)
            throw Error('Refusing to force-close a foreign application');
          app.exit(1);
        }, path.resolve(session.data)),
        new Promise((_, reject) => {
          exitTimer = setTimeout(() => reject(Error('Smoke forced exit timed out')), forceTimeoutMs);
        }),
      ]);
    } catch {}
    if (!closed && Number.isSafeInteger(closingPid)) {
      try {
        kill(closingPid, 'SIGKILL');
      } catch {}
    }
    throw error;
  } finally {
    clearTimeout(timer);
    clearTimeout(exitTimer);
    if (session.app === closing) {
      session.app = null;
      session.appPid = null;
    }
  }
}

async function handoffToMain({ app, nativeHandoffs }, trigger) {
  // Minimize an existing destination on every handoff. The closed-main case
  // must create its destination through the real click, not test setup.
  await app.evaluate(({ BrowserWindow }) => {
    const live = (w) => !w?.isDestroyed?.() && !w?.webContents?.isDestroyed?.();
    const main = BrowserWindow.getAllWindows().find(
      (w) => live(w) && !w.webContents.getURL().includes('compact=1'),
    );
    const source = BrowserWindow.getAllWindows().find(
      (w) => live(w) && w.webContents.getURL().includes('compact=1'),
    );
    globalThis.smokeHandoffPreparation = main ? 'minimized' : 'closed';
    if (main) main.minimize();
    globalThis.smokeNativeHandoff = null;
    source.once('hide', () => {
      const destination = BrowserWindow.getAllWindows().find(
        (w) => live(w) && !w.webContents.getURL().includes('compact=1'),
      );
      globalThis.smokeNativeHandoff = {
        visible: !!destination?.isVisible(),
        minimized: destination?.isMinimized() ?? null,
        focused: !!destination?.isFocused(),
      };
    });
  });
  await trigger.click();
  const native = await app.evaluate(async ({ BrowserWindow }) => {
    const live = (w) => !w?.isDestroyed?.() && !w?.webContents?.isDestroyed?.();
    if (!globalThis.smokeNativeHandoff)
      await new Promise((resolve, reject) => {
        const source = BrowserWindow.getAllWindows().find(
          (w) => live(w) && w.webContents.getURL().includes('compact=1'),
        );
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          source.removeListener('hide', done);
          reject(Error('The source did not finish its native handoff'));
        }, 10000);
        source.once('hide', done);
      });
    const main = BrowserWindow.getAllWindows().find(
      (w) => live(w) && !w.webContents.getURL().includes('compact=1'),
    );
    return {
      preparation: globalThis.smokeHandoffPreparation,
      atSourceHide: globalThis.smokeNativeHandoff,
      destination: { visible: !!main?.isVisible(), minimized: main?.isMinimized() ?? null },
    };
  });
  nativeHandoffs.push(native);
  assert(native.atSourceHide, 'The source must complete its native handoff');
  assert(native.atSourceHide.visible && !native.atSourceHide.minimized, JSON.stringify(native));
  assert(native.destination.visible && !native.destination.minimized, JSON.stringify(native));
}

module.exports = { closeApp, handoffToMain };
