export function createRendererState({ compact = false } = {}) {
  return {
    // Session and navigation
    compact,
    catalog: undefined,
    gameIndex: undefined,
    state: undefined,
    environment: undefined,
    version: undefined,
    route: 'home',
    filter: 'current',
    kind: '全部',
    query: '',
    drawerId: null,
    revealed: false,
    lastFocus: null,
    composing: false,

    // Reading, drawers and live references
    selectedSave: null,
    referenceSaveName: undefined,
    referenceSave: null,
    referenceFollow: undefined,
    detailRequest: 0,
    handbookRequest: 0,
    handbookSuspended: false,
    currentDrawer: null,
    drawerHistory: [],
    databaseKind: '物品',
    databaseType: '全部',
    databasePage: 0,
    databaseId: null,
    npcProgressView: { tab: 'remaining', query: '', page: 0 },
    placeMapScopes: new Map(),
    worldView: {
      kind: 'quests',
      query: '',
      status: 'all',
      roots: true,
      page: 0,
      referenceName: undefined,
      reference: null,
    },
    worldRequest: 0,
    entityPreviewReference: null,
    detailFolds: { scope: '', values: new Map() },
    comparisonState: null,
    searchSuggestions: [],
    searchSuggestionIndex: -1,
    lastSearchQuery: '',
    searchResultMarkup: new WeakMap(),

    // Refresh, planning and companion windows
    refreshRequest: 0,
    refreshReadingsPending: false,
    mutationQueue: Promise.resolve(),
    materialView: { query: '', referenceName: undefined, result: null, onlyMissing: false },
    materialRequest: 0,
    recipeDiscoveryView: {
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
    },
    recipeDiscoveryRequest: 0,
    recipeDiscoveryTimer: undefined,
    recipeDiscoveryNeedsRefresh: false,
    companionData: null,
    companionMode: 'expanded',
    companionVisible: true,
    companionRequest: 0,
    companionTuckedScroll: 0,
    companionMaterialFolds: { profileId: null, values: new Map() },
    compactUndo: null,
    readingScaleQueue: Promise.resolve(),
    readingWheelAt: 0,
    escapeCollapse: false,

    // Journey and personal intent editors
    journeyView: { query: '', place: '', completed: false },
    journeyDraft: null,
    journeyTrashView: { open: false, query: '', page: 1 },
    journeyTrashConfirmation: null,
    itineraryClearConfirmation: null,
    historicalJourneyTrashViews: new Map(),
    itineraryFormDrafts: new Map(),
    itineraryIntentEditors: new Map(),
    pendingIntentDrafts: new Map(),
    intentDraftVersions: new Map(),
    intentDraftSaved: new Map(),
    activeIntentEditor: null,
    intentDraftQueue: Promise.resolve(),
    writingIntentDraftId: null,
    intentDraftTimer: undefined,
    intentDraftConfirmation: null,
    craftPlanDraft: null,
    resourcePriorityDraft: null,
    resourcePriorityRequest: 0,
    craftCompletionDraft: null,

    // Journal and notes
    journalView: { query: '', from: '', to: '', kind: '', tag: '', page: 1 },
    journalRemoveDraft: null,
    journalTrashConfirmation: null,
    journalRevisionConfirmation: null,
    historyJournalView: { query: '', from: '', to: '', kind: '', tag: '', page: 1 },
    pendingJournalDrafts: new Map(),
    journalDraftVersions: new Map(),
    journalDraftSaved: new Map(),
    journalDraftQueue: Promise.resolve(),
    journalDraftTimer: undefined,
    writingJournalDraftId: null,
    drafts: new Map(),
    noteVersions: new Map(),
    pendingNoteClears: new Map(),
    noteSaves: new Map(),
    noteTimer: undefined,
    noteRestoreConfirmation: null,

    // Timeline, backups and window lifecycle
    timelineView: { query: '', kind: 'all', page: 0 },
    timelineLoadInFlight: false,
    submittingNodes: new Set(),
    refreshingTimelineNodes: new Set(),
    pendingNodeDrafts: new Map(),
    pendingNodeDraftBases: new Map(),
    pendingNodeDraftOwners: new Map(),
    nodeDraftQueue: Promise.resolve(),
    shortcutDrafts: {},
    backupView: { query: '', kind: 'all', from: '', to: '', page: 0, selected: [] },
    historyBackupView: { query: '', kind: 'all', from: '', to: '', page: 0 },
    backupRenameDraft: null,
    backupPreviewRequest: 0,
    backupRestorePending: false,
    protectionView: {
      archives: [],
      retainedUnverifiedArchives: [],
      omittedArchives: [],
      loaded: false,
      history: null,
      archivePage: 0,
      nodePage: 0,
      backupId: '',
      busy: false,
      label: '',
      error: '',
    },
    protectionRequest: 0,
    protectionExportRequest: 0,
    startingAssistance: false,
    assistanceError: '',
    quitIntent: false,
  };
}

