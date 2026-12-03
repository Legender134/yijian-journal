import { iconButton, esc } from '../controllers/renderer-state.js';
import { writeIntentValues } from '../intent-draft-views.js';
import { entityCatalog } from '../entity-catalog.js';
import { compileSearch } from '../search-query.js';

export function createCodexNavigationActions(runtime, deps = {}) {
  const { doc, root, overlay, structuredClone = globalThis.structuredClone } = deps;

  function setPersonalSearchScope({ action }) {
    if (runtime.currentDrawer?.type === 'search') {
      runtime.currentDrawer.personalAll = action === 'search-personal-all';
      overlay.querySelector('#global-results').scrollTop = 0;
      deps.showSearchResults(runtime.currentDrawer.query);
      (overlay.querySelector('.search-result') || overlay.querySelector('#global-search'))?.focus();
    }
  }

  function editGoal({ id }) {
    deps.goalModal(id);
  }

  async function openMainWindow({ action }) {
    const request = ++runtime.handbookRequest;
    const detailToken = runtime.detailRequest;
    const profileId = deps.profile().id;
    const sourceRoute = runtime.route;
    await deps.captureNodeDraft().catch(() => {});
    await deps.flushNodeDrafts();
    await deps.saveNote();
    await deps.flushJournalDrafts();
    await deps.flushIntentDrafts();
    if (
      request !== runtime.handbookRequest ||
      detailToken !== runtime.detailRequest ||
      profileId !== deps.profile().id ||
      runtime.route !== sourceRoute
    )
      return;
    const context = deps.handbookReadingContext();
    if (runtime.compact && context.route === 'home') context.route = 'checklist';
    if (action === 'main-materials') {
      context.route = 'materials';
      delete context.detail;
      context.reference = {
        name: runtime.materialView.referenceName ?? deps.defaultReference() ?? '',
        follow: runtime.materialView.follow ?? deps.defaultFollow(),
        hash: '',
      };
    }
    runtime.companionTuckedScroll = root.querySelector('.compact-body')?.scrollTop || 0;
    runtime.handbookSuspended = runtime.compact;
    try {
      await deps.call('window', 'main', context);
    } catch (error) {
      runtime.handbookSuspended = false;
      throw error;
    }
  }

  return [
    ['search-personal-all', setPersonalSearchScope],
    ['search-personal-short', setPersonalSearchScope],
    [
      'search-all',
      async ({ id, target }) => {
        const value = target.dataset.query || runtime.query;
        const liveContext = deps.followsLiveWorld();
        deps.closeOverlay();
        if (id === 'records') {
          runtime.route = 'journal';
          runtime.journalView = {
            query: '',
            from: '',
            to: '',
            kind: '',
            tag: '',
            page: 1,
            globalQuery: value,
            ids: runtime.journalView.globalMatchedIds || [],
          };
        } else if (id === 'guides') {
          runtime.route = 'library';
          runtime.kind = '全部';
          runtime.query = value;
        } else if (id === 'database') {
          runtime.route = 'database';
          runtime.databaseKind = '全部';
          runtime.databaseType = '全部';
          runtime.databasePage = 0;
          runtime.query = value;
        } else {
          runtime.route = 'world';
          runtime.worldView.kind = id === 'places' ? 'places' : 'quests';
          runtime.worldView.query = value;
          runtime.worldView.roots = false;
          runtime.worldView.status = 'all';
          runtime.worldView.page = 0;
          Object.assign(runtime.worldView, {
            referenceName: runtime.referenceSaveName,
            reference: runtime.referenceSave,
            follow: runtime.referenceFollow,
            liveContext,
          });
          await deps.loadWorldReference();
        }
        deps.render();
      },
    ],
    [
      'library-search-all',
      () => {
        deps.searchModal();
        doc.querySelector('#global-search').value = runtime.query;
        deps.showSearchResults(runtime.query);
      },
    ],
    [
      'help',
      async () => {
        deps.showOverlay(
          `<section class="drawer" role="dialog" aria-modal="true" aria-label="手札使用说明"><div class="drawer-head"><span class="small muted">从这里开始</span>${iconButton('close-overlay', 'close', '关闭使用说明')}</div><div class="drawer-body"><h1>手札使用说明</h1><p class="preserve-text help-copy">${esc(await deps.call('help'))}</p></div></section>`,
          true,
        );
      },
    ],
    [
      'drawer-back',
      async () => {
        const previous = runtime.currentDrawer;
        const view = runtime.drawerHistory.pop();
        if (!view) return;
        runtime.currentDrawer = null;
        if (view.type === 'entity-modal') {
          if (view.profileId !== deps.profile().id) {
            deps.closeOverlay();
            return;
          }
          deps.entityPreviews.close();
          overlay.replaceChildren(view.content);
          runtime.activeIntentEditor = view.editor;
          runtime.craftPlanDraft = view.craftPlanDraft;
          runtime.journeyDraft = view.journeyDraft;
          if (runtime.activeIntentEditor) {
            runtime.activeIntentEditor.scope = overlay;
            writeIntentValues(runtime.activeIntentEditor.kind, view.values, overlay);
          }
          overlay.querySelector('.modal').scrollTop = view.scroll;
          if (overlay.querySelector('.journey-intent-body'))
            overlay.querySelector('.journey-intent-body').scrollTop = view.bodyScroll || 0;
          if (runtime.journeyDraft?.kind === 'gift') deps.loadGiftStock(runtime.journeyDraft);
          [...overlay.querySelectorAll('[data-action]')]
            .find((node) => node.dataset.action === view.opener.action && node.dataset.id === view.opener.id)
            ?.focus({ preventScroll: true });
          deps.entityPreviews.close(true);
        } else if (view.type === 'handbook') {
          const request = runtime.handbookRequest,
            owner = overlay.firstChild;
          const reference = {
            name: runtime.referenceSaveName,
            follow: runtime.referenceFollow,
            saved: runtime.referenceSave,
            databaseId: runtime.databaseId,
          };
          const world = {
            referenceName: runtime.worldView.referenceName,
            follow: runtime.worldView.follow,
            reference: runtime.worldView.reference,
            error: runtime.worldView.error,
            liveContext: runtime.worldView.liveContext,
          };
          const restore = () => {
            if (request !== runtime.handbookRequest || overlay.firstChild !== owner) return;
            runtime.currentDrawer = previous;
            runtime.drawerHistory.push(view);
            runtime.referenceSaveName = reference.name;
            runtime.referenceFollow = reference.follow;
            runtime.referenceSave = reference.saved;
            runtime.databaseId = reference.databaseId;
            Object.assign(runtime.worldView, world);
          };
          try {
            if (!(await deps.openHandbookDetail(view.context))) restore();
          } catch (error) {
            restore();
            throw error;
          }
        } else if (view.type === 'database') {
          runtime.referenceSaveName = view.referenceName;
          runtime.referenceFollow = view.follow;
          await deps.showDatabaseDetail(
            view.id,
            view.quantity || 1,
            view.giftPage,
            view.liveContext || view.liveNpcContext ? { origin: 'live' } : null,
          );
          const reservation = overlay.querySelector('#reserve-count');
          if (
            runtime.currentDrawer?.type === 'database' &&
            runtime.currentDrawer.id === view.id &&
            reservation &&
            view.reservationDraft !== undefined
          )
            reservation.value = view.reservationDraft;
        } else if (view.type === 'entity-choice')
          await deps.showEntityChoice(view.id, view.flowReference, null, view);
        else if (view.type === 'search') deps.searchModal(view);
        else if (view.type === 'resource-priority') {
          if (view.draft === runtime.resourcePriorityDraft && view.draft.profileId === deps.profile().id) {
            deps.rememberDrawer(view);
            deps.renderResourcePriorityDialog();
          } else deps.closeOverlay();
        } else if (view.type === 'guide') deps.showDetail(view.id, false, view.revealed);
        else if (view.type === 'backup') await deps.inspectBackupPreview(view.data.id);
        else if (view.type === 'timeline') {
          deps.rememberDrawer(view);
          deps.showOverlay(deps.timelineViews.preview(view.data), true);
        } else if (view.type === 'save') {
          runtime.selectedSave = view.data;
          deps.rememberDrawer(view);
          deps.showOverlay(deps.gameViews.saveDetail(view.data, runtime.gameIndex), true);
          const inventory = overlay.querySelector('#save-inventory-search');
          if (inventory) {
            inventory.value = view.inventoryQuery || '';
            overlay.querySelector('#save-inventory-results').innerHTML = deps.gameViews.inventoryList(
              view.data.metadata.inventory,
              inventory.value,
              runtime.gameIndex,
            );
          }
          const quests = overlay.querySelector('#save-quest-results');
          if (quests)
            quests.innerHTML = deps.gameViews.questList(
              view.data.metadata.quests,
              view.questFilter || 'active',
              view.data.metadata.inventory,
              runtime.gameIndex,
            );
        } else if (view.type === 'comparison') deps.showComparison('', view.data);
        else if (view.type === 'world-quest' || view.type === 'world-place') {
          const request = runtime.handbookRequest,
            token = ++runtime.detailRequest;
          runtime.worldView.referenceName = view.referenceName;
          runtime.worldView.follow = view.follow;
          runtime.worldView.reference = view.reference;
          runtime.worldView.error = view.error || '';
          runtime.worldView.liveContext = view.liveContext === true;
          await deps.loadWorldReference();
          if (request !== runtime.handbookRequest || token !== runtime.detailRequest) return;
          if (view.type === 'world-place') runtime.placeMapScopes.set(view.id, view.mapScope || 'region');
          await deps.showWorldDetail(
            view.id,
            view.type === 'world-quest' ? 'quest' : 'place',
            false,
            runtime.worldView,
          );
        }
        if (
          view.presentation &&
          runtime.currentDrawer?.type === view.type &&
          runtime.currentDrawer.id === view.id
        ) {
          const body = overlay.querySelector('.drawer-body, .resource-priority-modal');
          const details = body && [...body.querySelectorAll('details')];
          if (
            details?.length === view.presentation.details.length &&
            details.every(
              (el, i) => el.querySelector('summary')?.textContent === view.presentation.details[i].summary,
            )
          ) {
            details.forEach((el, i) => {
              el.open = view.presentation.details[i].open;
            });
            const focus = view.presentation.focus;
            if (focus) {
              const trigger = [...body.querySelectorAll('[data-entity-id]')].filter(
                (el) => el.dataset.action === focus.action && el.dataset.entityId === focus.id,
              )[focus.occurrence];
              trigger?.focus({ preventScroll: true });
              deps.entityPreviews.close(true);
            }
            body.scrollTop = view.presentation.scroll;
          }
        }
      },
    ],
    [
      'navigate',
      async ({ id, target, navigationFocused }) => {
        runtime.detailRequest++;
        if (overlay.firstElementChild) deps.closeOverlay();
        else ++runtime.backupPreviewRequest;
        runtime.referenceSaveName = undefined;
        runtime.referenceFollow = deps.defaultFollow();
        runtime.referenceSave = null;
        runtime.worldView.referenceName = undefined;
        runtime.worldView.follow = deps.defaultFollow();
        runtime.worldView.liveContext = deps.defaultFollow();
        runtime.worldView.reference = null;
        if (id !== 'archives') ++runtime.protectionRequest;
        await deps.saveNote();
        const returnToNavigation =
          navigationFocused &&
          (doc.activeElement === target || doc.activeElement === doc.body) &&
          !root.inert;
        runtime.route = id;
        if (runtime.compact && id === 'world') {
          runtime.worldView.kind = 'places';
          runtime.worldView.query = '';
          runtime.worldView.page = 0;
        }
        runtime.query = '';
        runtime.filter = 'current';
        // Explicit page changes start at the new page's heading. Background
        // refreshes and tuck/restore keep their existing reading position.
        if (runtime.compact) {
          const body = root.querySelector('.compact-body');
          if (body) body.scrollTop = 0;
        }
        deps.render(false, returnToNavigation ? id : null);
        if (id === 'world' && runtime.worldView.referenceName === undefined) await deps.loadWorldReference();
        if (id === 'materials') {
          runtime.materialView.referenceName ??= deps.defaultReference();
          deps.render();
          if (!runtime.materialView.result) await deps.calculateMaterials();
        }
        if (id === 'journey') await deps.refresh();
      },
    ],
    [
      'world-quest',
      async ({ id, target }) => {
        if (
          target.closest('[data-flow], .duel-page') ||
          runtime.currentDrawer?.liveNpcContext ||
          runtime.currentDrawer?.liveContext
        )
          await deps.showFlowWorldDetail(id, 'quest', target, runtime.currentDrawer?.flowReference);
        else await deps.showWorldDetail(id, 'quest', false, null, target);
      },
    ],
    [
      'flow-quest',
      async ({ id, target }) => {
        await deps.showFlowWorldDetail(id, 'quest', target, runtime.currentDrawer?.flowReference);
      },
    ],
    [
      'world-person',
      async ({ id }) => {
        const person = deps.gameViews.byId(runtime.gameIndex, id);
        if (!person) throw Error('人物资料不存在');
        runtime.worldView.referenceName = runtime.referenceSaveName;
        runtime.worldView.follow = runtime.referenceFollow;
        runtime.worldView.reference = runtime.referenceSave;
        runtime.worldView.liveContext =
          deps.defaultFollow() && runtime.currentDrawer?.liveNpcContext === true;
        if (runtime.worldView.liveContext) {
          runtime.worldView.follow = true;
          runtime.worldView.referenceName = undefined;
          runtime.worldView.reference = deps.currentFlow()?.liveReference || null;
        }
        deps.closeOverlay();
        runtime.route = 'world';
        runtime.worldView.kind = 'quests';
        runtime.worldView.status = 'all';
        runtime.worldView.query = person.name;
        runtime.worldView.page = 0;
        deps.render();
        if (runtime.worldView.referenceName === undefined) await deps.loadWorldReference();
      },
    ],
    [
      'place-map-scope',
      ({ id, target }) => {
        const scope = target.dataset.scope === 'world' ? 'world' : 'region';
        runtime.placeMapScopes.set(id, scope);
        if (runtime.currentDrawer?.type === 'world-place' && runtime.currentDrawer.id === id)
          runtime.currentDrawer.mapScope = scope;
        const figure = target.closest('.place-map');
        if (figure) {
          const holder = doc.createElement('div');
          holder.innerHTML = deps.placeMapViews.render(runtime.gameIndex, id, {
            compact: runtime.compact,
            scope,
          });
          const next = holder.firstElementChild;
          if (next) {
            figure.replaceWith(next);
            next.querySelector('[data-action="place-map-scope"]')?.focus({ preventScroll: true });
          }
        }
      },
    ],
    [
      'world-place',
      async ({ id, target }) => {
        if (deps.entityReferences.choices(id).length > 1) {
          await deps.showEntityChoice(
            id,
            target.closest('[data-flow], .duel-page')
              ? deps.defaultFollow()
                ? { origin: 'live' }
                : deps.currentFlow()?.reference
              : runtime.currentDrawer?.liveNpcContext ||
                  runtime.currentDrawer?.liveContext ||
                  deps.followsLiveWorld()
                ? { origin: 'live' }
                : null,
            target,
          );
          return;
        }
        if (
          target.closest('[data-flow], .duel-page') ||
          runtime.currentDrawer?.liveNpcContext ||
          runtime.currentDrawer?.liveContext
        )
          await deps.showFlowWorldDetail(id, 'place', target, runtime.currentDrawer?.flowReference);
        else await deps.showWorldDetail(id, 'place', false, null, target);
      },
    ],
    [
      'world-kind',
      ({ id }) => {
        runtime.worldView.kind = id;
        runtime.worldView.page = 0;
        runtime.worldView.query = '';
        deps.render();
      },
    ],
    [
      'world-page',
      ({ id }) => {
        runtime.worldView.page = Number(id);
        deps.render();
      },
    ],
    [
      'world-refresh',
      async () => {
        await deps.refresh();
        await deps.loadWorldReference();
      },
    ],
    [
      'world-back-to-list',
      () => {
        deps.closeOverlay();
        runtime.route = 'world';
        runtime.worldView.kind = 'quests';
        deps.render();
      },
    ],
    [
      'world-quest-goal',
      async ({ id }) => {
        const q = runtime.gameIndex.world.quests.find((q) => q.id === id);
        if (!q) throw Error('任务资料不存在');
        await deps.mutation({
          type: 'goal-add',
          title: q.name,
          detail: (q.description || '').slice(0, 1900),
          source: { type: 'quest', id },
        });
        deps.toast('任务已记入待办');
      },
    ],
    [
      'detail',
      ({ id }) => {
        deps.showDetail(id);
      },
    ],
    [
      'database-kind',
      ({ id }) => {
        runtime.databaseKind = id;
        runtime.databaseType = '全部';
        runtime.databasePage = 0;
        deps.render(true);
      },
    ],
    [
      'npc-progress-tab',
      ({ id }) => {
        if (!['remaining', 'learning', 'locked', 'unknown', 'cleared'].includes(id)) return;
        runtime.npcProgressView.tab = id;
        delete runtime.npcProgressView.filters;
        runtime.npcProgressView.page = 0;
        deps.render(true);
      },
    ],
    [
      'npc-progress-filter',
      ({ id, target }) => {
        if (!['all', 'ready', 'nearby', 'missing'].includes(id)) return;
        if (id === 'all') delete runtime.npcProgressView.filters;
        else {
          const filters = new Set(runtime.npcProgressView.filters || []);
          if (target?.checked) filters.add(id);
          else filters.delete(id);
          if (filters.size) runtime.npcProgressView.filters = [...filters];
          else delete runtime.npcProgressView.filters;
        }
        runtime.npcProgressView.page = 0;
        deps.render(true);
      },
    ],
    [
      'npc-progress-page',
      ({ id }) => {
        runtime.npcProgressView.page = Math.max(0, Number(id) || 0);
        deps.render(true);
      },
    ],
    [
      'database-page',
      ({ id }) => {
        runtime.databasePage = Number(id);
        deps.render();
      },
    ],
    [
      'database-reset',
      () => {
        runtime.query = '';
        runtime.databaseType = '全部';
        runtime.databasePage = 0;
        deps.render(true);
        doc.querySelector('#list-search')?.focus();
      },
    ],
    [
      'entity-choice',
      async ({ id, target }) => {
        await deps.showEntityChoice(
          id,
          target.closest('[data-flow], .duel-page')
            ? deps.defaultFollow()
              ? { origin: 'live' }
              : deps.currentFlow()?.reference
            : deps.followsLiveWorld()
              ? { origin: 'live' }
              : runtime.currentDrawer?.flowReference,
          target,
        );
      },
    ],
    [
      'archive-entity',
      async ({ id, target }) => {
        const entries = entityCatalog(runtime.gameIndex).resolve(id);
        if (entries.length !== 1) throw Error('这条历史资料暂不可用');
        const entry = entries[0];
        runtime.referenceSaveName = '';
        runtime.referenceFollow = false;
        runtime.referenceSave = null;
        if (entry.kind === '任务' || entry.kind === '地点')
          await deps.showWorldDetail(
            id,
            entry.kind === '任务' ? 'quest' : 'place',
            false,
            { referenceName: '', follow: false, reference: null, error: '' },
            target,
          );
        else await deps.showDatabaseDetail(id, 1, undefined, null, target);
      },
    ],
    [
      'database-detail',
      async ({ id, target }) => {
        if (
          runtime.currentDrawer?.type === 'entity-modal' &&
          runtime.currentDrawer.journeyDraft?.kind === 'gift'
        ) {
          runtime.referenceSaveName = deps.defaultReference();
          runtime.referenceFollow = deps.defaultFollow();
          runtime.referenceSave = null;
        }
        if (runtime.currentDrawer?.type === 'resource-priority') {
          runtime.referenceSaveName =
            runtime.resourcePriorityDraft?.preview?.referenceIdentity?.name ??
            runtime.resourcePriorityDraft?.referenceName ??
            '';
          runtime.referenceFollow = false;
          runtime.referenceSave = null;
        }
        if (['comparison', 'timeline'].includes(runtime.currentDrawer?.type)) {
          runtime.referenceSaveName = '';
          runtime.referenceFollow = false;
          runtime.referenceSave = null;
        }
        if (!runtime.currentDrawer) {
          runtime.referenceSaveName = undefined;
          runtime.referenceFollow = deps.defaultFollow();
          runtime.referenceSave = null;
        }
        let quantity = 1;
        const flowReference = target.closest('[data-flow], .duel-page')
          ? deps.defaultFollow() &&
            ['人物', '武学', '物品'].includes(deps.gameViews.byId(runtime.gameIndex, id)?.kind)
            ? { origin: 'live' }
            : deps.currentFlow()?.reference
          : !runtime.currentDrawer && runtime.route === 'world' && runtime.worldView.liveContext
            ? { origin: 'live' }
            : runtime.currentDrawer?.type === 'save'
              ? runtime.currentDrawer.data
              : runtime.currentDrawer?.type === 'entity-choice'
                ? runtime.currentDrawer.flowReference || runtime.currentDrawer.reference
                : runtime.currentDrawer?.flowReference;
        if (flowReference) {
          runtime.referenceSaveName = flowReference.name;
          runtime.referenceFollow =
            runtime.currentDrawer?.type === 'entity-choice' &&
            !runtime.currentDrawer.flowReference &&
            !target.closest('[data-flow], .duel-page') &&
            runtime.currentDrawer.follow === true;
        }
        if (!flowReference && !runtime.currentDrawer && runtime.route === 'materials') {
          await runtime.mutationQueue;
          runtime.referenceSaveName = runtime.materialView.referenceName ?? deps.defaultReference();
          runtime.referenceFollow = runtime.materialView.follow ?? deps.defaultFollow();
          runtime.referenceSave = null;
          if (target.closest('.craft-line'))
            quantity = deps.profile().craftList?.find((line) => line.id === id)?.quantity || 1;
        }
        const followsCurrentChoice =
          runtime.currentDrawer?.type === 'entity-choice' && !runtime.currentDrawer.flowReference;
        await deps.showDatabaseDetail(
          id,
          quantity,
          undefined,
          followsCurrentChoice ? null : flowReference,
          target,
        );
      },
    ],
    [
      'database-uses',
      ({ id }) => {
        const e = deps.gameViews.byId(runtime.gameIndex, id);
        if (!e) return;
        deps.closeOverlay();
        runtime.route = 'database';
        runtime.databaseKind = '配方';
        runtime.databaseType = '全部';
        runtime.databasePage = 0;
        runtime.query = e.name;
        deps.render();
      },
    ],
    [
      'database-goal',
      async ({ id }) => {
        const e = deps.gameViews.byId(runtime.gameIndex, id);
        if (!e) return;
        await deps.mutation({
          type: 'goal-add',
          title: `寻找${e.name}`,
          detail: `${e.type}\n${e.description || ''}`.slice(0, 2000),
          source: { type: 'database', id: e.id },
        });
        deps.toast('已加入我的待办');
      },
    ],
    [
      'database-gifts',
      ({ id }) => {
        const e = deps.gameViews.byId(runtime.gameIndex, id);
        if (!e) return;
        deps.closeOverlay();
        runtime.route = 'database';
        runtime.databaseKind = '物品';
        runtime.databaseType = e.hobbies[0] || '全部';
        runtime.databasePage = 0;
        runtime.query = '';
        deps.render();
        deps.toast(`先查看${e.name}偏好的「${runtime.databaseType}」，其余偏好可在人物资料中查看`);
      },
    ],
    [
      'close-overlay',
      () => {
        deps.dismissOverlay();
      },
    ],
    [
      'reveal',
      ({ id }) => {
        runtime.revealed = true;
        deps.showDetail(id, true);
      },
    ],
    [
      'search',
      () => {
        deps.searchModal();
      },
    ],
    [
      'search-save',
      async () => {
        const value = doc.querySelector('#global-search')?.value.trim();
        compileSearch(value);
        await deps.mutation({ type: 'search-save', query: value });
        deps.showSearchResults(value);
        deps.toast('搜索已保存，在空白搜索页可再次使用');
      },
    ],
    [
      'search-manage',
      () => {
        const input = doc.querySelector('#global-search');
        if (!input) return;
        runtime.currentDrawer.showSaved = true;
        deps.showSearchResults(input.value);
        input.focus();
      },
    ],
    [
      'search-run',
      async ({ id }) => {
        compileSearch(id);
        await deps.mutation({ type: 'search-remember', query: id });
        deps.searchModal({ query: id });
      },
    ],
    [
      'search-forget',
      async ({ id }) => {
        await deps.mutation({ type: 'search-forget', query: id });
        deps.showSearchResults(doc.querySelector('#global-search')?.value || '');
      },
    ],
    [
      'search-history-clear',
      async () => {
        await deps.mutation({ type: 'search-history-clear' });
        deps.showSearchResults(doc.querySelector('#global-search')?.value || '');
      },
    ],
    [
      'search-goal',
      ({ id }) => {
        deps.closeOverlay();
        runtime.route = 'goals';
        deps.render();
        const button = doc.querySelector('[data-action="goal-toggle"][data-id="' + id + '"]');
        const destination = button?.disabled ? button.closest('.goal-row') : button;
        destination?.focus();
        destination?.scrollIntoView({ block: 'center' });
      },
    ],
    [
      'search-note',
      () => {
        deps.closeOverlay();
        runtime.route = 'goals';
        deps.render();
        doc.querySelector('#note')?.scrollIntoView({ block: 'center' });
        doc.querySelector('#note')?.focus();
      },
    ],
    [
      'filter',
      ({ id }) => {
        if (id === 'current' && deps.profile().stageConfirmed === false) {
          deps.stageModal(true);
          return;
        }
        runtime.filter = id;
        deps.render(true);
      },
    ],
    [
      'kind',
      ({ id }) => {
        runtime.kind = id;
        deps.render(true);
      },
    ],
    [
      'stage',
      () => {
        deps.stageModal();
      },
    ],
    [
      'stage-save',
      async ({ id }) => {
        if (id === 'current') runtime.filter = 'current';
        await deps.changeStage(Number(doc.querySelector('#stage-select').value));
      },
    ],
    [
      'stage-change',
      async ({ id }) => {
        await deps.changeStage(Number(id));
      },
    ],
    [
      'stage-confirm',
      async ({ id }) => {
        await deps.mutation({ type: 'stage', value: Number(id) });
        deps.closeOverlay();
        deps.toast('当前阶段已更新');
      },
    ],
    [
      'check',
      async ({ id }) => {
        const was = deps.profile().checks[id] === 'done';
        const undo = {
          profileId: deps.profile().id,
          type: 'check',
          id,
          value: deps.profile().checks[id] || 'todo',
          title: deps.entry(id)?.title || '清单事项',
        };
        await deps.mutation({ type: 'check', id, value: was ? 'todo' : 'done' });
        if (runtime.compact && !was) {
          runtime.compactUndo = undo;
          deps.render(true);
        }
        if (runtime.drawerId === id) deps.showDetail(id, true);
        deps.toast(was ? '已恢复为待办' : '记下了，又完成一件小事');
      },
    ],
    [
      'skip',
      async ({ id }) => {
        await deps.mutation({
          type: 'check',
          id,
          value: deps.profile().checks[id] === 'skip' ? 'todo' : 'skip',
        });
        deps.showDetail(id, true);
      },
    ],
    [
      'favorite',
      async ({ id }) => {
        const had = deps.profile().favorites.includes(id);
        await deps.mutation({ type: 'favorite', id });
        if (runtime.drawerId === id) deps.showDetail(id, true);
        deps.toast(had ? '已移出收藏' : '线索已放进行囊');
      },
    ],
    [
      'goal-add',
      () => {
        deps.goalModal();
      },
    ],
    [
      'goal-source',
      async ({ id }) => {
        const source = deps.profile().goals.find((g) => g.id === id)?.source;
        if (!source) return;
        if (source.type === 'guide') {
          if (!deps.entry(source.id)) throw Error('这条线索在当前资料中不可用');
          deps.showDetail(source.id);
        } else if (source.type === 'quest') {
          await deps.showWorldDetail(source.id, 'quest');
        } else if (source.type === 'planner') {
          if (source.id !== 'current') {
            await deps.mutation({ type: 'craft-plan-open', id: source.id });
            runtime.materialView.planId = source.id;
          } else deps.toast('这是早期目标，跟随当前编辑清单；可以保存为独立计划');
          deps.closeOverlay();
          runtime.route = 'materials';
          runtime.materialView.referenceName ??= deps.defaultReference();
          deps.render();
          await deps.calculateMaterials();
        } else {
          if (!deps.gameViews.byId(runtime.gameIndex, source.id)) throw Error('这项资料在当前图鉴中不可用');
          runtime.referenceSaveName = undefined;
          runtime.referenceSave = null;
          await deps.showDatabaseDetail(source.id, source.quantity || 1);
        }
      },
    ],
    ['goal-place-edit', editGoal],
    ['goal-edit', editGoal],
    [
      'goal-save',
      async () => {
        await deps.commitIntentEditor(runtime.activeIntentEditor);
        deps.closeOverlay();
        deps.toast('目标已保存');
      },
    ],
    [
      'goal-pin',
      async ({ id }) => {
        await deps.mutation({ type: 'goal-pin', id });
      },
    ],
    [
      'goal-toggle',
      async ({ id }) => {
        const goal = deps.profile().goals.find((g) => g.id === id);
        if (goal && deps.goalStatus(goal).automaticDone) {
          await deps.mutation({ type: 'goal-tracking', id, mode: 'manual', reopen: true });
          deps.toast('已保留为手动待办，游戏任务记录未改变');
          return;
        }
        const undo = {
          profileId: deps.profile().id,
          type: 'goal',
          id,
          value: !!goal?.done,
          title: goal?.title || '目标',
        };
        await deps.mutation({ type: 'goal-toggle', id });
        if (runtime.compact && !undo.value) {
          runtime.compactUndo = undo;
          deps.render(true);
        }
      },
    ],
    [
      'goal-tracking',
      async ({ id }) => {
        const goal = deps.profile().goals.find((g) => g.id === id);
        if (goal)
          await deps.mutation({
            type: 'goal-tracking',
            id,
            mode: goal.progressMode === 'manual' ? 'auto' : 'manual',
          });
      },
    ],
    [
      'compact-undo',
      async () => {
        const undo = runtime.compactUndo;
        if (!undo || undo.profileId !== deps.profile().id) return;
        if (undo.type === 'check' && deps.profile().checks[undo.id] === 'done')
          await deps.mutation({ type: 'check', id: undo.id, value: undo.value });
        if (undo.type === 'goal' && deps.profile().goals.find((g) => g.id === undo.id)?.done)
          await deps.mutation({ type: 'goal-toggle', id: undo.id });
        runtime.compactUndo = null;
        deps.render(true);
        deps.toast('已恢复为待办');
      },
    ],
    [
      'goal-remove',
      ({ id }) => {
        const record = deps.profile().goals.find((g) => g.id === id);
        if (!record) throw Error('目标已变化，请重新核对');
        runtime.journeyTrashConfirmation = {
          type: 'remove-goal',
          profileId: deps.profile().id,
          record: structuredClone(record),
        };
        deps.modal(
          '从行囊中移除这件事？',
          '完整内容会保留在「已移除的个人安排」，以后可单条找回。游戏存档保持。',
          deps.journeyTrashViews.detail({ kind: 'goal', record }, deps.journalIndex(), { preview: true }),
          deps.act('goal-remove-confirm', '移除并保留可找回内容', 'btn danger', id),
        );
      },
    ],
    [
      'goal-remove-confirm',
      async ({ id }) => {
        const preview = runtime.journeyTrashConfirmation;
        if (
          !preview ||
          preview.type !== 'remove-goal' ||
          preview.profileId !== deps.profile().id ||
          preview.record.id !== id
        )
          throw Error('目标或周目已变化，请重新核对');
        await deps.mutation({
          type: 'goal-remove',
          profileId: preview.profileId,
          id,
          expectedRecord: preview.record,
        });
        runtime.journeyTrashConfirmation = null;
        deps.closeOverlay();
        deps.toast('目标已移除，可在已移除的个人安排中找回');
      },
    ],
    [
      'entry-goal',
      async ({ id }) => {
        const e = deps.entry(id);
        await deps.mutation({
          type: 'goal-add',
          title: e.title,
          detail: `地点：${e.location}\n${e.hint}`,
          source: { type: 'guide', id: e.id },
        });
        deps.toast('已加入我的待办');
      },
    ],
    [
      'profiles',
      async () => {
        await deps.saveNote();
        deps.profilesModal();
      },
    ],
    [
      'profile-create',
      async () => {
        await deps.saveNote();
        {
          await deps.mutation({
            type: 'profile-add',
            name: doc.querySelector('#profile-name').value,
            mode: 'latest',
            saveSlot: '',
          });
        }
        deps.closeOverlay();
        deps.render();
        deps.toast('新的一程，出发吧');
      },
    ],
    [
      'profile-switch',
      async () => {
        deps.captureJournalDraft();
        await deps.flushJournalDrafts();
        await deps.saveNote();
        await deps.mutation({ type: 'profile-switch', id: doc.querySelector('#profile-select').value });
        deps.closeOverlay();
        deps.render();
        deps.toast('已切换周目');
      },
    ],
    [
      'profile-rename',
      () => {
        deps.modal(
          '给这一程换个名字',
          '',
          `<div class="field"><input id="rename-profile" maxlength="40" value="${esc(deps.profile().name)}" aria-label="周目名称"></div>`,
          deps.act('profile-rename-save', '保存名称', 'btn primary'),
        );
      },
    ],
    [
      'profile-rename-save',
      async () => {
        await deps.mutation({ type: 'profile-rename', name: doc.querySelector('#rename-profile').value });
        deps.closeOverlay();
        deps.toast('周目名称已更新');
      },
    ],
    [
      'spoiler',
      async () => {
        await deps.mutation({
          type: 'settings',
          value: { spoiler: runtime.state.settings.spoiler === 'hints' ? 'details' : 'hints' },
        });
      },
    ],
    [
      'flow-risk-jump',
      () => {
        root.querySelector('.flow-risks')?.scrollIntoView({ block: 'start', behavior: 'instant' });
      },
    ],
    ['main', openMainWindow],
    ['main-materials', openMainWindow],
  ];
}
