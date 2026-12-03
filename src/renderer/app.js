import { createRendererState, createRendererPrimitives, icon, esc } from './controllers/renderer-state.js';
import { createReferenceController } from './controllers/reference-mode.js';
import { createDraftCoordinator } from './controllers/draft-coordinator.js';
import { createHandbookController } from './controllers/handbook-handoff.js';
import { createRefreshController, createRendererCall } from './controllers/refresh-controller.js';
import { createOverlayController } from './controllers/overlay-controller.js';
import { createPageViewsController } from './controllers/page-views.js';
import { createActionDispatcher } from './actions/index.js';
import { createGameImages } from './game-images.js';
import { createQualityText } from './quality.js';
import { createEntityReferences, installEntityPreviews } from './entity-references.js';
import { createAppUpdateViews } from './app-update-views.js';
import { createGiftPicker } from './gift-picker.js';
import { createPlacePicker, placeChoiceLabel } from './place-picker.js';
import { createCompanionViews } from './companion-view.js';
import { createEntityDetailViews } from './entity-detail-views.js';
import { createPlaceMapViews } from './place-map-views.js';
import { createGameViews } from './game-views.js';
import { createDuelViews } from './duel-views.js';
import { createComparisonViews } from './comparison-views.js';
import { createWorldViews } from './world-views.js';
import { createFlowViews } from './flow-views.js';
import { createMaterialViews } from './material-views.js';
import { createSearchHelpViews } from './search-help-views.js';
import { searchFilterFields } from './search-query.js';
import { createBackupViews } from './backup-views.js';
import { createIntentDraftViews } from './intent-draft-views.js';
import { createJourneyTrashViews } from './journey-trash-views.js';
import { createEventJournalViews } from './event-journal-views.js';
import { createProtectionViews } from './protection-views.js';
import { createJourneyViews } from './journey-views.js';
import { createResourcePriorityViews } from './resource-priority-views.js';
import { createRecipeDiscoveryViews } from './recipe-discovery-views.js';
import { createItemUsageViews } from './item-usage-views.js';
import { createTimelineViews } from './timeline-views.js';

const api = window.journal;
const root = document.querySelector('#app');
const overlay = document.querySelector('#overlay');
const runtime = createRendererState({ compact: new URLSearchParams(location.search).has('compact') });
const deps = {
  api,
  root,
  overlay,
  doc: document,
  win: window,
  CSS,
  FormData,
  TextEncoder,
  crypto,
  structuredClone,
  setTimeout,
  clearTimeout,
};

// Controllers resolve their peers when an event or a view requests them.
deps.call = createRendererCall(runtime, deps);
Object.assign(
  deps,
  createReferenceController(runtime, deps),
  createDraftCoordinator(runtime, deps),
  createHandbookController(runtime, deps),
  createRefreshController(runtime, deps),
  createOverlayController(runtime, deps),
  createPageViewsController(runtime, deps),
);

const gameImages = createGameImages({ index: () => runtime.gameIndex, icon, esc });
const picture = gameImages.picture;
const qualityText = createQualityText({ index: () => runtime.gameIndex, esc });
const entityReferences = createEntityReferences({
  index: () => runtime.gameIndex,
  esc,
  picture,
  icon,
  qualityText,
});
const { act, bytes, hours, when, iconButton, pill, empty, notice } =
  createRendererPrimitives(entityReferences);
