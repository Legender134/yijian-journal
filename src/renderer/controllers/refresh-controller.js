import { icon } from './renderer-state.js';

export function createRendererCall(runtime, deps = {}) {
  const { api } = deps;

  return async function call(method, ...args) {
    const result = await api[method](...args);
    if (!result.ok) {
      const error = new Error(result.error);
      for (const key of ['code', 'reasonCode', 'backupId', 'directory', 'diagnostic'])
        if (typeof result[key] === 'string') error[key] = result[key];
      if (typeof result.published === 'boolean') error.published = result.published;
      if (method === 'exportProtection' && result.exportResult) error.exportResult = result.exportResult;
      throw error;
    }
    if (method === 'timelineInspect') {
      result.data.observedDraft = result.data.draft || null;
      if (runtime.pendingNodeDrafts.has(args[0])) {
        const pending = runtime.pendingNodeDrafts.get(args[0]),
          base = runtime.pendingNodeDraftBases.get(args[0]),
          owner = runtime.pendingNodeDraftOwners.get(args[0]),
          record = result.data.record;
        if (
          (base && ((record.label || '') !== base.label || (record.note || '') !== base.note)) ||
          (owner && !deps.sameNodeDraft(owner.observedDraft, result.data.observedDraft))
        )
          result.data.draftConflict = { ...pending };
        else result.data.draft = pending;
      }
    }
    return result.data;
  };
}

