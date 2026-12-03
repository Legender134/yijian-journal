import { createRendererState } from '../src/renderer/controllers/renderer-state.js';
import { createReferenceController } from '../src/renderer/controllers/reference-mode.js';
import { createDraftCoordinator } from '../src/renderer/controllers/draft-coordinator.js';
import { createHandbookController } from '../src/renderer/controllers/handbook-handoff.js';
import { createRefreshController, createRendererCall } from '../src/renderer/controllers/refresh-controller.js';
import { createOverlayController } from '../src/renderer/controllers/overlay-controller.js';
import { createPageViewsController } from '../src/renderer/controllers/page-views.js';
import { createActionDispatcher } from '../src/renderer/actions/index.js';

export function createRendererFixture(initialState = {}, overrides = {}) {
  const runtime = Object.assign(createRendererState(), initialState);
  const deps = { ...overrides };
  deps.call ??= createRendererCall(runtime, deps);
  Object.assign(
    deps,
    createReferenceController(runtime, deps),
    createDraftCoordinator(runtime, deps),
    createHandbookController(runtime, deps),
    createRefreshController(runtime, deps),
    createOverlayController(runtime, deps),
    createPageViewsController(runtime, deps),
    overrides,
  );
  return Object.assign(deps, createActionDispatcher(runtime, deps), { runtime });
}