const appUpdateViews = createAppUpdateViews({ esc, act, bytes });
const giftPicker = createGiftPicker({ esc, act, picture, qualityText });
const placePicker = createPlacePicker({ esc, act });
const companionViews = createCompanionViews({
  esc,
  icon,
  act,
  iconButton,
  picture,
  qualityText,
  index: () => runtime.gameIndex,
  updateBadge: () => appUpdateViews.badge(runtime.environment?.updates),
});
const entityDetailViews = createEntityDetailViews({
  esc,
  act,
  pill,
  richText: entityReferences.text,
  guide: () => deps.currentFlow()?.guide || [],
});
const placeMapViews = createPlaceMapViews({ esc, icon });
const gameViews = createGameViews({
  guide: () => deps.currentFlow()?.guide || [],
  esc,
  icon,
  act,
  pill,
  empty,
  notice,
  bytes,
  when,
  hours,
  iconButton,
  picture,
  qualityText,
  richText: entityReferences.text,
  variantSummary: entityReferences.variantSummary,
  placeMap: (index, id, options) => placeMapViews.render(index, id, { compact: runtime.compact, ...options }),
  personRelations: (index, person, reference) => entityDetailViews.person(index, person, reference),
});
const duelViews = createDuelViews({
  esc,
  act,
  pill,
  richText: (value) => entityReferences.text(value, 'flow-quest'),
});
const comparisonViews = createComparisonViews({
  getIndex: () => runtime.gameIndex,
  esc,
  icon,
  act,
  pill,
  notice,
  when,
  hours,
  iconButton,
  picture,
});
const worldViews = createWorldViews({
  guide: () => deps.currentFlow()?.guide || [],
  placeMap: (index, id, options = {}) =>
    placeMapViews.render(index, id, {
      compact: runtime.compact,
      scope: runtime.placeMapScopes.get(id) || 'region',
      ...options,
    }),
  esc,
  act,
  pill,
  notice,
  icon,
  iconButton,
  when,
  empty,
  picture,
  richText: entityReferences.text,
  objectiveText: (value, targets) => entityReferences.text(value, 'world-quest', targets),
  variantSummary: entityReferences.variantSummary,
  taskRelations: (index, quest, reference) => entityDetailViews.task(index, quest, reference),
});
const flowViews = createFlowViews({
  index: () => runtime.gameIndex,
  esc,
  act,
  icon,
  pill,
  when,
  richText: (value, targets) => entityReferences.text(value, 'flow-quest', targets),
});
const entityPreviews = installEntityPreviews({
  document,
  window,
  references: entityReferences,
  context: deps.createEntityPreviewContext,
});
const materialViews = createMaterialViews({
  esc,
  act,
  pill,
  notice,
  icon,
  iconButton,
  when,
  empty,
  richText: (value) => entityReferences.text(value),
});
const searchHelpViews = createSearchHelpViews({ esc, fields: searchFilterFields });
const backupViews = createBackupViews({ esc, act, pill, icon, iconButton, empty, when, bytes });
const intentDraftViews = createIntentDraftViews({ esc, act, when, placeLabel: placeChoiceLabel });
const journeyTrashViews = createJourneyTrashViews({ esc, act, when, placeLabel: placeChoiceLabel });
const eventJournalViews = createEventJournalViews({
  esc,
  act,
  pill,
  icon,
  notice,
  empty,
  when,
  getIndex: () => deps.journalIndex(),
});
const protectionViews = createProtectionViews({
  placeLabel: placeChoiceLabel,
  getIndex: () => runtime.gameIndex,
  backupViews,
  historyBackupView: runtime.historyBackupView,
  draftHistory: (p) => intentDraftViews.panel(p.intentDrafts || [], runtime.gameIndex, true, p.id, p),
  journeyTrashHistory: (p) =>
    p.journeyTrash?.length
      ? journeyTrashViews.panel(
          p,
          deps.journalIndex(),
          runtime.historicalJourneyTrashViews.get(p.id) || {},
          true,
        )
      : '',
  journalPage: (p, v) =>
    runtime.historyJournalView.revisions
      ? eventJournalViews.revisions(p, { ...runtime.historyJournalView, readOnly: true })
      : runtime.historyJournalView.trash
        ? eventJournalViews.trash(p, { ...runtime.historyJournalView, readOnly: true }, deps.journalIndex())
        : eventJournalViews.drafts(p.journalDrafts || [], true) +
          eventJournalViews.page(p, { ...runtime.historyJournalView, readOnly: true }, deps.journalIndex()),
  esc,
  act,
  pill,
  iconButton,
  notice,
  empty,
  when,
  bytes,
  hours,
  name: deps.protectionEntityName,
});
const journeyViews = createJourneyViews({
  richText: (value) => entityReferences.text(value),
  esc,
  act,
  pill,
  icon,
  notice,
  empty,
  when,
  draftValue: deps.itineraryDraftValue,
});
const resourcePriorityViews = createResourcePriorityViews({
  esc,
  act,
  notice,
  when,
  getIndex: () => runtime.gameIndex,
});
const recipeDiscoveryViews = createRecipeDiscoveryViews({ esc, act, pill, notice, empty, when });
const itemUsageViews = createItemUsageViews({
  esc,
  act,
  when,
  richText: (value) => entityReferences.text(value),
});
const timelineViews = createTimelineViews({
  getIndex: () => runtime.gameIndex,
  esc,
  icon,
  act,
  pill,
  notice,
  hours,
  bytes,
  iconButton,
  qualityText,
});

Object.assign(deps, {
  picture,
  qualityText,
  entityReferences,
  act,
  appUpdateViews,
  giftPicker,
  placePicker,
  companionViews,
  placeMapViews,
  gameViews,
  duelViews,
  comparisonViews,
  worldViews,
  flowViews,
  entityPreviews,
  materialViews,
  searchHelpViews,
  backupViews,
  intentDraftViews,
  journeyTrashViews,
  eventJournalViews,
  protectionViews,
  journeyViews,
  resourcePriorityViews,
  recipeDiscoveryViews,
  itemUsageViews,
  timelineViews,
});
Object.assign(deps, createActionDispatcher(runtime, deps));

document.addEventListener(
  'error',
  (event) => {
    if (event.target instanceof HTMLImageElement && event.target.classList.contains('game-image')) {
      event.target.closest('.game-picture')?.classList.add('image-unavailable');
    }
  },
  true,
);
document.addEventListener('submit', deps.handleSubmit);
document.addEventListener('click', deps.handleClick);
document.addEventListener('input', deps.handlePageInput);
document.addEventListener('compositionstart', () => {
  runtime.composing = true;
});
document.addEventListener('compositionend', deps.handleCompositionEnd);
document.addEventListener('change', deps.handlePageChange);
document.addEventListener('keydown', deps.handleKeyDown);
document.addEventListener('wheel', deps.handleReadingWheel, { passive: false });
document.addEventListener('keyup', deps.handleKeyUp);
window.addEventListener('beforeunload', deps.handleBeforeUnload);

