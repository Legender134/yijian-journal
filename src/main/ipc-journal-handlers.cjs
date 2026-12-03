'use strict';

const { validateCraftList } = require('../core/material-plan.cjs');
const { selectReferenceFile } = require('../core/reference-resolver.cjs');
const {
  resourceBudget,
  subtractBudget,
  recipeBudget,
  materialReport,
} = require('../core/resource-budget.cjs');
const { exportJournal } = require('../core/journal-export.cjs');
const { applyIntentDraftCommand } = require('../core/intent-drafts.cjs');
const { priorityFingerprint, resourcePriorityPreview } = require('../core/resource-priority.cjs');
const { recipeDiscovery, assertDiscoveryScope } = require('../core/recipe-discovery.cjs');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const catalog = require('../data/catalog.cjs');
const flowGuide = require('../data/flow-guide.cjs');
const materialGuide = require('../data/material-guide.cjs');
const { MAX_JOURNAL_BYTES, validateState } = require('../core/store.cjs');
const { encyclopedia, recipePlan, enrich } = require('../core/game-data.cjs');

function registerJournalHandlers(runtime, {
  handle, app, dialog, shell, owner, broadcast, gameCache, detected, overview, health,
  currentJourney, currentPriorityPlanning, currentPlanningReference, connectDetectedSaves, env = process.env,
}) {
  const { store, saves, bridge } = runtime;

  handle('bootstrap', () => ({
    catalog,
    gameIndex: encyclopedia(),
    state: store.get(),
    environment: overview(),
    version: app.getVersion(),
  }));
  handle('mutate', (_event, command) => {
    const trustedContext = {};
    let intentDraftCommit;
    if (['goal-remove', 'craft-plan-remove'].includes(command?.type)) {
      const current = store.get();
      if (command.profileId && command.profileId !== current.activeProfileId)
        throw Error('周目已变化，请重新核对要移除的个人安排');
      command = { ...command, profileId: current.activeProfileId };
    }
    if (command?.type?.startsWith('intent-draft-')) {
      const current = store.get();
      const ownerId =
        command.type === 'intent-draft-put' && command.profileId
          ? command.profileId
          : current.activeProfileId;
      const owner = current.profiles.find((profile) => profile.id === ownerId);
      if (!owner || (command.profileId && command.profileId !== owner.id))
        throw Error('周目已变化，请重新打开安排草稿');
      command = { ...command, profileId: owner.id };
      if (command.type === 'intent-draft-commit') {
        const { profileId, ...draftCommand } = command;
        const result = applyIntentDraftCommand(owner, draftCommand);
        intentDraftCommit = command;
        command = { ...result.intent, profileId: owner.id };
      }
    }
    if (command?.discovery !== undefined) {
      const data = store.get(),
        profile = data.profiles.find((p) => p.id === data.activeProfileId);
      if (command.profileId !== profile.id || !['craft-set', 'craft-plan-save'].includes(command.type))
        throw Error('周目或加入目标已变化，请重新核对反查结果');
      const { reference, error } = currentPlanningReference(profile);
      const budget = resourceBudget(profile, reference, { error });
      const candidate = assertDiscoveryScope(profile, reference, budget, command.discovery);
      const quantity = command.discovery.quantity;
      if (command.type === 'craft-set') {
        const expected =
          (profile.craftList?.find((line) => line.id === candidate.recipeId)?.quantity || 0) + quantity;
        if (command.id !== candidate.recipeId || command.quantity !== expected)
          throw Error('加入数量与当前清单已变化，请重新核对');
      } else {
        const plan = profile.craftPlans?.find((p) => p.id === command.id);
        if (!plan) throw Error('所选制作计划已不存在，请重新选择');
        const editing = plan.id === profile.activeCraftPlanId;
        const list = structuredClone(editing ? profile.craftList || [] : plan.list);
        const old = list.find((line) => line.id === candidate.recipeId);
        if (old) old.quantity += quantity;
        else list.push({ id: candidate.recipeId, quantity });
        const choices = editing ? profile.craftChoices || {} : plan.choices || {};
        if (
          JSON.stringify(command.list) !== JSON.stringify(list) ||
          command.name !== plan.name ||
          JSON.stringify(command.choices || {}) !== JSON.stringify(choices) ||
          command.reserved !== (plan.reserved !== false) ||
          command.addGoal !== undefined
        )
          throw Error('所选计划的内容已变化，请重新核对后加入');
        validateCraftList(list);
        trustedContext.discoveryPlanId = plan.id;
        if (editing) trustedContext.discoveryEditingPlanId = plan.id;
      }
      command = { ...command };
      delete command.discovery;
    }
    if (command?.type === 'note-restore' && command.profileId !== store.get().activeProfileId)
      throw Error('周目已变化，请重新预览随手记旧内容');
    if (command?.type === 'resource-priority-set') {
      const current = store.get(),
        profile = current.profiles.find((p) => p.id === current.activeProfileId);
      if (command.profileId !== profile.id) throw Error('周目已变化，请重新核对物资顺序');
      const context = currentPriorityPlanning(profile, command.referenceName);
      const preview = resourcePriorityPreview(context.profile, context.reference, command.order);
      if (command.fingerprint !== preview.fingerprint) throw Error('存档或计划已变化，请重新核对物资顺序');
      trustedContext.resourcePriorityFingerprint = priorityFingerprint(context.profile, context.reference);
    }
    if (
      command?.type?.startsWith('journal-entr') ||
      command?.type?.startsWith('journal-draft') ||
      command?.type?.startsWith('journal-trash-') ||
      command?.type?.startsWith('journal-revision-')
    ) {
      const current = store.get(),
        profile = current.profiles.find(
          (p) =>
            p.id ===
            (command.type === 'journal-draft-put' && command.profileId
              ? command.profileId
              : current.activeProfileId),
        );
      if (!profile) throw Error('草稿所属周目已不存在，当前编辑仍保留');
      if (command.type.startsWith('journal-revision-') && command.profileId !== profile.id)
        throw Error('周目已变化，请重新核对记录版本');
      if (command.profileId && command.profileId !== profile.id) throw Error('周目已变化，请重新打开记录');
      command = { ...command, profileId: profile.id };
      const committingDraft =
        command.type === 'journal-draft-commit'
          ? profile.journalDrafts?.find((draft) => draft.id === command.id)
          : null;
      if (
        (command.snapshotMode === 'selected' && !command.type.startsWith('journal-draft')) ||
        committingDraft?.snapshotMode === 'selected'
      ) {
        if (bridge?.busy || bridge?.loadQueued) throw Error('游戏存档操作正在进行，请稍后再附加参照');
        const scan = saves.scan(current.settings.savePath),
          { file } = selectReferenceFile(profile, scan);
        if (!file || Date.now() - Date.parse(file.modifiedAt) < 1200)
          throw Error('当前存档参照不可读或正在更新，请保存后重新核对');
        const details = saves.details(current.settings.savePath, file.name);
        if (!details.metadata || Date.now() - Date.parse(details.modifiedAt) < 1200 || bridge?.busy)
          throw Error('当前存档参照正在更新或不可读，请保存后重新核对');
        trustedContext.selectedReference = { ...details, metadata: enrich(details.metadata) };
      }
    }
    if (command?.type?.startsWith('journey-')) {
      const current = store.get(),
        profile = current.profiles.find((p) => p.id === current.activeProfileId);
      if (
        ['journey-itinerary-remove', 'journey-itinerary-clear'].includes(command.type) ||
        (command.type === 'journey-trash-restore' && command.expectedTrash?.kind === 'itinerary')
      ) {
        if (command.profileId !== profile.id) throw Error('周目已变化，请重新核对本次行程');
      }
      if (
        (command.type.startsWith('journey-trash-') ||
          ['journey-itinerary-remove', 'journey-itinerary-clear'].includes(command.type)) &&
        Object.hasOwn(command, 'actionIds')
      )
        throw Error('行程命令包含未知字段');
      if (command.profileId && command.profileId !== profile.id) throw Error('周目已变化，请重新打开行程');
      command = { ...command, profileId: profile.id };
      delete command.actionIds;
      if (['journey-todo-put', 'journey-gift-put'].includes(command.type) && !command.id)
        command.id = crypto.randomUUID();
      if (command.type === 'journey-action-handle')
        command.actionIds = currentJourney(profile).actions.map((a) => a.id);
      if (
        ['journey-itinerary-add', 'journey-itinerary-place', 'journey-itinerary-continue'].includes(
          command.type,
        )
      ) {
        const plan = currentJourney(profile);
        trustedContext.journeyActions = plan.actions;
        trustedContext.journeyItinerarySteps = plan.itinerary?.steps || [];
      }
    }
    if (command?.type === 'save-slot' && command.value)
      saves.details(store.get().settings.savePath, command.value);
    if (command?.type === 'profile-add' && command.saveSlot)
      saves.details(store.get().settings.savePath, command.saveSlot);
    const previousAutoBackup = store.get().settings.autoBackup;
    const state = store.mutate(intentDraftCommit || command, trustedContext);
    if (command?.type === 'settings') gameCache.invalidate();
    if (command?.type === 'settings' && Object.hasOwn(command.value || {}, 'companionPosition'))
      runtime.companion?.resetLayout();
    if (state.settings.autoBackup !== previousAutoBackup) {
      runtime.autoBackup?.reset();
      if (state.settings.autoBackup) runtime.autoBackup?.check();
    }
    broadcast('state', state);
    runtime.companion?.update();
    return state;
  });
  handle('refresh', () => {
    connectDetectedSaves();
    return overview();
  });
  handle('journey-plan', () => {
    const data = store.get();
    return currentJourney(data.profiles.find((p) => p.id === data.activeProfileId));
  });
  handle('resource-priority-preview', (_event, profileId, order, referenceName) => {
    const data = store.get(),
      profile = data.profiles.find((p) => p.id === data.activeProfileId);
    if (profileId !== profile.id) throw Error('周目已变化，请重新打开物资顺序');
    const context = currentPriorityPlanning(profile, referenceName);
    return resourcePriorityPreview(context.profile, context.reference, order);
  });
  handle('recipe-discovery', (_event, options) => {
    const data = store.get(),
      profile = data.profiles.find((p) => p.id === data.activeProfileId);
    const { reference, error } = currentPlanningReference(profile);
    const budget = resourceBudget(profile, reference, { error });
    return recipeDiscovery(profile, reference, budget, options);
  });
  handle('health', () => health());
  handle('help', () =>
    fs.readFileSync(path.join(__dirname, '..', '..', '使用说明.txt'), 'utf8').replace(/^\uFEFF/, ''),
  );
  handle('save-details', (_event, name, recipeId) => {
    const state = store.get(),
      p = state.profiles.find((p) => p.id === state.activeProfileId);
    const file = saves.details(state.settings.savePath, name);
    const bound = { ...p, referenceMode: 'slot', saveSlot: file.name };
    return {
      ...file,
      planning: recipeId ? recipeBudget(bound, file, recipeId) : resourceBudget(bound, file),
    };
  });
  handle('compare-saves', (_event, leftName, rightName) =>
    saves.compare(store.get().settings.savePath, leftName, rightName),
  );
  handle('recipe-plan', (_event, id, quantity, saveName) => {
    const ref = saveName ? saves.details(store.get().settings.savePath, saveName) : null;
    const current = store.get().profiles.find((p) => p.id === store.get().activeProfileId);
    // A picker is an explicit read-only reference for this report. It does
    // not change the profile's default reference or game permissions.
    const p = { ...current, referenceMode: ref ? 'slot' : 'none', saveSlot: ref?.name || '' };
    const budget = recipeBudget(p, ref, id);
    const result = recipePlan(id, quantity, subtractBudget(ref?.metadata.inventory, budget.totals));
    if (ref)
      result.reference = {
        name: ref.name,
        modifiedAt: ref.modifiedAt,
        mapName: ref.metadata.mapName,
        money: ref.metadata.money,
        inventoryAvailable: Array.isArray(ref.metadata.inventory),
        hash: ref.hash,
      };
    return result;
  });
  handle('material-plan', (_event, list, saveName) => {
    validateCraftList(list);
    const ref = saveName ? saves.details(store.get().settings.savePath, saveName) : null;
    const current = store.get().profiles.find((p) => p.id === store.get().activeProfileId);
    const p = { ...current, referenceMode: ref ? 'slot' : 'none', saveSlot: ref?.name || '' };
    return materialReport(p, ref, list);
  });
  handle('export', async (event) => {
    const result = await dialog.showSaveDialog(owner(event), {
      title: '导出全部手札与周目',
      defaultPath: `逸剑手札-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: '手札备份', extensions: ['json'] }],
    });
    if (result.canceled) return { cancelled: true };
    const data = store.get();
    const savePath = data.settings.savePath;
    data.settings.savePath = '';
    data.settings.steamPath = '';
    data.settings.autoBackup = false;
    const appPath = app.getAppPath();
    if (!app.isPackaged && !path.relative(appPath, path.dirname(path.resolve(result.filePath))))
      throw Error('请选择开发工程根目录以外的导出位置');
    exportJournal(result.filePath, data, [
      app.getPath('userData'),
      savePath,
      ...detected(),
      !env.YIJIAN_TEST_DATA &&
        env.LOCALAPPDATA &&
        path.join(env.LOCALAPPDATA, 'Wandering_Sword', 'Saved'),
      runtime.game?.path,
      saves.root,
      ...(app.isPackaged
        ? [path.dirname(app.getPath('exe')), appPath]
        : ['src', 'scripts', 'tests', 'docs', '.github', 'node_modules', 'dist', '.git']
            .map((name) => path.join(appPath, name))),
      app.isPackaged && env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'YijianJournal'),
    ]);
    return { path: result.filePath };
  });
  handle('import', async (event) => {
    const beforeRevision = store.revision;
    const result = await dialog.showOpenDialog(owner(event), {
      title: '导入手札备份',
      properties: ['openFile'],
      filters: [{ name: '手札备份', extensions: ['json'] }],
    });
    if (result.canceled) return { cancelled: true };
    const file = result.filePaths[0];
    if (fs.statSync(file).size > MAX_JOURNAL_BYTES) throw new Error('手札文件超过 32 MB，请确认选择正确');
    let incoming;
    try {
      incoming = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      throw Error(
        '这份手札文件无法读取，当前记录未改动。请重新选择由手札导出的 JSON 文件，或使用之前导出的副本。',
      );
    }
    validateState(incoming, store.ids);
    const resetReferences = incoming.profiles.filter((p) => p.referenceMode === 'slot').length;
    const answer = await dialog.showMessageBox(owner(event), {
      type: 'question',
      title: '导入手札',
      message: '用备份中的手札替换当前记录？',
      detail: `备份包含 ${incoming.profiles.length} 个周目。当前手札会另存一份，游戏存档不会改动。${resetReferences ? `\n\n其中 ${resetReferences} 个周目的固定存档参照会改为跟随本机最新保存，避免套用其他账户的槽位；导入后可在手札设置的游戏进度中重新选择固定存档。` : ''}`,
      buttons: ['取消', '保留副本并导入'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response !== 1) return { cancelled: true };
    if (runtime.protectionJobPromise) throw Error('正在处理保护资料，请等待完成再操作存档');
    if (store.revision !== beforeRevision)
      throw Error('确认期间当前手札发生了新修改，已取消替换。请保存或关闭其他编辑后重新核对。');
    const state = store.importData(incoming);
    broadcast('state', state);
    return { state, resetReferences };
  });
  handle('source', async (_event, id) => {
    const source =
      catalog.sources.find((x) => x.id === id) ||
      (typeof id === 'string' && id.startsWith('flow:') && Object.hasOwn(flowGuide.sources, id.slice(5))
        ? flowGuide.sources[id.slice(5)]
        : null) ||
      (typeof id === 'string' &&
      id.startsWith('material:') &&
      Object.hasOwn(materialGuide.sources, id.slice(9))
        ? materialGuide.sources[id.slice(9)]
        : null);
    if (!source || new URL(source.url).protocol !== 'https:') throw new Error('资料来源不存在');
    await shell.openExternal(source.url);
    return true;
  });
}

module.exports = { registerJournalHandlers };
