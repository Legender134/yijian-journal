import { iconButton as defaultIconButton, notice, esc, pill, icon as defaultIcon } from './renderer-state.js';
import { projectItemUsage } from '../item-usage.js';

export function createHandbookController(runtime, deps = {}) {
  const { doc, root, overlay, icon = defaultIcon, iconButton = defaultIconButton } = deps;
  const {
    rememberDrawer: recordDrawer = rememberDrawer,
    handbookPresentation: capturePresentation = handbookPresentation,
    restoreHandbookPresentation: restorePresentation = restoreHandbookPresentation,
    openHandbookDetail: openReadingDetail = openHandbookDetail,
    showDetail: openGuideDetail = showDetail,
    showDatabaseDetail: openDatabaseDetail = showDatabaseDetail,
    showWorldDetail: openWorldDetail = showWorldDetail,
    showEntityChoice: openEntityChoice = showEntityChoice,
  } = deps;

  function rememberDrawer(view, replace = false) {
    deps.captureNodeDraft();
    if (runtime.currentDrawer && !replace) {
      if (
        [
          'database',
          'world-quest',
          'world-place',
          'guide',
          'entity-choice',
          'timeline',
          'save',
          'backup',
          'comparison',
          'resource-priority',
        ].includes(runtime.currentDrawer.type)
      ) {
        runtime.currentDrawer.presentation = {
          ...capturePresentation(),
          focus: runtime.currentDrawer.referenceFocus || null,
        };
      }
      if (runtime.currentDrawer.type === 'database') {
        const field = doc.querySelector('#recipe-quantity');
        runtime.currentDrawer.quantity = field && Number(field.value) > 0 ? Number(field.value) : 1;
        runtime.currentDrawer.reservationDraft = doc.querySelector('#reserve-count')?.value;
        if (!runtime.currentDrawer.liveContext && !runtime.currentDrawer.liveNpcContext) {
          runtime.currentDrawer.referenceName = runtime.referenceSaveName;
          runtime.currentDrawer.follow = runtime.referenceFollow;
          runtime.currentDrawer.referenceHash =
            runtime.referenceSave?.name === runtime.referenceSaveName ? runtime.referenceSave.hash || '' : '';
        }
      }
      if (runtime.currentDrawer.type === 'search') {
        runtime.currentDrawer.query = doc.querySelector('#global-search')?.value || '';
        runtime.currentDrawer.scroll = doc.querySelector('#global-results')?.scrollTop || 0;
        runtime.currentDrawer.referenceName = runtime.referenceSaveName;
        runtime.currentDrawer.reference = runtime.referenceSave;
        runtime.currentDrawer.follow = runtime.referenceFollow;
      }
      if (runtime.currentDrawer.type === 'save') {
        runtime.currentDrawer.inventoryQuery = doc.querySelector('#save-inventory-search')?.value || '';
        runtime.currentDrawer.questFilter =
          doc.querySelector('[data-action="save-quest-filter"].active')?.dataset.id || 'active';
      }
      runtime.drawerHistory.push(runtime.currentDrawer);
      if (runtime.drawerHistory.length > 30) runtime.drawerHistory.shift();
    }
    runtime.currentDrawer = view;
  }

  function handbookPresentation(page = false) {
    const body = page
      ? root.querySelector('.compact-body, .content')
      : overlay.querySelector('.drawer-body, #global-results, .resource-priority-modal');
    if (!body) return null;
    const top = body.getBoundingClientRect().top;
    const headings = [...body.querySelectorAll('h2, h3, h4, summary')].filter(
      (el) => el.getClientRects().length,
    );
    const anchor = headings.filter((el) => el.getBoundingClientRect().top <= top + 20).at(-1);
    const label = anchor?.textContent.trim().slice(0, 200);
    const sectionKeys = ['data-duel', 'data-flow-quest', 'data-flow-rule', 'data-flow-decision'];
    const section = anchor?.closest(sectionKeys.map((key) => `[${key}]`).join(','));
    const sectionKey = sectionKeys.find((key) => section?.hasAttribute(key));
    const seen = new Map();
    return {
      scroll: body.scrollTop,
      details: [...body.querySelectorAll('details')].map((el) => {
        const summary = el.querySelector('summary')?.textContent;
        const occurrence = seen.get(summary) || 0;
        seen.set(summary, occurrence + 1);
        return {
          summary,
          occurrence,
          key: el.getAttribute('data-persist-detail') || el.getAttribute('data-compact-detail') || '',
          open: el.open,
        };
      }),
      anchor: anchor && {
        label,
        occurrence: headings.filter((el) => el.textContent.trim().slice(0, 200) === label).indexOf(anchor),
        offset: (section || anchor).getBoundingClientRect().top - top,
        ...(sectionKey ? { sectionKey, sectionId: section.getAttribute(sectionKey) } : {}),
      },
    };
  }

  function restoreHandbookPresentation(value, page = false) {
    const body = page
      ? root.querySelector('.compact-body, .content')
      : overlay.querySelector('.drawer-body, #global-results');
    if (!body || !value) return;
    const details = [...body.querySelectorAll('details')];
    (value.details || []).forEach((row, i) => {
      const el = row.key
        ? details.find(
            (node) =>
              (node.getAttribute('data-persist-detail') || node.getAttribute('data-compact-detail')) ===
              row.key,
          )
        : row.occurrence === undefined
          ? details[i]
          : details.filter((node) => node.querySelector('summary')?.textContent === row.summary)[
              row.occurrence
            ];
      if (el && (row.key || row.summary === el.querySelector('summary')?.textContent)) el.open = row.open;
    });
    body.scrollTop = value.scroll || 0;
    if (value.anchor) {
      const sectionKey = ['data-duel', 'data-flow-quest', 'data-flow-rule', 'data-flow-decision'].includes(
        value.anchor.sectionKey,
      )
        ? value.anchor.sectionKey
        : '';
      const section =
        sectionKey &&
        [...body.querySelectorAll(`[${sectionKey}]`)].find(
          (el) => el.getAttribute(sectionKey) === value.anchor.sectionId,
        );
      const anchor =
        section ||
        [...body.querySelectorAll('h2, h3, h4, summary')].filter(
          (el) => el.getClientRects().length && el.textContent.trim().slice(0, 200) === value.anchor.label,
        )[value.anchor.occurrence];
      if (anchor)
        body.scrollTop +=
          anchor.getBoundingClientRect().top - body.getBoundingClientRect().top - value.anchor.offset;
    }
  }

  function handbookReadingContext(view = runtime.currentDrawer, includeHistory = true) {
    const flow = deps.currentFlow();
    const worldList = !view && runtime.route === 'world';
    const identity = view
      ? view.reference || view.flowReference || runtime.referenceSave || flow?.reference
      : worldList
        ? runtime.worldView.reference
        : flow?.reference;
    const result = {
      profileId: deps.profile().id,
      route: runtime.route,
      query: runtime.query,
      databaseKind: runtime.databaseKind,
      databaseType: runtime.databaseType,
      databasePage: runtime.databasePage,
      npcProgress: { ...runtime.npcProgressView },
      worldKind: runtime.worldView.kind,
      worldQuery: runtime.worldView.query,
      worldStatus: runtime.worldView.status,
      worldRoots: runtime.worldView.roots,
      worldPage: runtime.worldView.page,
      reference: {
        name: view
          ? (view.referenceName ??
            view.flowReference?.name ??
            runtime.referenceSaveName ??
            identity?.name ??
            '')
          : worldList
            ? runtime.worldView.referenceName || ''
            : identity?.name || '',
        hash: identity?.hash || '',
        follow: view
          ? view.flowReference
            ? false
            : (view.follow ?? runtime.referenceFollow ?? deps.defaultFollow())
          : worldList
            ? runtime.worldView.follow === true
            : deps.defaultFollow(),
      },
    };
    if (includeHistory) result.pagePresentation = capturePresentation(true);
    if (
      view &&
      ['database', 'world-quest', 'world-place', 'guide', 'search', 'entity-choice'].includes(view.type)
    ) {
      result.detail = {
        type: view.type,
        id: view.id || '',
        query:
          view === runtime.currentDrawer
            ? (overlay.querySelector('#global-search')?.value ?? view.query ?? '')
            : view.query || '',
        quantity: view === runtime.currentDrawer ? deps.recipeQuantity() || 1 : view.quantity || 1,
      };
      if (view.type === 'guide')
        result.detail.revealed = view === runtime.currentDrawer ? runtime.revealed : view.revealed === true;
      if (view.type === 'search') {
        result.detail.personalAll = view.personalAll === true;
        result.detail.showSaved = view.showSaved === true;
      }
      if (view.type === 'database') result.detail.giftPage = view.giftPage || 0;
      if (view.type === 'world-place') result.detail.mapScope = view.mapScope || 'region';
      if (view.type === 'entity-choice') result.detail.flowBound = !!view.flowReference;
    } else if (view?.type === 'timeline') {
      result.detail = { type: 'timeline', id: view.data.record.id };
    } else if (view?.type === 'save') {
      result.detail = { type: 'save', id: view.data.name, hash: view.data.hash };
    } else if (view?.type === 'backup') {
      result.detail = { type: 'backup', id: view.data.id };
    } else if (view?.type === 'comparison') {
      result.detail = {
        type: 'comparison',
        id: '',
        left: view.data.left,
        right: view.data.right,
        query: view.data.query,
        questQuery: view.data.questQuery,
        filter: view.data.filter,
      };
    }
    result.reference.hash =
      view?.referenceHash || (identity?.name === result.reference.name ? identity.hash || '' : '');
    if (
      deps.defaultFollow() &&
      (view?.liveNpcContext ||
        view?.liveContext ||
        view?.flowReference?.origin === 'live' ||
        (worldList && runtime.worldView.liveContext))
    )
      result.reference = { name: '', hash: '', follow: true, live: true };
    result.presentation =
      view === runtime.currentDrawer
        ? capturePresentation()
        : view?.type === 'search'
          ? { scroll: view.scroll || 0, details: [] }
          : view?.presentation;
    if (includeHistory)
      result.history = runtime.drawerHistory
        .filter((row) =>
          [
            'database',
            'world-quest',
            'world-place',
            'guide',
            'search',
            'timeline',
            'save',
            'backup',
            'comparison',
            'entity-choice',
          ].includes(row.type),
        )
        .map((row) => handbookReadingContext(row, false));
    return result;
  }

  async function receiveHandbookContext(context) {
    if (runtime.compact || !context || context.profileId !== deps.profile().id)
      throw Error('手札周目已变化，请重新打开');
    const request = ++runtime.handbookRequest;
    let detailToken = runtime.detailRequest;
    const stillReading = () =>
      request === runtime.handbookRequest &&
      context.profileId === deps.profile().id &&
      detailToken === runtime.detailRequest;
    deps.captureJournalDraft();
    deps.captureIntentDrafts();
    await deps.captureNodeDraft().catch(() => {});
    await deps.flushNodeDrafts();
    await deps.saveNote();
    await deps.flushJournalDrafts();
    await deps.flushIntentDrafts();
    if (!stillReading()) return;
    deps.closeOverlay();
    detailToken = runtime.detailRequest;
    runtime.route = context.route;
    runtime.query = context.query;
    runtime.databaseKind = context.databaseKind || '全部';
    runtime.databaseType = context.databaseType || '全部';
    runtime.databasePage = context.databasePage || 0;
    delete runtime.npcProgressView.filters;
    Object.assign(runtime.npcProgressView, context.npcProgress || { tab: 'remaining', query: '', page: 0 });
    runtime.worldView.kind = context.worldKind === 'places' ? 'places' : 'quests';
    runtime.worldView.query = context.worldQuery || '';
    runtime.worldView.status = context.worldStatus || 'all';
    runtime.worldView.roots = context.worldRoots !== false;
    runtime.worldView.page = context.worldPage || 0;
    const reference =
      context.reference?.live && !deps.defaultFollow()
        ? { name: deps.defaultReference(), hash: '', follow: false }
        : context.reference;
    if (reference) {
      runtime.referenceSaveName = reference.name;
      runtime.referenceFollow = reference.follow;
      runtime.worldView.referenceName = reference.name;
      runtime.worldView.follow = reference.follow;
      runtime.worldView.liveContext = reference.live === true;
      runtime.materialView.referenceName = reference.name;
      runtime.materialView.follow = reference.follow;
    }
    await deps.refresh();
    if (!stillReading()) return;
    if (runtime.route === 'world' && reference?.live) {
      await loadWorldReference();
      if (!stillReading()) return;
    }
    deps.render();
    const current = () => request === runtime.handbookRequest && context.profileId === deps.profile().id;
    const opened = await openReadingDetail(context, current);
    if (!current()) return;
    restorePresentation(context.pagePresentation, true);
    if (opened) {
      runtime.drawerHistory.splice(
        0,
        runtime.drawerHistory.length,
        ...(context.history || []).map((value) => ({ type: 'handbook', context: value })),
      );
      if (runtime.drawerHistory.length && !overlay.querySelector('[data-action="drawer-back"]'))
        overlay
          .querySelector('.drawer-head')
          ?.insertAdjacentHTML(
            'afterbegin',
            iconButton(
              'drawer-back',
              'arrow',
              runtime.drawerHistory.at(-1).context?.detail?.type === 'search' ? '返回搜索结果' : '返回上一页',
              '',
              'drawer-back',
            ),
          );
    }
  }

  async function openHandbookDetail(context, isCurrent = () => true) {
    const token = runtime.detailRequest;
    const request = runtime.handbookRequest;
    const profileId = deps.profile().id;
    const stillReading = () =>
      isCurrent() &&
      request === runtime.handbookRequest &&
      deps.profile().id === profileId &&
      token === runtime.detailRequest;
    const reference =
      context.reference?.live && !deps.defaultFollow()
        ? { name: deps.defaultReference(), hash: '', follow: false }
        : context.reference;
    const detail = context.detail;
    let openedView;
    if (detail?.type === 'database') {
      if (reference) {
        runtime.referenceSaveName = reference.name;
        runtime.referenceFollow = reference.follow;
      }
      openedView = await openDatabaseDetail(
        detail.id,
        detail.quantity,
        detail.giftPage,
        reference?.live ? { origin: 'live' } : reference?.hash ? reference : null,
      );
    } else if (detail?.type === 'world-quest' || detail?.type === 'world-place') {
      const live = reference?.live && reference.follow ? deps.currentFlow()?.liveReference : null;
      const name = reference?.live
        ? deps.currentFlow()?.reference?.name || deps.latestReference()
        : reference?.name;
      let saved = live || null;
      if (!live && name) saved = await deps.call('saveDetails', name);
      if (!stillReading()) return;
      if (reference?.hash && saved?.hash !== reference.hash) throw Error('参照存档已更新，请在随行重新核对');
      Object.assign(runtime.worldView, {
        referenceName: live ? undefined : name || '',
        follow: reference?.follow === true,
        reference: saved,
        error: '',
        liveContext: reference?.live === true,
      });
      if (detail.type === 'world-place') runtime.placeMapScopes.set(detail.id, detail.mapScope || 'region');
      openedView = await openWorldDetail(
        detail.id,
        detail.type === 'world-quest' ? 'quest' : 'place',
        false,
        {
          referenceName: live ? undefined : name || '',
          follow: reference?.follow === true,
          reference: saved,
          liveContext: reference?.live === true,
        },
      );
    } else if (detail?.type === 'entity-choice') {
      const live = reference?.live && reference.follow ? deps.currentFlow()?.liveReference : null;
      const name = reference?.live
        ? deps.currentFlow()?.reference?.name || deps.latestReference()
        : reference?.name;
      const saved = live || (name ? await deps.call('saveDetails', name) : null);
      if (!stillReading()) return;
      if (reference?.hash && saved?.hash !== reference.hash) throw Error('参照存档已更新，请在随行重新核对');
      if (reference) {
        runtime.referenceSaveName = live ? undefined : name || '';
        runtime.referenceFollow = reference.follow;
        runtime.referenceSave = saved;
        Object.assign(runtime.worldView, {
          referenceName: live ? undefined : name || '',
          follow: reference.follow,
          reference: saved,
          error: '',
          liveContext: reference.live === true,
        });
      }
      await openEntityChoice(detail.id, live || (detail.flowBound ? saved : null), null, {
        reference: saved,
        referenceName: live ? undefined : name || '',
        follow: reference?.follow === true,
        liveContext: reference?.live === true,
      });
      openedView = runtime.currentDrawer;
    } else if (detail?.type === 'guide') {
      openGuideDetail(detail.id, false, detail.revealed);
      openedView = runtime.currentDrawer;
    } else if (detail?.type === 'search') {
      const saved = reference?.name ? await deps.call('saveDetails', reference.name) : null;
      if (!stillReading()) return;
      if (reference?.hash && saved?.hash !== reference.hash) throw Error('参照存档已更新，请重新核对搜索');
      if (reference) {
        runtime.referenceSaveName = reference.name;
        runtime.referenceFollow = reference.follow;
        runtime.referenceSave = saved;
      }
      deps.searchModal({
        query: detail.query,
        personalAll: detail.personalAll,
        showSaved: detail.showSaved,
        scroll: context.presentation?.scroll,
      });
      openedView = runtime.currentDrawer;
    } else if (detail?.type === 'timeline') {
      const result = await deps.call('timelineInspect', detail.id);
      if (!stillReading()) return;
      recordDrawer({ type: 'timeline', data: result });
      deps.showOverlay(deps.timelineViews.preview(result), true);
      openedView = runtime.currentDrawer;
    } else if (detail?.type === 'save') {
      const result = await deps.call('saveDetails', detail.id);
      if (!stillReading()) return;
      if (detail.hash && result.hash !== detail.hash) throw Error('这份存档已更新，请重新查看');
      runtime.selectedSave = result;
      recordDrawer({ type: 'save', data: result });
      deps.showOverlay(deps.gameViews.saveDetail(result, runtime.gameIndex), true);
      openedView = runtime.currentDrawer;
    } else if (detail?.type === 'backup') openedView = await deps.inspectBackupPreview(detail.id);
    else if (detail?.type === 'comparison') {
      deps.showComparison('', {
        left: detail.left,
        right: detail.right,
        query: detail.query,
        questQuery: detail.questQuery,
        filter: detail.filter,
        result: null,
      });
      openedView = runtime.currentDrawer;
      await deps.readComparison();
    } else if (runtime.route === 'world') await loadWorldReference();
    else if (runtime.route === 'materials') await deps.calculateMaterials();
    if (
      openedView &&
      openedView === runtime.currentDrawer &&
      request === runtime.handbookRequest &&
      isCurrent() &&
      deps.profile().id === profileId
    ) {
      restorePresentation(context.presentation);
      return true;
    }
    return false;
  }

  function followsLiveWorld() {
    if (!deps.defaultFollow()) return false;
    const view = runtime.currentDrawer;
    if (view?.liveContext || view?.liveNpcContext || view?.flowReference?.origin === 'live') return true;
    if (view?.flowReference) return false;
    if (!view)
      return (
        (runtime.route === 'world' ? runtime.worldView.follow : runtime.referenceFollow) ??
        deps.defaultFollow()
      );
    if (['guide', 'search', 'database'].includes(view.type))
      return (view.follow ?? runtime.referenceFollow ?? deps.defaultFollow()) === true;
    return (
      view.type?.startsWith('world-') &&
      runtime.worldView.follow === true &&
      runtime.worldView.liveContext === true
    );
  }

  async function loadWorldReference(name) {
    const view = runtime.worldView,
      profileId = deps.profile().id,
      token = ++runtime.worldRequest;
    if (name !== undefined) view.follow = name === '@latest';
    view.follow ??= deps.defaultFollow();
    view.referenceName = view.follow
      ? (view.liveContext && deps.currentFlow()?.reference?.name) || deps.latestReference()
      : name === undefined
        ? (view.referenceName ?? deps.defaultReference())
        : name;
    view.reference = null;
    view.error = '';
    view.loading = !!view.referenceName;
    deps.render(true);
    try {
      const live = view.liveContext && view.follow ? deps.currentFlow()?.liveReference : null;
      const ref = live || (view.referenceName ? await deps.call('saveDetails', view.referenceName) : null);
      if (token !== runtime.worldRequest || view !== runtime.worldView || profileId !== deps.profile().id)
        return;
      view.reference = ref;
      view.liveContext = view.liveContext === true && view.follow;
      if (live) view.referenceName = undefined;
    } catch (e) {
      if (token === runtime.worldRequest && view === runtime.worldView) view.error = e.message;
    } finally {
      if (token === runtime.worldRequest && view === runtime.worldView) {
        view.loading = false;
        deps.render(true);
        if (runtime.currentDrawer?.type === 'world-quest' || runtime.currentDrawer?.type === 'world-place') {
          runtime.currentDrawer.reference = view.reference;
          runtime.currentDrawer.referenceName = view.referenceName;
          runtime.currentDrawer.follow = view.follow;
          runtime.currentDrawer.liveContext = view.liveContext;
          runtime.currentDrawer.flowReference = view.liveContext ? { origin: 'live' } : null;
          const html =
            runtime.currentDrawer.type === 'world-quest'
              ? deps.worldViews.questDetail(
                  runtime.gameIndex,
                  runtime.currentDrawer.id,
                  view,
                  runtime.state.settings.spoiler === 'details',
                  deps.profile().allocations?.find((a) => a.questId === runtime.currentDrawer.id)?.items,
                )
              : deps.worldViews.placeDetail(runtime.gameIndex, runtime.currentDrawer.id, view);
          if (html) deps.showOverlay(html, true, true);
        }
      }
    }
  }

  async function showFlowWorldDetail(id, type, opener, referenceOverride = null) {
    const token = ++runtime.detailRequest;
    const request = runtime.handbookRequest;
    const worldToken = ++runtime.worldRequest;
    const profileId = deps.profile().id;
    const flow =
      referenceOverride && referenceOverride.origin !== 'live'
        ? { reference: referenceOverride }
        : deps.currentFlow();
    const liveContext = deps.defaultFollow() && (!referenceOverride || referenceOverride.origin === 'live');
    const name = flow?.reference?.name || (liveContext ? deps.latestReference() : '');
    const live = liveContext ? deps.currentFlow()?.liveReference : null;
    const view = {
      referenceName: live ? undefined : name,
      follow: liveContext,
      reference: live || null,
      error: '',
      liveContext,
    };
    if (name && !live) {
      try {
        view.reference = await deps.call('saveDetails', name);
        if (flow?.reference?.hash && view.reference?.hash !== flow.reference.hash) {
          view.reference = null;
          view.error = '这份存档已变化，请刷新流程后重新查看。';
        }
      } catch (error) {
        view.error = error.message;
      }
    }
    if (
      deps.profile().id !== profileId ||
      request !== runtime.handbookRequest ||
      token !== runtime.detailRequest ||
      worldToken !== runtime.worldRequest ||
      (!referenceOverride && deps.currentFlow()?.reference?.name !== flow?.reference?.name) ||
      (!referenceOverride && deps.currentFlow()?.reference?.hash !== flow?.reference?.hash)
    )
      return;
    const current = liveContext ? deps.currentFlow()?.liveReference : null;
    if (current) Object.assign(view, { reference: current, referenceName: undefined, error: '' });
    Object.assign(runtime.worldView, view, { loading: false });
    await openWorldDetail(id, type, false, view, opener);
  }

  async function showWorldDetail(id, type = 'quest', replace = false, flowReference = null, opener = null) {
    if (!flowReference && followsLiveWorld())
      return showFlowWorldDetail(id, type, opener, { origin: 'live' });
    if (flowReference)
      Object.assign(runtime.worldView, flowReference, { liveContext: flowReference.liveContext === true });
    if (
      type === 'place' &&
      (runtime.gameIndex.world?.maps || []).filter((place) => place.id === id).length > 1
    ) {
      await openEntityChoice(
        id,
        flowReference?.follow === false ? flowReference.reference : null,
        opener,
        flowReference,
      );
      return runtime.currentDrawer;
    }
    if (!flowReference && runtime.currentDrawer?.type === 'entity-choice') {
      const choice = runtime.currentDrawer;
      if (choice.liveContext) return showFlowWorldDetail(id, type, opener, { origin: 'live' });
      const view = {
        referenceName: choice.follow
          ? deps.latestReference()
          : (choice.referenceName ?? deps.defaultReference()),
        follow: choice.follow ?? false,
        reference: choice.reference || null,
        error: '',
      };
      const request = runtime.handbookRequest;
      const token = ++runtime.detailRequest;
      if (view.referenceName) {
        try {
          view.reference = await deps.call('saveDetails', view.referenceName);
          if (choice.flowReference && choice.referenceHash && view.reference?.hash !== choice.referenceHash) {
            view.reference = null;
            view.error = '这份存档已变化，请刷新后重新查看。';
          }
        } catch (error) {
          view.reference = null;
          view.error = error.message;
        }
      }
      if (
        token !== runtime.detailRequest ||
        request !== runtime.handbookRequest ||
        runtime.currentDrawer !== choice
      )
        return;
      Object.assign(runtime.worldView, view, { loading: false });
      return openWorldDetail(id, type, replace, view, opener);
    }
    if (!runtime.currentDrawer && !flowReference) {
      runtime.worldView.referenceName = undefined;
      runtime.worldView.follow = deps.defaultFollow();
      runtime.worldView.reference = null;
      runtime.worldView.liveContext = false;
    }
    const token = ++runtime.detailRequest;
    const request = runtime.handbookRequest;
    const view = flowReference || runtime.worldView;
    if (!flowReference && ['comparison', 'timeline'].includes(runtime.currentDrawer?.type)) {
      runtime.worldView.referenceName = '';
      runtime.worldView.follow = false;
      runtime.worldView.reference = null;
      runtime.worldView.error = '';
      runtime.worldView.liveContext = false;
    }
    if (
      !flowReference &&
      runtime.currentDrawer?.type === 'database' &&
      runtime.referenceSaveName !== undefined
    ) {
      runtime.worldView.referenceName = runtime.referenceSaveName;
      runtime.worldView.follow = runtime.referenceFollow;
      runtime.worldView.reference = runtime.referenceSave;
      runtime.worldView.error = '';
      runtime.worldView.liveContext = false;
    }
    if (!flowReference && runtime.currentDrawer?.type === 'save' && runtime.selectedSave) {
      runtime.worldView.referenceName = runtime.selectedSave.name;
      runtime.worldView.follow = false;
      runtime.worldView.reference = runtime.selectedSave;
      runtime.worldView.liveContext = false;
    }
    const currentWorldName = runtime.worldView.follow
      ? deps.latestReference()
      : runtime.worldView.referenceName;
    if (
      !flowReference &&
      (runtime.worldView.referenceName === undefined ||
        runtime.worldView.loading ||
        currentWorldName !== runtime.worldView.referenceName ||
        runtime.environment.saves.files.find((file) => file.name === currentWorldName)?.hash !==
          runtime.worldView.reference?.hash)
    )
      await loadWorldReference();
    if (token !== runtime.detailRequest || request !== runtime.handbookRequest) return;
    const canonical = type === 'quest' && !String(id).startsWith('quest-') ? `quest-${id}` : id;
    const html =
      type === 'quest'
        ? deps.worldViews.questDetail(
            runtime.gameIndex,
            canonical,
            view,
            runtime.state.settings.spoiler === 'details',
            deps.profile().allocations?.find((a) => a.questId === canonical)?.items,
          )
        : deps.worldViews.placeDetail(runtime.gameIndex, canonical, view);
    if (!html) throw Error('这条任务或地点资料不可用');
    runtime.referenceSaveName = view.referenceName;
    runtime.referenceFollow = view.follow;
    runtime.referenceSave = view.reference;
    recordDrawer(
      {
        type: `world-${type}`,
        id: canonical,
        ...(type === 'place' ? { mapScope: runtime.placeMapScopes.get(canonical) || 'region' } : {}),
        referenceName: view.referenceName,
        follow: view.follow,
        reference: view.reference,
        error: view.error,
        liveContext: view.liveContext,
        flowReference: view.liveContext ? { origin: 'live' } : null,
      },
      replace,
    );
    deps.showOverlay(html, true, false, opener);
    return runtime.currentDrawer;
  }

  async function showDatabaseDetail(id, quantity = 1, giftPage, expectedReference = null, opener = null) {
    const sameDrawer = runtime.currentDrawer?.type === 'database' && runtime.currentDrawer.id === id;
    runtime.databaseId = id;
    const e = deps.gameViews.byId(runtime.gameIndex, id),
      token = ++runtime.detailRequest,
      request = runtime.handbookRequest,
      profileId = deps.profile().id,
      planningSignature = deps.planningIntentSignature();
    const liveContext =
      deps.defaultFollow() &&
      (expectedReference?.origin === 'live' ||
        (!expectedReference &&
          (runtime.referenceFollow ?? deps.defaultFollow()) === true &&
          ((sameDrawer && (runtime.currentDrawer.liveContext || runtime.currentDrawer.liveNpcContext)) ||
            ['人物', '武学', '物品'].includes(e?.kind))));
    const liveNpcContext = liveContext && ['人物', '武学', '物品'].includes(e?.kind);
    let referenceError = '';
    let loadedReference = runtime.referenceSave;
    if (!e) return;
    if (['配方', '人物', '物品', '武学'].includes(e.kind)) {
      runtime.referenceFollow ??= deps.defaultFollow();
      if (liveContext) runtime.referenceFollow = true;
      if (expectedReference?.name) runtime.referenceSaveName = expectedReference.name;
      else if (runtime.referenceFollow)
        runtime.referenceSaveName = liveContext
          ? deps.currentFlow()?.reference?.name || deps.latestReference()
          : deps.latestReference();
      if (runtime.referenceSaveName === undefined) runtime.referenceSaveName = deps.defaultReference();
      loadedReference = liveContext ? deps.currentFlow()?.liveReference || null : null;
      if (runtime.referenceSaveName && !loadedReference)
        try {
          loadedReference = await deps.call(
            'saveDetails',
            runtime.referenceSaveName,
            e.kind === '配方' ? id : undefined,
          );
        } catch (error) {
          referenceError = error.message;
        }
    }
    if (
      token !== runtime.detailRequest ||
      request !== runtime.handbookRequest ||
      profileId !== deps.profile().id
    )
      return;
    if (referenceError) deps.toast(`未能读取对照存档：${referenceError}`, true);
    if (
      expectedReference &&
      expectedReference.origin !== 'live' &&
      loadedReference?.hash !== expectedReference.hash
    ) {
      deps.toast('这份流程参照已变化，请刷新后重新查看人物或物品。', true);
      return;
    }
    if (['物品', '人物', '配方'].includes(e.kind) && planningSignature !== deps.planningIntentSignature())
      return openDatabaseDetail(id, quantity, giftPage, expectedReference, opener);
    if (liveContext && deps.currentFlow()?.liveReference) {
      loadedReference = deps.currentFlow().liveReference;
      runtime.referenceSaveName = undefined;
    }
    runtime.referenceSave = loadedReference;
    const quantityField = sameDrawer && e.kind === '配方' ? doc.querySelector('#recipe-quantity') : null;
    const reservationDraft =
      sameDrawer && e.kind === '物品' ? doc.querySelector('#reserve-count')?.value : undefined;
    const rawQuantity = quantityField?.value;
    const validQuantity = quantityField && quantityField.checkValidity() && Number(rawQuantity) >= 1;
    if (validQuantity) quantity = Number(rawQuantity);
    const html = deps.gameViews.detail(
      {
        ...runtime.gameIndex,
        guideEntries: runtime.catalog.entries,
        renderRequirements: deps.worldViews.requirementRows,
      },
      id,
      quantity,
      deps.reservableReference(runtime.referenceSave),
      runtime.environment.saves.files.filter((f) => f.metadata),
      runtime.referenceSaveName || '',
      runtime.referenceFollow,
      deps.profile().reservations || {},
      giftPage ?? (runtime.currentDrawer?.id === id ? runtime.currentDrawer.giftPage || 0 : 0),
      deps.planningTotals(runtime.referenceSave),
      e.kind === '物品'
        ? deps.itemUsageViews.detail(
            projectItemUsage(id, {
              profile: deps.profile(),
              reference: runtime.referenceSave,
              gameIndex: runtime.gameIndex,
              error: referenceError,
            }),
          )
        : '',
      liveNpcContext && deps.currentFlow()?.duels?.progress?.origin === 'live'
        ? deps.currentFlow().duels.progress
        : null,
      liveNpcContext ? deps.currentFlow()?.liveReference || null : null,
      liveNpcContext ? deps.currentFlow()?.stateNotice || '' : '',
    );
    if (html) {
      recordDrawer(
        {
          type: 'database',
          id,
          quantity,
          referenceName: runtime.referenceSaveName,
          referenceHash: runtime.referenceSave?.hash || '',
          follow: runtime.referenceFollow,
          giftPage: giftPage ?? (runtime.currentDrawer?.id === id ? runtime.currentDrawer.giftPage || 0 : 0),
          planningSignature,
          liveNpcContext,
          liveContext,
          npcLiveKey: liveContext ? deps.currentFlow()?.npcStateKey || '' : '',
          flowReference: liveContext ? { origin: 'live' } : null,
        },
        runtime.currentDrawer?.type === 'database' && runtime.currentDrawer.id === id,
      );
      deps.showOverlay(html, true, sameDrawer, opener);
      const reservationField = doc.querySelector('#reserve-count');
      if (reservationField && reservationDraft !== undefined) reservationField.value = reservationDraft;
      if (quantityField && !validQuantity) {
        doc.querySelector('#recipe-quantity').value = rawQuantity || '';
        doc.querySelector('#recipe-materials').innerHTML = notice(
          '填写 1 至 999 的整数制作次数后查看材料与预计总产物。',
        );
        doc.querySelector('#recipe-quantity').setCustomValidity('制作次数须为 1 至 999');
      }
      return runtime.currentDrawer;
    }
  }

  async function showEntityChoice(id, flowReference = null, opener = null, restored = null) {
    const rows = deps.entityReferences.choices(id);
    if (!rows.length) throw Error('这组同名资料暂不可用');
    // A saved-detail entry is a snapshot; Settings fixes a slot, not its bytes.
    if (!flowReference && runtime.currentDrawer?.type === 'save') flowReference = runtime.currentDrawer.data;
    const sameDrawer = runtime.currentDrawer?.type === 'entity-choice' && runtime.currentDrawer.id === id;
    const liveContext =
      (flowReference?.origin === 'live' || restored?.liveContext === true) && deps.defaultFollow();
    if (liveContext) {
      const request = runtime.handbookRequest,
        token = ++runtime.detailRequest,
        profileId = deps.profile().id;
      const name = deps.currentFlow()?.reference?.name || deps.latestReference();
      let reference = deps.currentFlow()?.liveReference || null;
      if (!reference && name) {
        try {
          reference = await deps.call('saveDetails', name);
        } catch {
          /* Static lookup remains available. */
        }
      }
      if (
        token !== runtime.detailRequest ||
        request !== runtime.handbookRequest ||
        profileId !== deps.profile().id
      )
        return;
      reference = deps.currentFlow()?.liveReference || reference;
      restored = {
        ...restored,
        reference,
        referenceName: reference?.origin === 'live' ? undefined : name,
        follow: true,
        liveContext: true,
      };
      flowReference = { origin: 'live' };
    }
    const unboundLookup =
      ['guide', 'search'].includes(runtime.currentDrawer?.type) &&
      runtime.referenceSaveName === undefined &&
      !runtime.referenceSave;
    if (
      (!runtime.currentDrawer ||
        unboundLookup ||
        (sameDrawer && runtime.currentDrawer.referenceName === undefined)) &&
      !flowReference &&
      !restored
    ) {
      const name = deps.defaultReference();
      const request = runtime.handbookRequest;
      const token = ++runtime.detailRequest;
      const profileId = deps.profile().id;
      let reference = null;
      if (name) {
        try {
          reference = await deps.call('saveDetails', name);
        } catch {
          /* The chooser remains usable for static lookup. */
        }
      }
      if (
        token !== runtime.detailRequest ||
        request !== runtime.handbookRequest ||
        deps.profile().id !== profileId
      )
        return;
      restored = { reference, referenceName: name, follow: deps.defaultFollow() };
    }
    if (restored) {
      runtime.referenceSave = restored.reference;
      runtime.referenceSaveName = restored.referenceName;
      runtime.referenceFollow = restored.follow;
    }
    const reference =
      (liveContext ? restored?.reference : flowReference) ||
      (runtime.currentDrawer?.type === 'save'
        ? runtime.currentDrawer.data
        : runtime.currentDrawer?.type?.startsWith('world-')
          ? runtime.worldView.reference
          : runtime.referenceSave);
    const currentReference = liveContext ? deps.currentFlow()?.liveReference || reference : reference;
    if (runtime.currentDrawer?.type === 'save') {
      runtime.referenceSave = reference;
      runtime.referenceSaveName = reference?.name || '';
      runtime.referenceFollow = false;
    }
    recordDrawer(
      {
        type: 'entity-choice',
        id,
        flowReference,
        reference: currentReference,
        referenceName: liveContext ? undefined : (reference?.name ?? runtime.referenceSaveName ?? ''),
        referenceHash: liveContext ? '' : reference?.hash || '',
        follow: liveContext || (flowReference ? false : runtime.referenceFollow),
        liveContext,
        npcLiveKey: liveContext ? deps.currentFlow()?.npcStateKey || '' : '',
      },
      sameDrawer,
    );
    deps.showOverlay(
      `<section class="drawer" role="dialog" aria-modal="true" aria-label="选择同名资料"><div class="drawer-head"><span>选择具体资料</span>${iconButton('close-overlay', 'close', '关闭同名资料')}</div><div class="drawer-body" data-entity-choice-list><h1>${esc(/^(?:place-)?name:/.test(id) ? id.slice(id.indexOf(':') + 1) : '选择地点')}</h1>${rows.map((entry) => `<div class="entity-relation-row">${deps.act(entry.kind === '任务' ? (flowReference ? 'flow-quest' : 'world-quest') : entry.kind === '地点' ? 'world-place' : 'database-detail', esc(entry.name), 'text-btn', entry.id)}<p class="small muted">${esc(deps.entityReferences.choiceSummary(entry, rows, currentReference) || entry.kind)}</p>${entry.description ? `<p class="small">${esc(entry.description.slice(0, 160))}</p>` : ''}</div>`).join('')}</div></section>`,
      true,
      sameDrawer,
      opener,
    );
  }

  function showDetail(id, keep = false, handoffRevealed) {
    const e = deps.entry(id);
    if (!e) return;
    if (typeof handoffRevealed === 'boolean') runtime.revealed = handoffRevealed;
    else if (!keep) runtime.revealed = runtime.state.settings.spoiler === 'details';
    recordDrawer(
      { type: 'guide', id, revealed: runtime.revealed },
      keep || (runtime.currentDrawer?.type === 'guide' && runtime.currentDrawer.id === id),
    );
    runtime.drawerId = id;
    const status = deps.profile().checks[id];
    const html = `<section class="drawer" role="dialog" aria-modal="true" aria-label="${esc(e.title)}详情"><div class="drawer-head"><span class="small muted">江湖索引 / ${e.kind}</span>${iconButton('close-overlay', 'close', '关闭详情')}</div><div class="drawer-body"><div class="tag-row">${pill(e.kind, 'green')}${e.tags.map((t) => pill(t)).join('')}</div><h1>${deps.entityReferences.text(e.title)}</h1><div class="row small muted">${icon('pin')}${deps.entityReferences.text(e.location)}</div><p class="intro">${deps.entityReferences.text(e.hint)}</p>${e.checkpoint ? notice(`核对节点：${e.checkpoint}`) : ''}<div class="detail-block"><h3>详细线索</h3>${runtime.revealed ? `<ol class="steps">${e.steps.map((s) => `<li><span class="step-content">${deps.entityReferences.text(s)}</span></li>`).join('')}</ol>` : `${deps.act('reveal', '展开剧情线索', 'btn soft', id, 'eye')}`}</div>${e.related.length ? `<div class="detail-block"><h3>关联线索</h3>${e.related.map((r) => '<div class="row wrap mb"><span>' + deps.entityReferences.text(deps.entry(r)?.title || r) + '</span>' + deps.act('detail', '查看线索', 'text-btn', r, 'arrow') + '</div>').join('')}</div>` : ''}<details class="detail-block"><summary>资料来源与参考阶段</summary><p class="small">建议阶段：${esc(runtime.catalog.stages[e.stage].title)}</p>${
      e.sourceIds.length
        ? e.sourceIds
            .map((id) => {
              const s = deps.source(id);
              return `<div class="source-row"><div class="row between"><strong>${esc(s.title)}</strong>${iconButton('source', 'external', '在浏览器打开原文', id)}</div><p>${esc(s.author)} · ${esc(s.date)}</p><p>${esc(s.version)}</p></div>`;
            })
            .join('')
        : '<p class="small muted">手札使用建议，由本工具整理。</p>'
    }<p class="small muted mt">精选参考；版本与前置选择可能改变触发条件。</p></details></div><div class="drawer-actions">${e.checklist ? deps.act('check', status === 'done' ? '已完成 · 撤销' : '标记为已完成', 'btn primary', id, 'check') : deps.act('entry-goal', '加入我的目标', 'btn primary', id, 'plus')}${iconButton('favorite', 'star', deps.profile().favorites.includes(id) ? '取消收藏' : '收藏线索', id, `favorite ${deps.profile().favorites.includes(id) ? 'on' : ''}`)}${e.checklist ? deps.act('skip', status === 'skip' ? '恢复待办' : '暂不做', 'btn', id) : ''}</div></section>`;
    deps.showOverlay(html, true);
  }

  async function createEntityPreviewContext(target) {
    if (target.dataset?.action === 'archive-entity') return { reference: null };
    if (
      (target.closest('[data-flow], .duel-page') && deps.currentFlow()?.liveReference) ||
      runtime.currentDrawer?.liveNpcContext ||
      runtime.currentDrawer?.liveContext ||
      runtime.currentDrawer?.flowReference?.origin === 'live' ||
      (runtime.worldView.liveContext &&
        (runtime.route === 'world' || runtime.currentDrawer?.type?.startsWith('world-'))) ||
      (/^(?:npc|skill|quest|place)-/.test(String(target.dataset?.entityId || target.dataset?.id || '')) &&
        followsLiveWorld())
    ) {
      const flow = deps.currentFlow();
      if (flow?.liveReference)
        return {
          reference: flow.liveReference,
          npcProgress: flow.duels?.progress,
          nextSteps: new Map((flow.active || []).map((task) => [task.id, task.steps?.[0]?.nextAction])),
          currentSteps: new Map((flow.active || []).map((task) => [task.id, task.steps?.[0]?.id])),
        };
      if (runtime.currentDrawer?.type === 'entity-choice')
        return { reference: runtime.currentDrawer.reference };
    }
    if (
      target.closest('[data-flow], .duel-page') ||
      (runtime.currentDrawer?.type === 'entity-choice' && runtime.currentDrawer.flowReference)
    ) {
      const flow = deps.currentFlow();
      const identity = target.closest('[data-flow], .duel-page')
        ? flow?.reference
        : runtime.currentDrawer.flowReference;
      let reference = null;
      // Companion snapshots can advance before the main environment's save list.
      // Read the flow's exact identity and still reject a changed hash below.
      if (identity?.name && identity.hash) {
        if (
          runtime.entityPreviewReference?.name !== identity.name ||
          runtime.entityPreviewReference?.hash !== identity.hash
        )
          runtime.entityPreviewReference = await deps.call('saveDetails', identity.name);
        if (runtime.entityPreviewReference?.hash === identity.hash)
          reference = runtime.entityPreviewReference;
      }
      const statuses = new Map(
        (flow?.reference?.name === identity?.name && flow?.reference?.hash === identity?.hash
          ? flow.active || []
          : []
        ).flatMap((task) => [
          [task.id, '进行中'],
          ...(task.progress || []).map((step) => [step.id, step.status]),
          ...(task.steps || []).map((step) => [step.id, '进行中']),
        ]),
      );
      return {
        reference,
        name: identity?.name,
        statuses,
        nextSteps: new Map(
          (flow?.reference?.name === identity?.name && flow?.reference?.hash === identity?.hash
            ? flow.active || []
            : []
          ).map((task) => [task.id, task.steps?.[0]?.nextAction]),
        ),
        currentSteps: new Map(
          (flow?.reference?.name === identity?.name && flow?.reference?.hash === identity?.hash
            ? flow.active || []
            : []
          ).map((task) => [task.id, task.steps?.[0]?.id]),
        ),
      };
    }
    if (runtime.currentDrawer?.type === 'save') return { reference: runtime.currentDrawer.data };
    if (runtime.currentDrawer?.type === 'entity-choice')
      return { reference: runtime.currentDrawer.reference };
    if (runtime.currentDrawer?.type === 'resource-priority') {
      const draft = runtime.resourcePriorityDraft,
        identity = draft?.preview?.referenceIdentity;
      if (!identity?.name || !identity.hash) return { reference: null };
      if (
        runtime.entityPreviewReference?.name !== identity.name ||
        runtime.entityPreviewReference?.hash !== identity.hash
      )
        runtime.entityPreviewReference = await deps.call('saveDetails', identity.name);
      return {
        reference:
          runtime.resourcePriorityDraft === draft &&
          runtime.currentDrawer?.draft === draft &&
          runtime.entityPreviewReference?.hash === identity.hash
            ? runtime.entityPreviewReference
            : null,
      };
    }
    if (['comparison', 'timeline'].includes(runtime.currentDrawer?.type)) return { reference: null };
    if (
      runtime.currentDrawer &&
      !(['guide', 'search'].includes(runtime.currentDrawer.type) && runtime.referenceSaveName === undefined)
    )
      return {
        reference: runtime.currentDrawer.type.startsWith('world-')
          ? runtime.worldView.reference
          : runtime.referenceSave,
      };
    const name = deps.defaultReference();
    const file = runtime.environment.saves.files.find((row) => row.name === name);
    if (!file?.hash) return { reference: null };
    if (runtime.entityPreviewReference?.name !== name || runtime.entityPreviewReference?.hash !== file.hash)
      runtime.entityPreviewReference = await deps.call('saveDetails', name);
    return {
      reference:
        deps.defaultReference() === name && runtime.entityPreviewReference?.hash === file.hash
          ? runtime.entityPreviewReference
          : null,
    };
  }

  return {
    rememberDrawer,
    handbookPresentation,
    restoreHandbookPresentation,
    handbookReadingContext,
    receiveHandbookContext,
    openHandbookDetail,
    followsLiveWorld,
    loadWorldReference,
    showFlowWorldDetail,
    showWorldDetail,
    showDatabaseDetail,
    showEntityChoice,
    showDetail,
    createEntityPreviewContext,
  };
}
