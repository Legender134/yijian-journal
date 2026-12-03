'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { createOverviewService } = require('../src/main/overview-service.cjs');

test('installation failure remains visible after startup checks and disappears after upgrading or a newer offer', () => {
  let current = '1.19.0';
  let receipt = { status: 'failed', version: '1.20.0', message: '无法安装新版，旧版本保持可用。' };
  const { updateState } = createOverviewService({}, {
    app: { getVersion: () => current, getPath: () => 'synthetic-userData' },
    readUpdateReceipt: () => receipt,
  });
  for (const phase of ['idle', 'available', 'ready']) {
    const result = updateState({ phase, version: phase === 'idle' ? null : '1.20.0' });
    assert.equal(result.error, receipt.message);
    assert.equal(result.installFailed, true);
    assert.equal(result.phase, phase === 'idle' ? 'error' : phase);
  }
  const interrupted = { phase: 'error', error: '网络断开' };
  assert.equal(updateState(interrupted).error, '网络断开');
  const newer = { phase: 'available', version: '1.21.0', error: '' };
  assert.equal(updateState(newer), newer);
  current = '1.20.0';
  const installed = { phase: 'idle', error: '' };
  assert.equal(updateState(installed), installed);
  receipt = { ...receipt, version: '99999999999999999999999.0.0' };
  assert.equal(updateState(installed), installed);
});

