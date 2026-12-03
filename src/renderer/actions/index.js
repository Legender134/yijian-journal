import { createJournalActions } from './journal-actions.js';
import { createJourneyActions } from './journey-actions.js';
import { createSavesProtectionActions } from './saves-protection-actions.js';
import { createTimelineBridgeActions } from './timeline-bridge-actions.js';
import { createCodexNavigationActions } from './codex-navigation-actions.js';
import { compileSearch } from '../search-query.js';
import { readIntentValues } from '../intent-draft-views.js';

export function createActionDispatcher(runtime, deps = {}) {
  const { doc, overlay } = deps;

  const actions = new Map();
  const actionDeps = { ...deps, handle };
  for (const createActions of [
    createJournalActions,
    createJourneyActions,
    createSavesProtectionActions,
    createTimelineBridgeActions,
    createCodexNavigationActions,
  ]) {
    for (const [name, handler] of createActions(runtime, actionDeps)) {
      if (actions.has(name)) throw new Error('Duplicate renderer action: ' + name);
      actions.set(name, handler);
    }
  }

  async function handle(action, id, target, navigationFocused = false) {
    let readingRequest;
    if (
      [
        'navigate',
        'search',
        'updates',
        'detail',
        'help',
        'database-detail',
        'archive-entity',
        'entity-choice',
        'world-person',
        'world-quest',
        'flow-quest',
        'world-place',
        'save-detail',
        'save-slot',
        'save-quest-jump',
        'timeline-preview',
        'backup-preview',
        'compare-open',
        'drawer-back',
        'close-overlay',
      ].includes(action)
    )
      readingRequest = ++runtime.handbookRequest;
    if (
      runtime.currentDrawer?.type === 'search' &&
      target?.classList.contains('search-result') &&
      runtime.lastSearchQuery.trim()
    ) {
      compileSearch(runtime.lastSearchQuery);
      await deps.mutation({ type: 'search-remember', query: runtime.lastSearchQuery.trim() });
    }
    if (readingRequest !== undefined && readingRequest !== runtime.handbookRequest) return;
    if (
      !runtime.currentDrawer &&
      target?.closest('.modal') &&
      ['database-detail', 'world-quest', 'world-place', 'entity-choice', 'archive-entity'].includes(action)
    ) {
      deps.captureIntentDrafts();
      const content = overlay.firstChild.cloneNode(true);
      const openerPosition = [...overlay.firstChild.querySelectorAll('[data-action]')].indexOf(target);
      const opener = content.querySelectorAll('[data-action]')[openerPosition];
      if (opener && target.getAttribute('aria-busy') === 'true') {
        // The click dispatcher locks this one link until navigation finishes.
        // Its return copy must remain usable without enabling other controls.
        opener.disabled = false;
        opener.removeAttribute('aria-busy');
      }
      runtime.currentDrawer = {
        type: 'entity-modal',
        profileId: deps.profile().id,
        content,
        editor: runtime.activeIntentEditor,
        values: runtime.activeIntentEditor
          ? readIntentValues(runtime.activeIntentEditor.kind, overlay)
          : null,
        craftPlanDraft: runtime.craftPlanDraft,
        journeyDraft: runtime.journeyDraft,
        bodyScroll: overlay.querySelector('.journey-intent-body')?.scrollTop || 0,
        scroll: overlay.querySelector('.modal')?.scrollTop || 0,
        opener: { action: target.dataset.action, id: target.dataset.id },
      };
    }
    const handler = actions.get(action);
    if (handler) return handler({ action, id, target, navigationFocused, readingRequest });
  }

  async function handleSubmit(event) {
    if (
      !['journal-entry-form', 'journal-filter-form', 'historical-journal-filter-form'].includes(
        event.target.id,
      )
    )
      return;
    event.preventDefault();
    try {
      await handle(
        event.target.id === 'journal-entry-form'
          ? 'journal-entry-save'
          : event.target.id === 'historical-journal-filter-form'
            ? 'historical-journal-filter'
            : 'journal-filter',
      );
    } catch (e) {
      deps.toast(e.message, true);
    }
  }

  async function handleClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target) {
      if (event.target.dataset.backdrop) deps.dismissOverlay();
      return;
    }
    if (target.disabled) return;
    const navigationFocused =
      doc.activeElement === target &&
      target.matches('.sidebar-nav .nav-btn, .companion-tabs [data-action="navigate"]');
    const action = target.dataset.action,
      id = target.dataset.id;
    if (runtime.currentDrawer?.type === 'search' && target.classList.contains('search-result'))
      runtime.currentDrawer.selection = { action, id };
    // Disabling an async navigation button blurs it. Remember its identity first.
    if (
      ['database', 'world-quest', 'world-place', 'resource-priority'].includes(runtime.currentDrawer?.type) &&
      target.dataset.entityId &&
      overlay.querySelector('.drawer-body, .resource-priority-modal')?.contains(target)
    ) {
      runtime.currentDrawer.referenceFocus = {
        action,
        id: target.dataset.entityId,
        occurrence: [
          ...overlay.querySelectorAll(
            '.drawer-body [data-entity-id], .resource-priority-modal [data-entity-id]',
          ),
        ]
          .filter((el) => el.dataset.action === action && el.dataset.entityId === target.dataset.entityId)
          .indexOf(target),
      };
    }
    const lock = ![
      'detail',
      'search',
      'close-overlay',
      'filter',
      'kind',
      'stage',
      'stage-change',
      'reveal',
      'goal-add',
      'goal-edit',
      'goal-place-edit',
      'profiles',
    ].includes(action);
    if (lock) {
      target.disabled = true;
      target.setAttribute('aria-busy', 'true');
    }
    try {
      await handle(action, id, target, navigationFocused);
    } catch (e) {
      deps.toast(e.message, true);
    } finally {
      target.disabled = false;
      if (lock) target.removeAttribute('aria-busy');
    }
  }

  return { handle, handleClick, handleSubmit };
}