async function bootstrap() {
  try {
    const boot = await deps.call('bootstrap');
    ({
      catalog: runtime.catalog,
      gameIndex: runtime.gameIndex,
      state: runtime.state,
      environment: runtime.environment,
      version: runtime.version,
    } = boot);
    if (runtime.compact) {
      api.onCompanion((value) => {
        runtime.companionVisible = value.visible;
        document.body.classList.toggle('tucked-left', (value.edge || value.dockSide) === 'left');
        if (runtime.companionMode === value.mode) return;
        const wasTucked = runtime.companionMode === 'tucked';
        if (value.mode === 'tucked') {
          entityPreviews.close();
          document.body.classList.add('tucked');
          document.body.insertAdjacentHTML('beforeend', companionViews.edge());
          runtime.companionMode = value.mode;
          return;
        }
        runtime.companionMode = value.mode;
        if (wasTucked) {
          document.body.classList.remove('tucked');
          document.querySelector('#companion-edge')?.remove();
          const body = root.querySelector('.compact-body');
          if (body) body.scrollTop = runtime.companionTuckedScroll;
        }
        if (runtime.handbookSuspended && runtime.companionMode === 'expanded') {
          runtime.handbookSuspended = false;
          document.body.classList.remove('handbook-away');
          document.querySelector('#handbook-hint')?.remove();
          if (runtime.currentDrawer?.type === 'timeline')
            deps
              .reloadTimelineDrawer()
              .catch((error) => deps.toast('未能重新读取节点：' + error.message, true));
          deps.render(true);
          const body = root.querySelector('.compact-body');
          if (body) body.scrollTop = runtime.companionTuckedScroll;
          deps.refreshCompanion().catch(() => {});
          return;
        }
        if (runtime.companionMode === 'hint' && !runtime.handbookSuspended) deps.closeOverlay();
        deps.render(true);
        if (runtime.companionMode === 'expanded') deps.refreshCompanion().catch(() => {});
      });
      runtime.companionData = await deps.call('companionSnapshot');
      runtime.companionMode = runtime.companionData.mode;
    }
    deps.render();
    api.onGuidance?.((value) => {
      if (value.profileId !== runtime.state.activeProfileId) return;
      if (runtime.compact) deps.refreshCompanion().catch(() => {});
      else deps.refresh(true).catch(() => {});
    });
    if (runtime.environment.warning) deps.toast(runtime.environment.warning, true);
    api.onState(deps.handleStateChanged);
    api.onEvent(deps.handleEnvironmentEvent);
    api.onQuitRequested(deps.handleQuitRequested);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) deps.refresh().catch((e) => deps.toast(e.message, true));
    });
    api.onAction(async ({ action, context }) => {
      if (action === 'handbook') {
        try {
          await deps.receiveHandbookContext(context);
        } catch (error) {
          deps.toast('未能接续随行阅读：' + error.message, true);
        }
        return;
      }
      if (action === 'hide') {
        await deps.handleWindowHide();
        return;
      }
      deps.closeOverlay();
      runtime.route = 'saves';
      try {
        await deps.refresh();
        if (action === 'return') {
          const id = runtime.environment.timeline.returnRecord?.id;
          if (!id) {
            deps.toast('尚无读档前进度');
            return;
          }
          const result = await deps.call('timelineInspect', id);
          deps.rememberDrawer({ type: 'timeline', data: result });
          deps.showOverlay(timelineViews.preview(result), true);
        }
      } catch (e) {
        deps.toast(e.message, true);
      }
    });
    setInterval(() => {
      if (runtime.compact && runtime.companionVisible) deps.refreshCompanion().catch(() => {});
      if (!document.hidden)
        deps
          .call('health')
          .then(deps.updateHealth)
          .catch(() => {});
      if (
        [
          'home',
          'checklist',
          'duels',
          'saves',
          'world',
          'materials',
          'database',
          'journey',
          'recipe-discovery',
        ].includes(runtime.route) &&
        // Opened references need hash synchronization even after their drawer closes.
        (!runtime.compact ||
          runtime.route !== 'home' ||
          runtime.worldView.referenceName !== undefined ||
          runtime.referenceSaveName !== undefined) &&
        !document.hidden &&
        (runtime.currentDrawer || !document.activeElement?.matches('select,input,textarea'))
      )
        deps.refresh(true).catch(() => {});
    }, 5000);
    await deps.call('ready');
  } catch (e) {
    root.innerHTML = `<div class="loading"><span class="seal">逸</span><h1>手札暂时无法打开</h1><p>${esc(e.message)}</p><p class="small muted">请关闭后重新打开；已有记录保存在本机数据目录。</p></div>`;
  }
}

await bootstrap();