test('overview shares one current timeline snapshot and retains fields and protection faults', () => {
  let calls = 0,
    busy = false,
    selectedSavePath = 'synthetic-SaveGames';
  const context = {
    fs: { readdirSync: () => [] },
    bridge: {
      get busy() {
        return busy;
      },
      summary: () => ({
        enabled: true,
        ready: false,
        connected: false,
        latest: { id: 'snapshot-' + ++calls, at: 1000 },
        busy,
        count: 7,
        history: [{ id: 'history' }],
        error: '',
      }),
      connected: () => false,
    },
    timeline: { data: { enabled: true } },
    quitRequested: false,
    protectionJobPromise: null,
    tray: null,
    store: {
      activeGuidanceInput: () => ({ referenceMode: 'none' }),
      get: () => ({
        activeProfileId: 'p',
        profiles: [{ id: 'p', referenceMode: 'latest', goals: [] }],
        settings: { savePath: selectedSavePath, autoBackup: true },
      }),
    },
    saves: {
      busy: false,
      root: 'synthetic-backups',
      scan: () => ({ files: [] }),
      list: () => [],
      anomalies: () => [],
      pendingRestore: () => null,
    },
    autoBackup: {
      error: '',
      lastBackup: { at: 1000 },
      reset() {
        this.error = '';
        this.lastBackup = null;
      },
    },
    activity: { get: () => ({ fault: { message: 'Synthetic retained fault' }, events: [] }) },
    pendingBackupCare: () => [],
    game: { installed: false },
    app: { getVersion: () => '1.19.0', getPath: () => 'synthetic-userData' },
    shortcuts: null,
    shortcutReady: false,
    recoveredIsolation: null,
    readProtectionExportResult: () => null,
  };
  const { overview, health } = createOverviewService(context, {
    isTest: true, app: context.app, fileSystem: context.fs,
    listBackupCare: () => context.pendingBackupCare(),
    readExportReceipt: () => context.readProtectionExportResult(),
    readUpdateReceipt: () => null,
  });
  const result = overview();
  assert.equal(result.backupCare.length, 0);
  assert.equal(calls, 1);
  assert.equal(result.timeline.latest.id, result.health.timeline.latest.id);
  assert.equal(result.timeline.count, 7);
  assert.equal(result.timeline.history[0].id, 'history');
  assert.equal(result.health.backupStatus, 'watching');
  busy = true;
  context.currentHealth = health();
  assert.equal(calls, 2, 'standalone health is a fresh observation');
  assert.equal(context.currentHealth.timeline.busy, true);
  assert.equal(context.currentHealth.backupStatus, 'paused');
  context.bridge.summary = () => {
    calls++;
    return { enabled: false, connected: false, error: '' };
  };
  context.fault = overview();
  assert.equal(calls, 3);
  assert.equal(context.fault.timeline.error, 'Synthetic retained fault');
  assert.equal(context.fault.health.timeline.error, 'Synthetic retained fault');
  context.bridge.summary = () => ({ enabled: false, indexError: true, error: '时间线记录损坏' });
  context.unreadable = overview();
  assert.equal(context.unreadable.health.timeline.indexError, true);
  assert.equal(context.unreadable.health.protection.detail, '历史数量待核对');
  context.activity.get = () => ({ events: [] });
  context.bridge.summary = () => ({ enabled: false });
  context.autoBackup.lastBackup = { id: 'staged-copy', at: 1000 };
  context.pendingBackupCare = () => [{ id: 'synthetic-pending', ids: ['staged-copy'], phase: 'deleting' }];
  context.cleanupPending = overview();
  assert.equal(context.cleanupPending.backupCare[0].id, 'synthetic-pending');
  assert.equal(context.cleanupPending.health.lastBackup, null);
  assert.equal(context.cleanupPending.health.backupStatus, 'paused');
  assert.equal(context.cleanupPending.health.protection.ready, false);
  assert.equal(context.cleanupPending.health.protection.label, '副本清理待处理');
  context.saves.anomalies = () => [{ id: 'synthetic-damaged', recoverable: false }];
  context.readProtectionExportResult = () => ({ status: 'failed', message: '合成导出未完成' });
  context.recoveredIsolation = { retainedDirectory: 'journal-recovery-synthetic' };
  selectedSavePath = '';
  context.recovered = overview();
  assert.equal(context.recovered.backupAnomalies[0].recoverable, false);
  assert.equal(context.recovered.protectionExportResult.status, 'failed');
  assert.equal(context.recovered.journalRecovery.needsSaveConfirmation, true);
  assert.equal(context.recovered.journalRecovery.retainedDirectory, 'journal-recovery-synthetic');
  selectedSavePath = 'explicitly-confirmed-synthetic-SaveGames';
  context.confirmed = overview();
  assert.equal(context.confirmed.journalRecovery.needsSaveConfirmation, false);
  assert.equal(
    context.confirmed.journalRecovery.isolated,
    true,
    'old native records remain isolated after a new path is explicitly chosen',
  );
  context.pendingBackupCare = () => {
    throw Error('Synthetic storage offline');
  };
  assert.doesNotThrow(() => (context.offline = overview()));
  assert.equal(context.offline.backupInventoryError, 'Synthetic storage offline');
  assert.equal(context.offline.health.backupUnavailable, true);
  assert.equal(context.offline.health.lastBackup, null);
  assert.equal(context.offline.health.protection.ready, false);
  assert.equal(context.offline.health.protection.label, '备份目录暂不可用');
  assert(context.offline.journey && context.offline.flow, 'Read-only guidance remains available');
  context.pendingBackupCare = () => [];
  context.saves.list = () => {
    throw Error('Synthetic listing denied');
  };
  context.denied = overview();
  assert.equal(context.denied.backupInventoryError, 'Synthetic listing denied');
  context.saves.list = () => [];
  context.fs.readdirSync = () => {
    throw Error('Synthetic directory read denied');
  };
  context.headerDenied = health();
  assert.equal(context.headerDenied.backupUnavailable, true);
  assert.equal(context.headerDenied.lastBackup, null);
  context.fs.readdirSync = () => [];
  context.reconnected = overview();
  assert.equal(context.reconnected.backupInventoryError, '');
  assert.equal(context.reconnected.health.backupUnavailable, false);
  assert.equal(context.reconnected.health.lastBackup, null);
  assert.equal(!!context.reconnected.health.protection.ready, false);
});
