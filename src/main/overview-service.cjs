'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { goalProgress } = require('../core/goal-progress.cjs');
const { resolveReferenceMode, selectReferenceFile } = require('../core/reference-resolver.cjs');
const { resourceBudget } = require('../core/resource-budget.cjs');
const { readProtectionExportResult } = require('../core/complete-migration.cjs');
const { listPending: pendingBackupCare } = require('../core/backup-care.cjs');
const { journeyPlan } = require('../core/journey-plan.cjs');
const { priorityReferenceProfile } = require('../core/resource-priority.cjs');
const catalog = require('../data/catalog.cjs');
const { discoverSaveFolders } = require('../core/saves.cjs');
const { activeSteamId } = require('../core/game-bridge.cjs');
const { selectSaveFolder } = require('../core/quick-start.cjs');
const { protectionStatus } = require('../core/protection-status.cjs');
const { DEFAULTS: DEFAULT_SHORTCUTS } = require('../core/shortcuts.cjs');
const { companionSnapshot } = require('../core/companion.cjs');
const { flowSnapshot } = require('../core/flow.cjs');
const { compareVersions } = require('../core/app-updates.cjs');
const { readInstallResult } = require('../core/app-update-install.cjs');

function createOverviewService(runtime, {
  app, isTest, gameCache, broadcast,
  fileSystem = fs,
  listBackupCare = pendingBackupCare,
  readExportReceipt = readProtectionExportResult,
  readUpdateReceipt = readInstallResult,
  discoverFolders = discoverSaveFolders,
  selectFolder = selectSaveFolder,
}) {
  let gameCheckedAtLastRefresh;
  let refreshingGameEnvironment = false;

  function updateState(status = runtime.appUpdates?.status() || { phase: 'idle', currentVersion: app.getVersion() }) {
    const result = readUpdateReceipt(path.join(app.getPath('userData'), 'app-updates'));
    try {
      if (
        result?.status === 'failed' &&
        compareVersions(result.version, app.getVersion()) > 0 &&
        ['idle', 'available', 'ready', 'error'].includes(status.phase) &&
        (!status.version || result.version === status.version)
      )
        return {
          ...status,
          phase: status.phase === 'idle' ? 'error' : status.phase,
          installFailed: true,
          error: status.error || result.message,
        };
    } catch {
      /* Ignore a malformed local receipt without interrupting normal use. */
    }
    return status;
  }

  function autoBackupBlocked(
    care = runtime.saves ? listBackupCare({ saves: runtime.saves }).filter((p) => p.blocking !== false) : [],
  ) {
    return (
      runtime.quitRequested ||
      !!runtime.protectionJobPromise ||
      care.length > 0 ||
      runtime.bridge?.busy ||
      runtime.bridge?.loadQueued ||
      runtime.bridge?.quiescing ||
      (runtime.timeline?.data.enabled && runtime.bridge?.connected())
    );
  }
  function inspectBackups(includeItems = false) {
    const result = { care: [], backups: [], anomalies: [], error: '' };
    if (!runtime.saves) return result;
    try {
      result.care = listBackupCare({ saves: runtime.saves });
      if (includeItems) {
        if (runtime.saves.scanBackups) Object.assign(result, runtime.saves.scanBackups());
        else {
          result.backups = runtime.saves.list();
          result.anomalies = runtime.saves.anomalies();
        }
      } else fileSystem.readdirSync(runtime.saves.root);
    } catch (error) {
      // Preserve any records read successfully, but never present a failed
      // inventory as an authoritative empty list or a verified latest backup.
      result.error = error.message || '备份目录暂无法读取';
      // A brief outage observed here must also invalidate the automatic cache;
      // reconnection cannot restore protection until the copy is verified again.
      runtime.autoBackup?.reset({ keepError: true });
    }
    return result;
  }
  function healthSnapshot(t = runtime.bridge?.summary(), inspection = inspectBackups()) {
    const fault = runtime.activity?.get().fault;
    const backupCareRecords = inspection.care;
    const backupCare = backupCareRecords.filter((p) => p.blocking !== false);
    if (t && !t.enabled && !t.error && fault) t.error = fault.message;
    const snapshot = {
      timeline: t && {
        enabled: t.enabled,
        busy: t.busy,
        ready: t.ready,
        connected: t.connected,
        error: t.error,
        indexError: t.indexError,
        reason: t.reason,
        pending: !!t.pending,
        latest: t.latest,
        quiescing: runtime.quitRequested || t.quiescing,
      },
      background: !!runtime.tray,
      operation: runtime.activity?.get().events[0] || null,
      quitting: runtime.quitRequested,
      recovery: !!runtime.saves?.pendingRestore(),
      backupCare,
      backupCareRecords,
      saveConnected: !!runtime.store?.get().settings.savePath,
      backupUnavailable: !!inspection.error,
      backupError: inspection.error || runtime.autoBackup?.error || '',
      lastBackup:
        inspection.error || backupCare.some((p) => p.ids?.includes(runtime.autoBackup?.lastBackup?.id))
          ? null
          : runtime.autoBackup?.lastBackup || null,
      backupStatus: inspection.error
        ? 'error'
        : !runtime.store?.get().settings.autoBackup
          ? 'disabled'
          : autoBackupBlocked(backupCare)
            ? 'paused'
            : runtime.autoBackup?.error
              ? 'error'
              : 'watching',
    };
    snapshot.protection = protectionStatus(snapshot);
    return snapshot;
  }

  function readGuidance(input = runtime.store.activeGuidanceInput()) {
    return input.referenceMode === 'latest' ? runtime.bridge?.liveGuidance(input.savePath) || null : null;
  }
  function readCompanion() {
    const state = runtime.store.get(),
      profile = state.profiles.find((p) => p.id === state.activeProfileId);
    let reference = null,
      error = '';
    if (resolveReferenceMode(profile) !== 'none' && state.settings.savePath) {
      const scan = runtime.saves.scan(state.settings.savePath);
      const { file: selected, missingReason } = selectReferenceFile(profile, scan);
      error = scan.error || missingReason;
      if (selected) {
        if (Date.now() - Date.parse(selected.modifiedAt) < 1000 || runtime.bridge.busy)
          error = '存档正在更新，稍后核对';
        else
          try {
            reference = runtime.saves.details(state.settings.savePath, selected.name);
          } catch (e) {
            error = e.message;
          }
      }
    }
    return {
      ...companionSnapshot(state, catalog, reference, error, readGuidance()),
      ...runtime.companion.status(),
    };
  }

  function detected() {
    return isTest
      ? []
      : discoverFolders(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'));
  }
  function assertSaveSelectionReady() {
    if (runtime.protectionJobPromise) throw Error('请等待保护资料迁移完成');
    if (runtime.quitRequested || runtime.bridge.quiescing) throw Error('手札正在退出，请等待存读档完成');
    if (runtime.bridge.busy || runtime.bridge.loadQueued || runtime.timeline.data.pending) throw Error('请先完成或核对时间线操作');
    if (runtime.saves.busy || runtime.saves.pendingRestore()) throw Error('请先完成或核对完整存档恢复');
  }
  function connectDetectedSaves() {
    if (
      runtime.recoveredIsolation?.disableAutoDiscovery ||
      runtime.quitRequested ||
      runtime.saves.busy ||
      runtime.bridge?.quiescing ||
      runtime.store.get().settings.savePath ||
      runtime.timeline?.error ||
      runtime.timeline?.data.pending ||
      runtime.saves.pendingRestore() ||
      runtime.bridge?.busy ||
      runtime.bridge?.loadQueued
    )
      return;
    const source = selectFolder(detected(), activeSteamId);
    if (!source) return;
    runtime.timeline.configure(source, false, 10);
    const state = runtime.store.setPath('savePath', source);
    gameCache.invalidate();
    if (runtime.bridge && !isTest) {
      try {
        runtime.bridge.connect(source);
        runtime.bridge.error = '';
      } catch (e) {
        runtime.bridge.error = runtime.timeline.data.enabled ? e.message : '';
      }
    }
    runtime.autoBackup?.reset();
    runtime.autoBackup?.check();
    broadcast('state', state);
  }
  function initializeGameEnvironment() {
    runtime.game = gameCache.get();
    gameCheckedAtLastRefresh = runtime.game;
  }

  function refreshGameEnvironment() {
    if (isTest || runtime.quitRequested || runtime.bridge?.quiescing || refreshingGameEnvironment) return;
    const next = gameCache.get();
    runtime.game = next;
    if (next === gameCheckedAtLastRefresh) return;
    refreshingGameEnvironment = true;
    let reconciled = false;
    try {
      runtime.windowMonitor?.setTarget(
        next.path ? path.join(next.path, 'Wandering_Sword', 'Binaries', 'Win64', 'JH-Win64-Shipping.exe') : '',
      );
      reconciled = !!runtime.bridge?.reconcileEnvironment();
      gameCheckedAtLastRefresh = next;
    } finally {
      refreshingGameEnvironment = false;
    }
    if (reconciled) runtime.autoBackup?.check();
  }

  function overview() {
    refreshGameEnvironment();
    const state = runtime.store.get(),
      configured = state.settings.savePath,
      profile = state.profiles.find((p) => p.id === state.activeProfileId);
    const scan = runtime.saves.scan(configured),
      { file: latest, preferredSlot } = selectReferenceFile(profile, scan);
    let recent = null,
      goalReference = null,
      goalError = scan.error || '';
    if (latest)
      try {
        const file = runtime.saves.details(configured, latest.name),
          m = file.metadata;
        if (Date.now() - Date.parse(file.modifiedAt) < 1000 || runtime.bridge?.busy)
          goalError = '存档正在更新，稍后核对';
        else goalReference = file;
        recent = {
          name: file.name,
          modifiedAt: file.modifiedAt,
          mapName: m.mapName,
          playSeconds: m.playSeconds,
          team: m.team,
          mainQuest: m.mainQuest?.name,
          quest: m.quest?.name,
          pendingTasks: m.activeQuestFamilies?.length,
          activeQuests: m.activeQuestFamilies?.slice(0, 4),
          thumbnail: m.thumbnail,
        };
      } catch (e) {
        goalError = e.message || '存档进度暂无法读取';
      }
    const timelineStatus = runtime.bridge?.summary(),
      backupInspection = inspectBackups(true),
      snapshot = healthSnapshot(timelineStatus, backupInspection);
    const allocations = resourceBudget(profile, goalReference, { error: goalError });
    const journey = journeyPlan(profile, goalError ? null : goalReference, {
      ...allocations,
      referenceIdentity:
        goalReference && !goalError
          ? { name: goalReference.name, hash: goalReference.hash, modifiedAt: goalReference.modifiedAt }
          : null,
    });
    return {
      game: runtime.game,
      saves: scan,
      recent,
      goalProfileId: profile.id,
      goalProgress: goalProgress(profile, goalReference, goalError),
      allocations,
      journey,
      flow: flowSnapshot(profile, goalReference, goalError, readGuidance()),
      preferredSave: preferredSlot,
      preferredSaveMissing: !!preferredSlot && !latest,
      backups: backupInspection.backups,
      backupAnomalies: backupInspection.anomalies,
      backupInventoryError: backupInspection.error,
      protectionExportResult: readExportReceipt(app.getPath('userData')),
      journalRecovery: {
        isolated: !!runtime.recoveredIsolation,
        needsSaveConfirmation: !!runtime.recoveredIsolation && !state.settings.savePath,
        retainedDirectory: runtime.recoveredIsolation?.retainedDirectory || '',
      },
      recovery: runtime.saves.pendingRestore(),
      backupCare: snapshot.backupCareRecords,
      detected: detected(),
      userData: app.getPath('userData'),
      backupRoot: runtime.saves.root,
      warning: runtime.store.warning,
      autoError: runtime.autoBackup?.error || '',
      timeline: runtime.bridge && { ...timelineStatus, ...snapshot.timeline },
      shortcutReady: runtime.shortcutReady,
      shortcuts: runtime.shortcuts?.summary(state.settings.shortcuts || DEFAULT_SHORTCUTS),
      health: snapshot,
      activity: runtime.activity?.get(),
      updates: updateState(),
    };
  }
  function currentPlanningReference(profile) {
    const scan = runtime.saves.scan(runtime.store.get().settings.savePath);
    const { mode, file, missingReason } = selectReferenceFile(profile, scan);
    let reference = null,
      error = scan.error || (mode === 'slot' ? missingReason : '');
    if (file)
      try {
        const read = runtime.saves.details(runtime.store.get().settings.savePath, file.name);
        if (runtime.bridge.busy || Date.now() - Date.parse(read.modifiedAt) < 1000) error = '存档正在更新，稍后核对';
        else reference = read;
      } catch (e) {
        error = e.message;
      }
    return { reference: error ? null : reference, error };
  }
  function currentJourney(profile) {
    const { reference, error } = currentPlanningReference(profile);
    const budget = resourceBudget(profile, reference, { error });
    return {
      ...journeyPlan(profile, error ? null : reference, {
        ...budget,
        referenceIdentity:
          reference && !error
            ? { name: reference.name, hash: reference.hash, modifiedAt: reference.modifiedAt }
            : null,
      }),
      error,
    };
  }
  function currentPriorityPlanning(profile, referenceName) {
    const scoped = priorityReferenceProfile(profile, referenceName);
    if (scoped.referenceMode === 'none') return { profile: scoped, reference: null };
    const { reference, error } = currentPlanningReference(scoped);
    if (error) throw Error(error);
    if (referenceName && referenceName !== '@latest' && !reference)
      throw Error('所选核对存档已不可读，请重新核对物资顺序');
    return { profile: scoped, reference };
  }

  return {
    readGuidance, readCompanion, overview, currentPlanningReference, currentJourney, currentPriorityPlanning,
    detected, connectDetectedSaves, assertSaveSelectionReady, initializeGameEnvironment, refreshGameEnvironment, inspectBackups,
    autoBackupBlocked, health: healthSnapshot, updateState,
  };
}

module.exports = { createOverviewService };