export function createRefreshController(runtime, deps = {}) {
  const { doc, root, overlay, clearTimeout = globalThis.clearTimeout } = deps;

  function updatePanel() {
    return deps.appUpdateViews.panel(
      runtime.environment.updates,
      runtime.version,
      runtime.state.settings.checkUpdatesOnStart !== false,
    );
  }

  function renderUpdateStatus(updates = runtime.environment.updates) {
    runtime.environment.updates = updates;
    for (const badge of doc.querySelectorAll('[data-update-badge]'))
      badge.innerHTML = deps.appUpdateViews.badge(updates);
    for (const panel of doc.querySelectorAll('[data-update-panel]')) {
      const opened = panel.querySelector('[data-update-notes]')?.open;
      const focused = panel.contains(doc.activeElement) ? doc.activeElement.dataset.action : null;
      const holder = doc.createElement('div');
      holder.innerHTML = updatePanel();
      const next = holder.firstElementChild;
      if (opened && next.querySelector('[data-update-notes]'))
        next.querySelector('[data-update-notes]').open = true;
      panel.replaceWith(next);
      if (focused)
        [...next.querySelectorAll('[data-action]')]
          .find((button) => button.dataset.action === focused)
          ?.focus({ preventScroll: true });
    }
  }

  function updateHealth(h) {
    runtime.environment.health = h;
    const ready =
      !runtime.timelineLoadInFlight &&
      h.timeline?.ready &&
      !h.timeline.busy &&
      !h.timeline.pending &&
      !h.timeline.quiescing;
    for (const el of doc.querySelectorAll('[data-save-ready], #timeline-load-button')) el.disabled = !ready;
    const loadReason = doc.querySelector('#timeline-load-readiness');
    if (loadReason) {
      loadReason.className = runtime.timelineLoadInFlight || ready ? 'small muted' : 'notice';
      loadReason.textContent = runtime.timelineLoadInFlight
        ? '正在确认或执行读档。确认后会等待当前保存结束，再保护进度并读档；关闭预览不会取消已确认的读档。'
        : ready
          ? '可保护当前进度后读档。'
          : '暂不可读档：' + (h.timeline?.reason || '请等待游戏连接并回到可保存状态');
    }
    const loadButton = doc.querySelector('#timeline-load-button');
    if (loadButton)
      loadButton.innerHTML =
        icon('refresh') + (runtime.timelineLoadInFlight ? '确认或读档处理中…' : '保护当前进度并读档');
    const dismiss = loadButton && doc.querySelector('.drawer-actions [data-action="close-overlay"]');
    if (dismiss) dismiss.textContent = runtime.timelineLoadInFlight ? '关闭预览（不取消读档）' : '先不读档';
    if (h.timeline) Object.assign(runtime.environment.timeline, h.timeline);
    for (const el of doc.querySelectorAll('[data-save-health]')) el.innerHTML = deps.healthAlert(h);
  }

  function resetPlanningViews() {
    runtime.detailRequest++;
    for (const view of [runtime.currentDrawer, ...runtime.drawerHistory]) {
      if (view?.liveContext || view?.liveNpcContext || view?.flowReference?.origin === 'live')
        Object.assign(view, {
          liveContext: false,
          liveNpcContext: false,
          npcLiveKey: '',
          flowReference: null,
          referenceName: undefined,
          referenceHash: '',
          reference: null,
          follow: deps.defaultFollow(),
        });
    }
    if (runtime.currentDrawer?.type === 'entity-choice') {
      Object.assign(runtime.currentDrawer, {
        reference: null,
        referenceName: undefined,
        referenceHash: '',
        flowReference: null,
        follow: deps.defaultFollow(),
      });
    }
    runtime.recipeDiscoveryRequest++;
    clearTimeout(runtime.recipeDiscoveryTimer);
    runtime.recipeDiscoveryNeedsRefresh = true;
    runtime.recipeDiscoveryView = {
      options: {
        query: '',
        craft: '',
        learned: 'learned',
        view: 'supported',
        page: 1,
        pageSize: 8,
        quantities: {},
      },
      result: null,
      busy: false,
      error: '',
      targetPlanId: '',
    };
    runtime.worldRequest++;
    runtime.materialRequest++;
    runtime.worldView = {
      kind: 'quests',
      query: '',
      status: 'all',
      roots: true,
      page: 0,
      referenceName: undefined,
      reference: null,
    };
    runtime.materialView = { query: '', referenceName: undefined, result: null, onlyMissing: false };
    runtime.referenceFollow = undefined;
  }

  function planningIntentSignature() {
    const p = deps.profile();
    return JSON.stringify([
      p.craftList || [],
      p.reservations || {},
      p.allocations || [],
      p.craftPlans || [],
      p.activeCraftPlanId,
      p.reserveCraftDraft,
      p.craftChoices || {},
      p.journey,
      p.goals,
      p.resourcePriority || [],
    ]);
  }

  function recipeDiscoverySourceSignature(snapshot) {
    return JSON.stringify([
      snapshot.goalProfileId,
      snapshot.allocations?.referenceIdentity || null,
      snapshot.allocations?.inventoryAvailable,
    ]);
  }

  function invalidateRecipeDiscovery() {
    ++runtime.recipeDiscoveryRequest;
    clearTimeout(runtime.recipeDiscoveryTimer);
    runtime.recipeDiscoveryNeedsRefresh = true;
    const view = runtime.recipeDiscoveryView;
    view.reading = false;
    view.busy = !!view.adding;
    if (view.result) view.result = { ...view.result, scopeToken: null };
    view.error = '来源或计划已变化，正在重新核对；旧结果暂不能加入。';
  }

  async function refreshRecipeDiscovery(changes = {}) {
    clearTimeout(runtime.recipeDiscoveryTimer);
    const view = runtime.recipeDiscoveryView,
      profileId = deps.profile().id,
      request = ++runtime.recipeDiscoveryRequest;
    view.options = { ...view.options, ...changes };
    runtime.recipeDiscoveryNeedsRefresh = false;
    view.reading = true;
    view.busy = true;
    view.error = '';
    if (runtime.route === 'recipe-discovery') deps.render(true);
    try {
      const result = await deps.call('recipeDiscovery', view.options);
      if (
        request !== runtime.recipeDiscoveryRequest ||
        view !== runtime.recipeDiscoveryView ||
        deps.profile().id !== profileId ||
        result.profileId !== profileId
      )
        return;
      view.result = result;
      view.options.page = result.pagination.page;
    } catch (e) {
      if (request === runtime.recipeDiscoveryRequest && view === runtime.recipeDiscoveryView)
        view.error = e.message;
    } finally {
      if (request === runtime.recipeDiscoveryRequest && view === runtime.recipeDiscoveryView) {
        view.reading = false;
        view.busy = !!view.adding;
        if (runtime.route === 'recipe-discovery') deps.render(true);
      }
    }
  }

  function invalidateMaterials() {
    runtime.materialRequest++;
    runtime.materialView.result = null;
    runtime.materialView.loading = false;
    runtime.materialView.error = '';
  }

  async function calculateMaterials() {
    if ([...doc.querySelectorAll('.craft-count')].some((n) => !n.checkValidity()))
      throw Error('请先填写 1 至 999 的整数制作次数');
    const view = runtime.materialView,
      token = ++runtime.materialRequest,
      profileId = deps.profile().id;
    const list = (deps.profile().craftList || []).map((line) => ({ ...line }));
    const choices = JSON.stringify(deps.profile().craftChoices || {});
    const intent = planningIntentSignature();
    view.follow = deps.defaultFollow();
    view.referenceName = deps.defaultReference();
    const name = view.referenceName;
    const follow = view.follow;
    view.result = null;
    view.error = '';
    view.loading = true;
    deps.render(true);
    try {
      const result = await deps.call('materialPlan', list, name);
      if (
        token !== runtime.materialRequest ||
        runtime.materialView !== view ||
        deps.profile().id !== profileId ||
        JSON.stringify(list) !== JSON.stringify(deps.profile().craftList || []) ||
        choices !== JSON.stringify(deps.profile().craftChoices || {}) ||
        intent !== planningIntentSignature() ||
        view.referenceName !== name ||
        view.follow !== follow
      )
        return;
      view.result = result;
      view.resultList = list;
      view.resultChoices = choices;
      view.resultIntent = intent;
      view.profileId = profileId;
    } catch (e) {
      if (token === runtime.materialRequest && runtime.materialView === view) view.error = e.message;
    } finally {
      if (token === runtime.materialRequest && runtime.materialView === view) {
        view.loading = false;
        deps.render(true);
      }
    }
  }

  async function loadProtectionList() {
    const token = ++runtime.protectionRequest;
    runtime.protectionView.history = null;
    runtime.protectionView.loaded = false;
    runtime.protectionView.error = '';
    deps.render(true);
    try {
      const list = await deps.call('protectionList');
      if (token !== runtime.protectionRequest) return;
      runtime.protectionView.archives = list;
      runtime.protectionView.loaded = true;
    } catch (e) {
      if (token === runtime.protectionRequest) runtime.protectionView.error = e.message;
    } finally {
      if (token === runtime.protectionRequest) deps.render(true);
    }
  }

  async function refreshCompanion() {
    if (!runtime.compact) return;
    const request = ++runtime.companionRequest;
    const data = await deps.call('companionSnapshot');
    if (request !== runtime.companionRequest || data.profileId !== deps.profile().id) return;
    const changed = JSON.stringify(runtime.companionData) !== JSON.stringify(data);
    runtime.companionData = data;
    if (changed) deps.render(true);
    await refreshLiveNpcDetail();
  }

  async function refreshLiveNpcDetail() {
    if (
      runtime.currentDrawer?.type === 'database' &&
      (runtime.currentDrawer.liveContext || runtime.currentDrawer.liveNpcContext) &&
      runtime.currentDrawer.npcLiveKey !== (deps.currentFlow()?.npcStateKey || '')
    )
      await deps.showDatabaseDetail(
        runtime.currentDrawer.id,
        runtime.currentDrawer.quantity || 1,
        runtime.currentDrawer.giftPage,
        {
          origin: 'live',
        },
      );
    if (
      runtime.currentDrawer?.type === 'entity-choice' &&
      runtime.currentDrawer.liveContext &&
      runtime.currentDrawer.npcLiveKey !== (deps.currentFlow()?.npcStateKey || '')
    )
      await deps.showEntityChoice(
        runtime.currentDrawer.id,
        runtime.currentDrawer.flowReference,
        null,
        runtime.currentDrawer,
      );
    if (
      (runtime.route === 'world' || runtime.currentDrawer?.type?.startsWith('world-')) &&
      runtime.worldView.liveContext &&
      runtime.worldView.reference?.key !== deps.currentFlow()?.liveReference?.key
    )
      await deps.loadWorldReference();
  }

  function environmentSemanticSignature(env) {
    if (!Array.isArray(env?.timeline?.nodes)) return JSON.stringify(env);
    const nodes = env.timeline.nodes.map((node) => {
      if (!node?.record || typeof node.record !== 'object' || Array.isArray(node.record)) return node;
      const { ageSeconds, gapSeconds, ...record } = node.record;
      return { ...node, record };
    });
    return JSON.stringify({ ...env, timeline: { ...env.timeline, nodes } });
  }

  async function refresh(background = false) {
    const token = ++runtime.refreshRequest;
    const next = await deps.call('refresh');
    if (token !== runtime.refreshRequest) return;
    const discoverySourceChanged =
      recipeDiscoverySourceSignature(runtime.environment) !== recipeDiscoverySourceSignature(next);
    const changed = environmentSemanticSignature(runtime.environment) !== environmentSemanticSignature(next);
    runtime.environment = next;
    // A superseding poll must finish the reading update accepted by an older poll.
    runtime.refreshReadingsPending ||= !background || changed;
    if (discoverySourceChanged) invalidateRecipeDiscovery();
    // Keep the hovered entry and keyboard focus connected during an unchanged poll.
    // Explicit refreshes still render route changes and locally updated views.
    if (!background || changed) deps.render(true);
    if (runtime.route === 'recipe-discovery' && runtime.recipeDiscoveryNeedsRefresh)
      await refreshRecipeDiscovery();
    if (token !== runtime.refreshRequest) return;
    if (runtime.currentDrawer?.type === 'entity-choice' && runtime.currentDrawer.referenceName === undefined)
      await deps.showEntityChoice(
        runtime.currentDrawer.id,
        runtime.currentDrawer.liveContext ? runtime.currentDrawer.flowReference : null,
        null,
        runtime.currentDrawer.liveContext ? runtime.currentDrawer : null,
      );
    if (token !== runtime.refreshRequest) return;
    if (runtime.journeyDraft?.kind === 'gift' && doc.querySelector('#journey-item-options'))
      deps.loadGiftStock(runtime.journeyDraft);
    if (
      (runtime.route === 'world' ||
        runtime.currentDrawer?.type === 'world-quest' ||
        runtime.currentDrawer?.type === 'world-place') &&
      runtime.worldView.referenceName === undefined &&
      !runtime.worldView.liveContext
    )
      await deps.loadWorldReference();
    const signature = (name) => next.saves.files.find((f) => f.name === name)?.hash;
    if (runtime.worldView.referenceName !== undefined) {
      const name = runtime.worldView.follow ? deps.latestReference() : runtime.worldView.referenceName;
      if (name !== runtime.worldView.referenceName || signature(name) !== runtime.worldView.reference?.hash)
        await deps.loadWorldReference();
    }
    if (
      runtime.materialView.referenceName !== undefined &&
      (runtime.materialView.result || runtime.route === 'materials') &&
      !runtime.materialView.loading
    ) {
      const name = runtime.materialView.follow ? deps.latestReference() : runtime.materialView.referenceName;
      if (
        !runtime.materialView.result ||
        name !== runtime.materialView.referenceName ||
        signature(name) !== runtime.materialView.result.reference?.hash
      )
        await calculateMaterials();
    }
    if (runtime.referenceSaveName !== undefined || runtime.referenceFollow) {
      const name = runtime.referenceFollow ? deps.latestReference() : runtime.referenceSaveName;
      if (name !== runtime.referenceSaveName || signature(name) !== runtime.referenceSave?.hash) {
        runtime.referenceSaveName = name;
        const profileId = deps.profile().id;
        const readingRequest = runtime.handbookRequest,
          readingDetail = runtime.detailRequest,
          follow = runtime.referenceFollow;
        let ref;
        try {
          ref = name ? await deps.call('saveDetails', name) : null;
        } catch {
          ref = null;
        }
        if (
          token !== runtime.refreshRequest ||
          profileId !== deps.profile().id ||
          readingRequest !== runtime.handbookRequest ||
          readingDetail !== runtime.detailRequest ||
          runtime.referenceSaveName !== name ||
          runtime.referenceFollow !== follow
        )
          return;
        runtime.referenceSave = ref;
        if (runtime.currentDrawer?.type === 'entity-choice' && !runtime.currentDrawer.flowReference)
          await deps.showEntityChoice(runtime.currentDrawer.id, null, null, {
            reference: ref,
            referenceName: name,
            follow,
          });
        if (runtime.currentDrawer?.type === 'database') {
          const e = deps.gameViews.byId(runtime.gameIndex, runtime.currentDrawer.id);
          if (e?.kind === '配方') await deps.showDatabaseDetail(e.id, runtime.currentDrawer.quantity || 1);
          if (['人物', '物品', '武学'].includes(e?.kind)) await deps.showDatabaseDetail(e.id);
          const freshness = overlay.querySelector('.reference-freshness');
          if (freshness)
            freshness.textContent = name ? '已同步新的已保存进度 · ' + name : '参照存档不可读，请重新选择。';
        }
      }
    }
    if (
      runtime.currentDrawer?.type === 'database' &&
      ['物品', '人物', '配方', '武学'].includes(
        deps.gameViews.byId(runtime.gameIndex, runtime.currentDrawer.id)?.kind,
      ) &&
      (runtime.referenceSaveName === undefined ||
        runtime.currentDrawer.planningSignature !== planningIntentSignature())
    )
      await deps.showDatabaseDetail(
        runtime.currentDrawer.id,
        runtime.currentDrawer.quantity || 1,
        runtime.currentDrawer.giftPage,
      );
    if (token === runtime.refreshRequest && runtime.refreshReadingsPending) {
      if (runtime.currentDrawer?.type === 'search' && !runtime.composing)
        deps.showSearchResults(runtime.currentDrawer.query);
      deps.entityPreviews.refreshOutside(root);
      runtime.refreshReadingsPending = false;
    }
    if (token === runtime.refreshRequest) await refreshLiveNpcDetail();
  }

  function mutation(command, beforeSend) {
    const profileId = deps.profile().id;
    const task = runtime.mutationQueue.then(async () => {
      if (beforeSend && !beforeSend()) return null;
      const previousIntents = planningIntentSignature();
      const previousBasket = JSON.stringify(deps.profile().craftList || []);
      const next = await deps.call('mutate', { ...command, profileId: command.profileId || profileId });
      runtime.state = next;
      const intentsChanged = previousIntents !== planningIntentSignature();
      if (intentsChanged) invalidateRecipeDiscovery();
      if (
        intentsChanged ||
        previousBasket !== JSON.stringify(deps.profile().craftList || []) ||
        command.type === 'reserve-set' ||
        command.type.startsWith('task-reserve') ||
        command.type.startsWith('craft-plan-') ||
        (command.type === 'journey-trash-restore' && command.expectedTrash?.kind === 'craft-plan') ||
        command.type === 'resource-priority-set' ||
        command.type === 'craft-draft-reserve'
      )
        invalidateMaterials();
      if (['profile-add', 'profile-switch', 'save-slot'].includes(command.type)) {
        runtime.journalView = { query: '', from: '', to: '', kind: '', tag: '', page: 1 };
        resetPlanningViews();
        runtime.referenceSaveName = undefined;
        runtime.referenceSave = null;
        await refresh();
      } else if (intentsChanged && runtime.route === 'recipe-discovery') await refresh();
      deps.render(true);
      return next;
    });
    runtime.mutationQueue = task.catch(() => {});
    return task;
  }

  function handleStateChanged(next) {
    const currentId = runtime.state.activeProfileId;
    const currentSlot = deps.profile().saveSlot || '';
    const currentPath = runtime.state.settings.savePath;
    const currentBasket = planningIntentSignature();
    const currentMode = deps.profile().referenceMode;
    runtime.state = next;
    const intentsChanged = currentBasket !== planningIntentSignature();
    const referenceChanged =
      currentId !== runtime.state.activeProfileId ||
      currentSlot !== (deps.profile().saveSlot || '') ||
      currentMode !== deps.profile().referenceMode ||
      currentPath !== runtime.state.settings.savePath;
    if (runtime.compact) {
      if (referenceChanged) runtime.companionData = null;
      ++runtime.companionRequest;
      refreshCompanion().catch(() => {});
    }
    if (intentsChanged) {
      invalidateMaterials();
      invalidateRecipeDiscovery();
    }
    if (referenceChanged) {
      deps.entityPreviews.close();
      deps.invalidateBackupPreview('存档来源或回顾选择已改变，旧预览已失效。请重新校验后再恢复。');
      resetPlanningViews();
      if (currentId !== runtime.state.activeProfileId) {
        deps.closeOverlay();
        runtime.journeyDraft = null;
        runtime.journeyView = { query: '', place: '', completed: false };
        runtime.journeyTrashView = { open: false, query: '', page: 1 };
        runtime.journeyTrashConfirmation = null;
      }
      runtime.referenceSaveName = undefined;
      runtime.referenceSave = null;
      runtime.environment.recent = null;
      refresh().catch((e) => deps.toast(e.message, true));
    } else if (intentsChanged) refresh().catch((e) => deps.toast(e.message, true));
    deps.render(true);
    if (runtime.currentDrawer?.type === 'search' && !runtime.composing)
      deps.showSearchResults(runtime.currentDrawer.query);
  }

  function handleEnvironmentEvent(event) {
    if (event.type === 'app-update') {
      renderUpdateStatus(event.updates);
      return;
    }
    if (event.type === 'protection') {
      runtime.protectionView.busy = event.busy;
      runtime.protectionView.label = event.label;
      deps.render(true);
    }
    if (event.type === 'health') updateHealth(event.health);
    if (event.type === 'error') deps.toast(event.text, true);
    if (doc.hidden && event.type !== 'error') return;
    if (['backup', 'error', 'auto-status', 'timeline', 'operation'].includes(event.type))
      refresh().catch((e) => deps.toast(e.message, true));
  }

  return {
    updatePanel,
    renderUpdateStatus,
    updateHealth,
    resetPlanningViews,
    planningIntentSignature,
    recipeDiscoverySourceSignature,
    invalidateRecipeDiscovery,
    refreshRecipeDiscovery,
    invalidateMaterials,
    calculateMaterials,
    loadProtectionList,
    refreshCompanion,
    refreshLiveNpcDetail,
    environmentSemanticSignature,
    refresh,
    mutation,
    handleStateChanged,
    handleEnvironmentEvent,
  };
}