const paths = {
  home: 'M3 10 12 3l9 7M5 9v11h5v-6h4v6h5V9',
  scroll:
    'M7 3h12v15a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-2h12v2a3 3 0 0 0 3 3M7 3a3 3 0 0 0-3 3v3h6V6a3 3 0 0 0-3-3M10 8h5m-5 4h5',
  book: 'M12 5v16M3 4c3-1 6-1 9 1 3-2 6-2 9-1v15c-3-1-6-1-9 1-3-2-6-2-9-1Z',
  bag: 'M7 7h10l3 13H4ZM9 7V5a3 3 0 0 1 6 0v2M9 12h6',
  archive: 'M3 4h18v4H3ZM5 8v12h14V8M10 12h4',
  settings: 'm9 3-1 3-3 1-2 3 2 2v3l3 2 1 4h6l1-4 3-2v-3l2-2-2-3-3-1-1-3ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  map: 'm3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16M15 5v16',
  duel: 'M3 3h3l11 11-3 3L3 6ZM21 3h-3l-5 5m-5 5-5 5m0-4 7 7m4-7 7 7m-3-3 3 3',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  reset: 'M4 9V4h5M4 4l5 5M20 15v5h-5m5 0-5-5M15 4h5v5M9 20H4v-5',
  tuck: 'M20 4v16M5 6l6 6-6 6',
  search: 'm21 21-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  star: 'm12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.3-5.7-3-5.7 3 1.1-6.3-4.6-4.5 6.4-.9Z',
  check: 'm5 12 4 4L19 6',
  plus: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M6 18 18 6',
  arrow: 'M5 12h14m-5-5 5 5-5 5',
  chevron: 'm9 5 7 7-7 7',
  leaf: 'M20 3C8 2 2 7 5 15c4 8 15 2 15-12ZM4 21 15 10',
  pin: 'm9 3 6 0-1 5 4 4v2h-5v7l-2-2v-5H6v-2l4-4Z',
  external: 'M14 3h7v7m0-7L11 13M10 3H4v17h17v-7',
  folder: 'M3 5h6l2 3h10v12H3Z',
  clock: 'M12 8v5l3 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  shield: 'm12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6ZM8 12l3 3 5-6',
  info: 'M12 11v6m0-10v.2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  feather: 'm4 20 9-9M5 15C1 4 19 1 21 3c-1 8-8 16-14 14M9 13h6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6',
  refresh: 'M20 7V3l-3 3A8 8 0 1 0 3 15M20 3v6h-6',
  sword: 'm4 20 3-3m-3-3 6 6M7 14 18 3h3v3L10 17',
  game: 'M7 8h10c3 0 5 9 3 11-1 1-3-2-4-3H8c-1 1-3 4-4 3C2 17 4 8 7 8ZM8 11v5m-2-2h4m5-2h.1m2 2h.1',
  minus: 'M5 12h14',
  maximize: 'M5 5h14v14H5Z',
  edit: 'm4 16 12-12 4 4L8 20H4ZM13 7l4 4',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  lock: 'M6 10h12v11H6ZM8 10V6a4 4 0 0 1 8 0v4',
  person: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a8 8 0 0 1 16 0v2',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
};

const icon = (name) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name] || paths.book}"/></svg>`;

const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

const bytes = (n) =>
  n >= 1024 * 1024
    ? `${(n / 1024 / 1024).toFixed(1)} MB`
    : n < 1024
      ? `${n} B`
      : `${Math.round(n / 1024)} KB`;

const when = (t) => {
  const d = new Date(t);
  return Number.isNaN(d.getTime())
    ? '时间未知'
    : d.toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
};

const hours = (n) => `${Math.floor(n / 3600)} 时 ${Math.floor((n % 3600) / 60)} 分`;

const kindIcon = (k) =>
  ({ 队友: 'person', 支线: 'scroll', 武学: 'sword', 装备: 'bag', 玩法: 'leaf' })[k] || 'book';

const iconButton = (action, glyph, title, id = '', cls = '') =>
  `<button class="icon-btn ${cls}" data-action="${action}"${id ? ` data-id="${esc(id)}"` : ''} aria-label="${esc(title)}" title="${esc(title)}">${icon(glyph)}</button>`;

const pill = (label, style = '') => `<span class="pill ${style}">${esc(label)}</span>`;

const empty = (title, description, action = '') =>
  `<div class="empty">${icon('leaf')}<h3>${esc(title)}</h3><p>${esc(description)}</p>${action}</div>`;

const notice = (message, info = false) =>
  `<div class="notice ${info ? 'info' : ''}">${icon('info')}<span>${esc(message)}</span></div>`;

export { icon, esc, bytes, when, hours, kindIcon, iconButton, pill, empty, notice };

export function createRendererPrimitives(entityReferences) {
  const act = (action, label, cls = 'btn', id = '', glyph = '', accessibleLabel = '') =>
    entityReferences.button(action, label, cls, id, glyph, accessibleLabel);
  return { esc, icon, bytes, when, hours, kindIcon, act, iconButton, pill, empty, notice };
}
