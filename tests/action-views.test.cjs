'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const act = (action, label, cls, id) =>
  `<button class="${esc(cls)}" data-action="${esc(action)}" data-id="${esc(id)}">${label}</button>`;
const options = { esc, act, pill: esc, icon: esc, when: esc };
const views = import(pathToFileURL(path.join(__dirname, '../src/renderer/flow-views.js')).href).then(
  ({ createFlowViews }) => createFlowViews(options),
);
const current = (materials = []) => ({
  available: true,
  active: [
    {
      id: 'quest-1',
      name: '合成测试任务',
      kind: 'Secondary',
      steps: [
        {
          id: 'quest-2',
          name: '采药步骤',
          nextAction: '把药草交给测试人物',
          description: '查看药草交付条件',
          people: [{ id: 'npc-3', name: '测试人物', role: '交付' }],
          places: [{ id: 'place-4', name: '测试村', evidence: 'description-mention' }],
          targets: {
            people: [{ id: 'npc-3', name: '测试人物', role: '交付' }],
            places: [{ id: 'place-4', name: '测试村', evidence: '任务目标' }],
            purpose: 'turn-in',
          },
          materials,
          requirements: [{ text: '前置待核对', status: 'unknown' }],
        },
      ],
    },
  ],
});
const material = (extra = {}) => ({
  id: 'item-5',
  name: '测试药草',
  required: 5,
  owned: 2,
  missing: 3,
  routes: [{ kind: 'gather', detail: '测试山坡', efficiency: '合成效率：每次 1 件' }],
  ...extra,
});
function detailsWithClass(html, className) {
  return [...html.matchAll(/<details\b([^>]*)>/g)]
    .filter(([, attributes]) =>
      (attributes.match(/\bclass="([^"]*)"/)?.[1] || '').split(/\s+/).includes(className),
    )
    .map((match) => {
      const start = match.index + match[0].length;
      let depth = 1,
        end;
      for (const tag of html.slice(start).matchAll(/<\/?details\b[^>]*>/g)) {
        depth += tag[0].startsWith('</') ? -1 : 1;
        if (!depth) {
          end = start + tag.index;
          break;
        }
      }
      assert.notEqual(end, undefined, `${className} has a matching closing tag`);
      const content = html.slice(start, end);
      const summary = content.match(/^<summary>([\s\S]*?)<\/summary>/);
      assert(summary, `${className} has a summary before its folded content`);
      return { opening: match[0], summary: summary[1], body: content.slice(summary[0].length) };
    });
}

function renderFoldHarness(compact) {
  const fs = require('node:fs'),
    vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  const start = source.indexOf('function captureDetailFolds('),
    end = source.indexOf('function intentDraftBanner(', start);
  const p = { id: 'synthetic-profile', referenceMode: 'latest', saveSlot: '', goals: [] };
  const viewport = { scrollTop: 0, scrollIntoView() {}, setAttribute() {} };
  const root = {
    rows: [],
    contains: () => false,
    querySelector: (selector) =>
      ['.content', '.compact-body', '.sidebar-nav', '.sidebar-nav .nav-btn.active'].includes(selector)
        ? viewport
        : null,
    querySelectorAll(selector) {
      return selector === 'details[data-persist-detail]' ? this.rows : [];
    },
    set innerHTML(html) {
      this.rows = [...html.matchAll(/<details\b([^>]*)>/g)].map(([, attrs]) => ({
        dataset: { persistDetail: attrs.match(/data-persist-detail="([^"]+)"/)[1] },
        open: /\bopen\b/.test(attrs),
      }));
    },
  };
  const context = {
    compact,
    root,
    overlay: { querySelector: () => null },
    catalog: {},
    state: { settings: { savePath: 'synthetic-saves' } },
    profile: () => p,
    route: 'home',
    composing: false,
    handbookSuspended: false,
    companionMode: 'expanded',
    companionMaterialFolds: { profileId: null, values: new Map() },
    detailFolds: { scope: '', values: new Map() },
    document: { activeElement: null },
    entityPreviews: {
      close() {},
      closeWithin() {},
      captureWithin() {},
      restoreWithin() {},
      captureFocusWithin() {},
      restoreFocusWithin() {},
      refreshOutside() {},
    },
    currentFlow: () => ({ decisions: [] }),
    captureIntentDrafts() {},
    syncItineraryIntentEditors() {},
    availableIntentDrafts: () => [],
    availableJournalDrafts: () => [],
    goalDone: () => false,
    headings: {},
    pending: false,
    environment: {},
    appUpdateViews: { badge: () => '' },
  };
  const page = () =>
    '<details data-persist-detail="default-open" open></details>' +
    (context.pending
      ? ''
      : '<details data-persist-detail="task-progress"></details><details data-persist-detail="material"></details>');
  for (const name of [
    'compactPage',
    'homePage',
    'checklistPage',
    'duelsPage',
    'libraryPage',
    'databaseView',
    'worldPage',
    'materialPage',
    'recipeDiscoveryPage',
    'goalsPage',
    'savesPage',
    'settingsPage',
    'archivesPage',
    'journeyPage',
    'journalPage',
  ])
    context[name] = page;
  for (const name of ['navigationView', 'iconButton', 'healthAlert', 'icon', 'act', 'esc'])
    context[name] = () => '';
  vm.createContext(context);
  vm.runInContext(source.slice(start, end) + '\nthis.render = render;', context);
  return {
    context,
    p,
    root,
    render: context.render,
    fold: (key) => root.rows.find((row) => row.dataset.persistDetail === key),
  };
}

test('a newly reached critical choice opens its task group despite an older closed fold, then respects a deliberate close', async () => {
  const { createFlowViews } = await import(
    pathToFileURL(path.join(__dirname, '../src/renderer/flow-views.js')).href
  );
  const roots = [100, 200, 300, 500];
  const quests = roots.flatMap((root) => [
    { id: 'quest-' + root, gameId: root, parentId: 0, name: '任务' + root },
    { id: 'quest-' + (root + 1), gameId: root + 1, parentId: root, name: '普通行动' + root },
    { id: 'quest-' + (root + 2), gameId: root + 2, parentId: root, name: '关键行动' + root },
  ]);
  const index = {
    entries: [],
    world: { quests, people: [], maps: [] },
    codex: {
      quests: Object.fromEntries(
        roots.flatMap((root) => [
          [
            root + 1,
            {
              choices: [
                { text: '继续', actions: [{ type: 'CMoney', id: 1, value: 100 }] },
                { text: '稍后', actions: [] },
              ],
            },
          ],
          [
            root + 2,
            {
              choices: [
                { text: '放弃', actions: [{ type: 'CQuestStep', id: root + 2, value: 2 }] },
                { text: '稍后', actions: [] },
              ],
            },
          ],
        ]),
      ),
      hiddenSteps: {},
    },
  };
  const view = createFlowViews({ ...options, index: () => index });
  const task = (root, critical = false) => ({
    id: 'quest-' + root,
    gameId: root,
    rootState: 1,
    name: '任务' + root,
    steps: [
      {
        id: 'quest-' + (root + (critical ? 2 : 1)),
        choiceStepId: root + (critical ? 2 : 1),
        name: '当前行动',
        nextAction: '与测试人物交谈',
        targets: { people: [], places: [] },
      },
    ],
  });
  for (const [compact, ids, changed, prefix] of [
    [true, [100], 100, 'flow-task-peek-'],
    [true, [100, 200, 500], 500, 'compact-other-active'],
    [false, [100, 200, 300, 500], 500, 'main-other-active'],
  ]) {
    let flow = {
      available: true,
      active: ids.map((id) => task(id)),
      decisions: [{ id: 'curated-front', name: '先做当前目标', warning: '当前建议', choices: [] }],
    };
    const harness = renderFoldHarness(compact);
    harness.context.currentFlow = () => flow;
    harness.context[compact ? 'compactPage' : 'homePage'] = () => view.panel(flow, { compact });
    harness.render();
    const find = () => harness.root.rows.find((row) => row.dataset.persistDetail.startsWith(prefix));
    const previousKey = find().dataset.persistDetail;
    find().open = false;
    flow = { ...flow, active: ids.map((id) => task(id, id === changed)) };
    harness.render(true);
    assert.notEqual(find().dataset.persistDetail, previousKey);
    assert.equal(find().open, true, 'a different new consequence cannot inherit an old closed group');
    find().open = false;
    harness.render(true);
    assert.equal(find().open, false, 'the same already-read consequence is not repeatedly forced open');
  }
});

test('repeated shipped guide entries keep independent stable folds in risks, advice, opportunities and the full index', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const view = await views;
  for (const compact of [false, true]) {
    for (const quest of [5200, 14073, 20000]) {
      const flow = flowSnapshot(
        { id: 'synthetic', referenceMode: 'slot', saveSlot: '2.sav' },
        {
          name: '2.sav',
          hash: 'a'.repeat(64),
          metadata: {
            trackingMainQuest: quest,
            trackingQuest: quest,
            quests: [{ id: quest, step: 1 }],
            inventory: [],
          },
        },
      );
      const html = view.panel(flow, { compact });
      const keys = [...html.matchAll(/data-persist-detail="([^"]+)"/g)].map((match) => match[1]);
      assert.equal(
        new Set(keys).size,
        keys.length,
        `unique keys for ${compact ? 'companion' : 'main'} quest ${quest}`,
      );
      const harness = renderFoldHarness(compact);
      harness.context[compact ? 'compactPage' : 'homePage'] = () => html;
      harness.render();
      const displayed = harness.root.rows.filter((row) =>
        /^flow-rule-(risk|advice|opportunity)-/.test(row.dataset.persistDetail),
      );
      if (quest === 5200)
        assert(displayed.length > 0, 'early-game rules appear both in context and the full guide');
      for (const row of displayed) row.open = true;
      harness.render(true);
      for (const row of displayed) assert.equal(harness.fold(row.dataset.persistDetail).open, true);
      assert(
        harness.root.rows
          .filter((row) => row.dataset.persistDetail.startsWith('flow-rule-offline-'))
          .every((row) => !row.open),
        'a closed full-index copy cannot overwrite the open contextual copy',
      );
    }
  }
});

for (const compact of [false, true]) {
  const mode = compact ? 'compact' : 'main';
  test(`${mode} render retains open and closed disclosures through pending save data`, () => {
    const harness = renderFoldHarness(compact);
    const { context, render, fold } = harness;
    render();
    fold('task-progress').open = true;
    fold('material').open = true;
    fold('default-open').open = false;
    context.pending = true;
    render(true);
    assert.equal(fold('task-progress'), undefined);
    assert.equal(fold('default-open').open, false);
    context.pending = false;
    render(true);
    assert.equal(fold('task-progress').open, true);
    assert.equal(fold('material').open, true);
    assert.equal(fold('default-open').open, false);
    fold('task-progress').open = false;
    context.pending = true;
    render(true);
    context.pending = false;
    render(true);
    assert.equal(fold('task-progress').open, false, 'a later user close replaces the cached open state');
    render(false);
    assert.equal(fold('material').open, false, 'explicit navigation starts with the page defaults');
    assert.equal(fold('default-open').open, true);
  });

  test(`${mode} render does not carry folds into a different reading context`, () => {
    const changes = [
      ({ p }) => {
        p.id = 'other-profile';
      },
      ({ context }) => {
        context.route = 'checklist';
      },
      ({ p }) => {
        p.referenceMode = 'slot';
      },
      ({ p }) => {
        p.saveSlot = '2.sav';
      },
      ({ context }) => {
        context.state.settings.savePath = 'other-synthetic-saves';
      },
    ];
    for (const change of changes) {
      const harness = renderFoldHarness(compact);
      harness.render();
      harness.fold('task-progress').open = true;
      harness.render(true);
      change(harness);
      harness.render(true);
      assert.equal(harness.fold('task-progress').open, false);
    }
  });
}

test('a pending choice shows conditional material stock and sources without declaring the branch active', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const view = await views;
  for (const owned of [0, 3, 9, null]) {
    const flow = flowSnapshot(
      { id: 'synthetic', referenceMode: 'latest' },
      {
        name: '1.sav',
        hash: 'a'.repeat(64),
        metadata: {
          quests: [11002, 11005].map((id) => ({ id, step: 1 })),
          ...(owned === null ? {} : { inventory: [{ id: 10201, count: owned }] }),
          trackingQuest: 11005,
        },
      },
    );
    assert.equal(flow.active[0].steps[0].materials.length, 0);
    assert.equal(flow.sharedMaterials.length, 0);
    const requirement = flow.decisions[0].recommendation.materials[0];
    assert.equal(requirement.required, 4);
    assert.equal(requirement.owned, owned);
    assert.equal(requirement.missing, owned === null ? null : Math.max(0, 4 - owned));
    for (const html of [view.panel(flow, { compact: true }), view.taskMaterials(flow)]) {
      assert.match(html, /仅选重锻时备料/);
      assert.match(html, /flow-source-brief|flow-material-details/);
      assert.match(html, owned === null ? /库存未读取/ : new RegExp(`需 4 · 持有 ${owned}`));
    }
    const compact = view.panel(flow, { compact: true });
    const visible = compact.split('<details')[0];
    assert.match(visible, /flow-recommended-action">樵夫：推荐重锻旧斧/);
    assert.match(visible, /铁矿石.*需 4.*后山山洞附近采集 → 村西铁匠/s);
    assert.doesNotMatch(visible, /flow-choice-location|为什么：|取舍：/);
    assert.equal(
      detailsWithClass(compact.slice(0, compact.indexOf('</aside>')), 'flow-material-details').length,
      0,
    );
    const [details] = detailsWithClass(compact, 'flow-choice-details');
    assert.doesNotMatch(details.opening, /\bopen(?:\s|=|>)/);
    assert.match(details.body, /flow-choice-location.*梧桐村.*铁匠/s);
    assert.doesNotMatch(details.body, /需 4 · 持有|仅选重锻时备料/);
    assert.match(details.body, /未计入当前任务合计.*data-flow-choice-acquisition/s);
    assert.equal((compact.slice(0, compact.indexOf('</aside>')).match(/仅选重锻时备料/g) || []).length, 1);
  }
  for (const branch of [11007, 11010]) {
    const flow = flowSnapshot(
      { id: 'synthetic', referenceMode: 'latest' },
      {
        name: '1.sav',
        metadata: {
          inventory: [{ id: 10201, count: 3 }],
          quests: [
            { id: 11002, step: 1 },
            { id: 11005, step: 4 },
            { id: branch, step: 1 },
          ],
        },
      },
    );
    assert.equal(flow.decisions.length, 0);
    assert.doesNotMatch(view.taskMaterials(flow), /仅选重锻时备料/);
    assert.equal(flow.active[0].steps[0].materials.length, branch === 11010 ? 1 : 0);
  }
});

test('shared task inventory is counted once in companion materials and action summaries', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const view = await views;
  for (const owned of [1, 2]) {
    const flow = flowSnapshot(
      { id: 'synthetic', referenceMode: 'latest' },
      {
        name: '1.sav',
        hash: 'a'.repeat(64),
        modifiedAt: '2026-10-13T00:00:00Z',
        metadata: {
          quests: [11052, 11054, 11077, 11078].map((id) => ({ id, step: 1 })),
          inventory: [{ id: 10262, count: owned }],
          trackingQuest: 11054,
        },
      },
    );
    const materials = view.taskMaterials(flow);
    assert.match(materials, new RegExp(`合计需 2 · 持有 ${owned} · 还差 ${2 - owned}`));
    const cards = [
      ...materials.matchAll(/<div class="flow-material"><div class="row between">[\s\S]*?<\/span><\/div>/g),
    ]
      .map((match) => match[0])
      .filter((card) => card.includes('item-10262'));
    assert.equal(cards.length, 2);
    assert(cards.every((card) => card.includes(owned === 1 ? '多任务合计缺 1' : '需 1 · 持有 2')));
    const compact = view.panel(flow, { compact: true });
    assert.match(compact, owned === 1 ? /多任务合计缺 1/ : /需 1 · 持有 2/);
    if (owned === 1) assert.doesNotMatch(cards.join(''), /持有量已足/);
  }
});

test('the main material page retains the same task demand before personal crafting tools', async () => {
  const fs = require('node:fs'),
    vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  const start = source.indexOf('function materialPage('),
    end = source.indexOf('function handbookPresentation(', start);
  const flow = current([material()]);
  const context = {
    profile: () => ({ craftPlans: [], craftList: [] }),
    act,
    esc,
    when: esc,
    currentFlow: () => flow,
    flowViews: await views,
    journeyTrashViews: { entry: () => '' },
    recipeDiscoveryViews: { entry: () => '' },
    materialViews: { page: () => '<section>个人制作管理</section>' },
    gameIndex: {},
    materialView: {},
    readableSaves: () => [],
    allocationLedger: () => '',
    companionViews: { materials: () => '' },
    companionData: {},
  };
  vm.createContext(context);
  vm.runInContext(
    source.slice(start, end) + '\nthis.main=materialPage;this.companion=compactMaterialsPage;',
    context,
  );
  for (const html of [context.main(), context.companion()]) {
    assert.match(html, /data-flow-task-materials.*合成测试任务.*需 5 · 持有 2 · 缺 3/s);
    assert.match(html, /data-flow-quest="quest-1"/);
    assert(html.indexOf('当前任务备料') < html.indexOf('个人制作管理') || html.includes('我的制作'));
  }
});

test('compact current action exposes person, place and saved quantities before opening any details', async () => {
  const html = (await views).panel(current([material()]), { compact: true });
  const lead = html.slice(html.indexOf('data-flow-now'), html.indexOf('<details'));
  assert.match(lead, /data-id="npc-3"[^>]*>测试人物/);
  assert.match(lead, /data-id="place-4"[^>]*>测试村/);
  assert.match(lead, /data-id="item-5"[^>]*>测试药草/);
  assert.match(lead, /需 5 · 持有 2 · 缺 3/);
  assert.equal(
    (html.match(/>合成测试任务<\/button>/g) || []).length,
    1,
    'expanding the details does not repeat the root heading',
  );
  assert.equal(
    (html.match(/把药草交给测试人物/g) || []).length,
    1,
    'the lead action is not repeated in full-step details',
  );
  assert.match(html, /测试山坡.*合成效率：每次 1 件/s, 'route details remain available');
  assert.match(html, /前置待核对/, 'conditions remain available');
});

test('companion keeps an unresolved tracked task first without hiding the next actionable task', async () => {
  const flow = current();
  const template = flow.active[0];
  flow.active = [1, 3, 5].map((id) => ({
    ...template,
    id: `quest-${id}`,
    name: `任务${id}`,
    steps: [{ ...template.steps[0], id: `quest-${id + 1}` }],
  }));
  flow.active[0].steps[0].nextAction = '下一步未识别，请查看游戏任务栏。';
  const html = (await views).panel(flow, { compact: true });
  const cards = [...html.matchAll(/<section class="flow-now\b[\s\S]*?<\/section>/g)];
  assert.equal(cards.length, 2);
  assert.match(cards[0][0], /data-flow-now data-flow-quest="quest-1"/);
  assert.match(cards[0][0], /步骤待确认/);
  assert.match(cards[1][0].split('<details')[0], /把药草交给测试人物/);
  const [remaining] = detailsWithClass(html, 'flow-all-active');
  assert.match(remaining.body, /data-flow-quest="quest-5"/);
  assert.doesNotMatch(remaining.body, /data-flow-quest="quest-[13]"/);
});

test('main and companion avoid repeating linked action targets but retain exact targets behind ambiguous names', async () => {
  const { createFlowViews } = await import(
    pathToFileURL(path.join(__dirname, '../src/renderer/flow-views.js')).href
  );
  for (const ambiguous of [false, true]) {
    const view = createFlowViews({
      ...options,
      richText: (value) =>
        esc(value).replace(
          '测试人物',
          `<button data-entity-id="${ambiguous ? 'name:测试人物' : 'npc-3'}">测试人物</button>`,
        ),
    });
    for (const compact of [false, true]) {
      const html = view.panel(current(), { compact });
      const start = html.indexOf('data-flow-quest="quest-1"');
      const visible = html.slice(start, html.indexOf('<details', start));
      assert.equal((visible.match(/>测试人物<\/button>/g) || []).length, ambiguous ? 2 : 1);
      assert.match(visible, /data-id="place-4"/, 'a destination absent from the action stays accessible');
      if (ambiguous)
        assert.match(visible, /data-id="npc-3"/, 'an exact target is not replaced by a namesake chooser');
    }
  }
});

test('main opportunities show one concise lead and fold other tasks and complete pickup steps', async () => {
  const flow = {
    ...current(),
    opportunities: [
      {
        id: 'one',
        name: '第一条线索',
        warning: '先取药再离村',
        pickup: { place: '合成山坡', action: '与采药人对话接取药草' },
      },
      { id: 'two', name: '第二条线索', pickup: { action: '去客栈找同伴' } },
    ],
  };
  const html = (await views).panel(flow);
  const opportunity = html.slice(html.indexOf('<section class="flow-opportunities"'));
  const lead = opportunity.slice(0, opportunity.indexOf('<details'));
  assert.match(lead, /第一条线索.*先取药再离村/s);
  assert.doesNotMatch(lead, /合成山坡|与采药人|第二条线索/);
  const [details] = detailsWithClass(opportunity, 'flow-rule-details');
  assert.match(details.body, /合成山坡.*与采药人对话接取药草/s);
  assert.match(
    opportunity,
    /<details data-persist-detail="main-more-opportunities"><summary>更多未接任务 · 1<\/summary>/,
  );
  assert.match(opportunity, /第二条线索.*去客栈找同伴/s);
});

test('unknown or invalid saved material values never become zero or sufficient stock', async () => {
  for (const extra of [
    { owned: null, missing: 0 },
    { owned: -1, missing: -1 },
    { required: undefined, missing: 0 },
    { missing: NaN },
  ]) {
    const html = (await views).panel(current([material(extra)]), { compact: true });
    assert.match(html, /需求未读取|库存未读取|缺口未读取/);
    assert.doesNotMatch(html, /持有量已足|持有 -1|缺 -1|需 undefined/);
  }
  const unknown = (await views).panel(current([material({ required: null, owned: null, missing: null })]), {
    compact: true,
  });
  assert.match(unknown, /需求未读取 · 库存未读取/);
  const zero = (await views).panel(current([material({ owned: 0, missing: 5 })]), { compact: true });
  assert.match(zero, /需 5 · 持有 0 · 缺 5/);
});

test('folded full steps retain parallel current actions and the main view retains its complete task heading', async () => {
  const flow = current([material()]);
  flow.active[0].steps.push({
    id: 'quest-6',
    name: '另一路交付',
    nextAction: '把另一种材料交给第二位测试人物',
    people: [{ id: 'npc-7', name: '第二位测试人物' }],
    materials: [material({ id: 'item-8', name: '另一种测试材料', required: 1, owned: 1, missing: 0 })],
  });
  const view = await views;
  const compact = view.panel(flow, { compact: true });
  assert.match(
    compact,
    /另一路交付.*把另一种材料交给第二位测试人物.*data-id="npc-7".*另一种测试材料.*需 1 · 持有 1/s,
  );
  const main = view.panel(flow);
  assert.match(main, /<h3>.*data-id="quest-1">合成测试任务<\/button>/s);
  assert.match(main, /完整步骤.*<h4><button[^>]*data-id="quest-6"[^>]*>另一路交付<\/button><\/h4>/s);
  assert.match(main, /把药草交给测试人物.*data-id="npc-3".*需 5 · 持有 2 · 缺 3/s);
});

test('compact choice keeps the action and caution visible while folding its complete reasons and tradeoffs', async () => {
  const view = await views;
  for (const lead of [
    { summary: '先核对测试选择', hint: '先与同伴商议', expected: '先核对测试选择' },
    { hint: '先与同伴商议', compact: { action: '简短协作行动' }, expected: '先与同伴商议' },
    { compact: { action: '简短协作行动' }, expected: '简短协作行动' },
    { expected: '和同伴协作' },
  ]) {
    const { expected, ...recommendation } = lead;
    const flow = {
      decisions: [
        {
          id: 'synthetic-choice',
          name: '合成选择',
          recommendation: {
            ...recommendation,
            action: '和同伴协作',
            caution: '先确认同伴在队，奖励要求 24 回合内完成两战。',
            reason: '保留测试奖励目标',
            goal: '收集路线',
            tradeoff: '奖励仍须在 24 回合内完成两战；其他路线收益不同。',
            materials: [
              material({
                routes: [
                  {
                    kind: 'gather',
                    detail: '测试山坡采集点',
                    label: '山坡采集',
                    placeName: '测试山坡',
                    personName: '测试采药人',
                    personId: 'npc-11',
                    placeId: 'place-10',
                    efficiency: '采集效率待确认',
                    sources: [{ id: 'synthetic-material-source', title: '材料路线依据' }],
                  },
                ],
              }),
            ],
            materialSources: { 'item-5': '测试山坡采集点 → 测试村铁匠' },
          },
          warning: '先核对条件',
          conditions: [{ text: '同伴在队情况待核对', status: 'unknown' }],
          choices: [{ label: '协作', effect: '同伴参加测试战斗' }],
          sources: [{ id: 'synthetic-source', title: '合成来源' }],
        },
      ],
    };
    const html = view.panel(flow, { compact: true });
    const visible = html.slice(html.indexOf('data-flow-decision'), html.indexOf('<details'));
    assert.equal(visible.match(/class="flow-recommended-action">([^<]*)<\/p>/)?.[1], expected);
    assert.match(visible, /class="flow-caution">先确认同伴在队，奖励要求 24 回合内完成两战。/);
    assert.match(visible, /测试药草.*需 5 · 持有 2 · 缺 3.*测试山坡采集点 → 测试村铁匠/s);
    assert.doesNotMatch(visible, /保留测试奖励目标|收集路线|其他路线收益不同|同伴参加测试战斗|合成来源/);
    assert.doesNotMatch(visible, /data-id="npc-11"|data-id="place-10"|采集效率待确认|材料路线依据/);
    assert.equal(detailsWithClass(html, 'flow-material-details').length, 0);
    const details = detailsWithClass(html, 'flow-choice-details');
    assert.equal(details.length, 1);
    assert.doesNotMatch(details[0].opening, /\bopen(?:\s|=|>)/);
    assert.match(details[0].summary, /为什么这样选.*各选项影响/);
    assert.match(details[0].body, /保留测试奖励目标.*收集路线.*24 回合内完成两战；其他路线收益不同。/s);
    if (expected === '和同伴协作') assert.doesNotMatch(details[0].body, /和同伴协作/);
    else assert.match(details[0].body, /和同伴协作/);
    assert.doesNotMatch(details[0].body, /需 5 · 持有 2 · 缺 3|class="flow-material-details"/);
    const acquisition = { body: details[0].body };
    assert.match(acquisition.body, /data-flow-choice-acquisition/);
    assert.match(acquisition.body, /测试山坡采集点/);
    assert.match(acquisition.body, /data-id="npc-11".*data-id="place-10".*采集效率待确认.*材料路线依据/s);
    assert.match(details[0].body, /先核对条件.*同伴在队情况待核对.*同伴参加测试战斗.*合成来源/s);
    assert.match(
      view.panel(flow),
      /和同伴协作.*保留测试奖励目标.*收集路线.*其他路线收益不同.*同伴参加测试战斗/s,
    );
    const main = view.panel(flow);
    const mainStart = main.indexOf('data-flow-decision');
    const mainVisible = main.slice(mainStart, main.indexOf('<details', mainStart));
    assert.match(mainVisible, new RegExp(expected));
    assert.doesNotMatch(mainVisible, /保留测试奖励目标|其他路线收益不同|同伴参加测试战斗|合成来源/);
    const mainDetails = detailsWithClass(main, 'flow-choice-details');
    assert.equal(mainDetails.length, 1);
    assert.doesNotMatch(mainDetails[0].opening, /\bopen(?:\s|=|>)/);
  }
});

test('compact advancement retains each distinct deadline and its own affected task effect', async () => {
  const warnings = [
    {
      id: 'before-choice',
      name: '测试选择截止',
      deadlineLabel: '确认队伍选择前',
      affectedTasks: [{ questId: 10, name: '测试同伴任务', effect: '必须先交付，错过本次分支。' }],
    },
    {
      id: 'before-closure',
      name: '测试闭关截止',
      deadlineLabel: '开启闭关修炼前',
      affectedTasks: [{ questId: 11, name: '测试毒物交付', effect: '先交指定材料才能获得对应经脉点。' }],
    },
  ];
  const html = (await views).panel({ ...current(), warnings }, { compact: true });
  const [risks] = detailsWithClass(html, 'flow-compact-risks');
  assert(risks);
  assert.match(risks.opening, /\bopen(?:\s|=|>)/);
  assert.match(risks.summary, /推进前确认 · 2 项/s);
  assert.doesNotMatch(risks.summary, /错过本次分支|对应经脉点|data-flow-impact/);
  const windows = detailsWithClass(risks.body, 'flow-risk-window');
  assert.equal(windows.length, 2);
  for (const [index, warning] of warnings.entries()) {
    const window = windows[index],
      affected = warning.affectedTasks[0];
    assert.doesNotMatch(window.opening, /\bopen(?:\s|=|>)/);
    assert(window.summary.includes(warning.deadlineLabel));
    assert(!window.body.includes(warning.deadlineLabel), 'deadline is not repeated in the expanded body');
    assert(window.summary.includes(affected.name));
    assert(window.summary.includes(affected.effect));
    assert(window.body.includes(`data-flow-impact="${warning.id}"`));
    assert(window.body.includes(`data-id="quest-${affected.questId}"`));
    assert(window.body.includes(affected.name));
    assert(window.body.includes(affected.effect));
    assert(!window.body.includes(warnings[1 - index].affectedTasks[0].effect));
  }
  assert.equal((risks.body.match(/截止：/g) || []).length, 0);
  assert(html.indexOf('<section class="flow-risks">') < html.indexOf('data-flow-now'));
  const main = (await views).panel({ ...current(), warnings });
  for (const warning of warnings) assert(main.includes(warning.affectedTasks[0].effect));
});

test('only explicit identical deadlines share a heading, without losing any named consequence', async () => {
  const warnings = [
    {
      id: 'one',
      name: '第一项',
      deadlineLabel: '闭关前',
      affectedTasks: [{ name: '第一份交付', effect: '第一份具体影响' }],
    },
    {
      id: 'two',
      name: '第二项',
      deadlineLabel: '闭关前',
      affectedTasks: [{ name: '第二份交付', effect: '第二份具体影响' }],
    },
    { id: 'unknown-one', name: '未知窗口一', warning: '分别核对截止' },
    { id: 'unknown-two', name: '未知窗口二', warning: '分别核对截止' },
  ];
  const html = (await views).panel({ warnings }, { compact: true });
  const [risks] = detailsWithClass(html, 'flow-compact-risks');
  assert.match(risks.summary, /推进前确认 · 4 项/s);
  const windows = detailsWithClass(risks.body, 'flow-risk-window');
  assert.equal(windows.length, 3, 'unknown windows stay separate even when their warning prose matches');
  assert.equal(windows.filter((window) => window.summary.includes('闭关前')).length, 1);
  assert.equal((windows[0].summary.match(/闭关前/g) || []).length, 1);
  assert.match(windows[0].summary, /第一份交付.*第一份具体影响.*第二份交付.*第二份具体影响/s);
  assert.match(
    windows[0].body,
    /data-flow-impact="one".*第一份交付.*第一份具体影响.*data-flow-impact="two".*第二份交付.*第二份具体影响/s,
  );
  for (const [index, warning] of warnings.slice(2).entries()) {
    const window = windows[index + 1];
    assert(window.body.includes(`data-flow-rule="${warning.id}"`));
    assert(window.body.includes(`data-flow-impact="${warning.id}"`));
    assert(window.summary.includes(warning.warning));
    assert(!window.body.includes(warnings[index === 0 ? 3 : 2].id));
  }
  assert(windows.every((window) => !/\bopen(?:\s|=|>)/.test(window.opening)));
});

test('task materials uses saved active steps only with quantities and expandable route evidence', async () => {
  const flow = current([material()]);
  flow.opportunities = [
    { id: 'quest-99', name: '未接任务', materials: [material({ name: '不应计入的物品' })] },
  ];
  const html = (await views).taskMaterials(flow);
  assert.match(html, /当前任务备料.*合成测试任务.*采药步骤.*测试药草.*需 5 · 持有 2 · 缺 3/s);
  assert.match(html, /<details[^>]*><summary>测试山坡<\/summary>.*合成效率：每次 1 件/s);
  assert.doesNotMatch(html, /不应计入的物品/);
  assert.match((await views).taskMaterials(current()), /当前已识别的进行中步骤暂无可展示的材料需求/);
  assert.match((await views).taskMaterials({ available: true }), /暂无可识别进行中步骤/);
  const offline = (await views).taskMaterials({ ...flow, available: false, reason: '固定参照暂不可读' });
  assert.match(offline, /固定参照暂不可读/);
  assert.doesNotMatch(offline, /需 5|持有量已足/);
  assert.match((await views).taskMaterials(null), /当前任务与持有数量待核对/);
});

test('material summaries keep exact destinations once and expand only additional acquisition information', async () => {
  const flow = current([
    material({
      routes: [
        { kind: 'merchant', detail: '替代商人线索', alternative: true, personId: 'npc-12' },
        {
          kind: 'gather',
          label: '山洞采集',
          placeName: '合成后山山洞',
          personName: '合成采药人',
          detail: '从北侧洞口进入，单次 2 件',
          placeId: 'place-10',
          personId: 'npc-11',
          efficiency: '合成效率：每次 2 件',
          sources: [{ id: 'synthetic-route-source', title: '合成采集依据' }],
        },
        { kind: 'drop', detail: '其他主要路线', sources: [{ title: '合成掉落依据' }] },
      ],
    }),
  ]);
  const view = await views;
  for (const html of [
    view.panel(flow, { compact: true }),
    view.taskMaterials(flow, { compact: true }),
    view.taskMaterials(flow),
  ]) {
    const [details] = detailsWithClass(html, 'flow-material-details');
    const visible = html.slice(0, html.indexOf('<details')) + details.summary;
    assert.match(visible, /测试药草.*需 5 · 持有 2 · 缺 3/s);
    assert.match(visible, /data-action="world-place" data-id="place-10"[^>]*>合成后山山洞/);
    assert.match(visible, /data-action="database-detail" data-id="npc-11"[^>]*>合成采药人/);
    assert.match(details.summary, /合成后山山洞/);
    assert.doesNotMatch(details.opening, /\bopen(?:\s|=|>)/);
    assert.doesNotMatch(details.body, /需 5 · 持有 2|查看地点资料|查看商人资料/);
    assert.match(details.body, /北侧洞口.*单次 2 件.*合成效率.*合成采集依据.*其他主要路线.*合成掉落依据/s);
    assert.match(details.body, /其他获取路线.*data-id="npc-12".*替代商人线索/s);
    assert.doesNotMatch(visible, /合成效率|合成采集依据|其他主要路线|替代商人线索/);
    assert.equal((html.match(/合成后山山洞/g) || []).length, 1);
    assert.equal((html.match(/需 5 · 持有 2 · 缺 3/g) || []).length, 1);
  }
});

test('unknown material stock and absent sources stay explicit without empty disclosures', async () => {
  const view = await views;
  for (const routes of [
    [],
    [{ kind: 'merchant', detail: '库存未知的替代商人', alternative: true, personId: 'npc-12' }],
  ]) {
    const flow = current([material({ owned: null, missing: null, routes })]);
    for (const html of [
      view.panel(flow, { compact: true }),
      view.taskMaterials(flow, { compact: true }),
      view.taskMaterials(flow),
    ]) {
      const details = detailsWithClass(html, 'flow-material-details');
      const visible = html.split('<details')[0] + (details[0]?.summary || '');
      assert.match(visible, /需 5 · 库存未读取/);
      assert.match(visible, /暂无获取地点/);
      assert.doesNotMatch(visible, /持有 0|缺 0|已足|库存未知的替代商人/);
      assert.equal(details.length, routes.length ? 1 : 0);
      if (routes.length) {
        assert.doesNotMatch(details[0].opening, /\bopen(?:\s|=|>)/);
        assert.match(details[0].body, /其他获取路线.*data-id="npc-12".*库存未知的替代商人/s);
      }
    }
  }
});

test('compact duel summary exposes the actual next preparation and preserves separate reward methods', async () => {
  const { createDuelViews } = await import(
    pathToFileURL(path.join(__dirname, '../src/renderer/duel-views.js')).href
  );
  const view = createDuelViews(options);
  const row = {
    id: 'synthetic-duel',
    name: '测试对手',
    place: '测试村',
    level: 30,
    rewards: [
      { itemId: 5, name: '测试武器', method: '切磋私物' },
      { itemId: 6, name: '测试武学', method: '武学请教' },
    ],
    readiness: {
      label: '先补准备',
      action: '先回满气血；装备兵器之后再观察切磋按钮。',
      checks: [],
      reason: '保存状态仍有缺口',
    },
  };
  const html = view.page({ duels: { candidates: [row] } }, { compact: true });
  const summary = html.slice(
    html.indexOf('data-persist-detail="duel-card-'),
    html.indexOf('</summary>', html.indexOf('data-persist-detail="duel-card-')),
  );
  assert.match(summary, /先补准备：先回满气血；装备兵器之后再观察切磋按钮/);
  assert.match(summary, /测试武器.*切磋私物.*测试武学.*武学请教/s);
  row.readiness.action = '';
  row.readiness.checks = [
    { optional: true, status: 'unmet', next: '可选成长' },
    { status: 'unmet', next: '先穿上已有防具' },
  ];
  assert.match(
    view.page({ duels: { candidates: [row] } }, { compact: true }),
    /duel-readiness-preview">先补准备：先穿上已有防具/,
  );
  row.readiness.action = '<img onerror="bad">';
  assert.doesNotMatch(view.page({ duels: { candidates: [row] } }, { compact: true }), /<img onerror/);
});

test('reading an old choice cannot open a different choice after the saved stage changes', async () => {
  const view = await views;
  const choice = (id) => ({ id, name: id, recommendation: { action: '合成推荐', reason: '合成原因' } });
  const keys = (html) =>
    [...html.matchAll(/<details\b[^>]*class="flow-choice-details"[^>]*data-persist-detail="([^"]+)"/g)].map(
      (match) => match[1],
    );
  const before = keys(view.panel({ decisions: [choice('choice-a')] }, { compact: true }));
  const after = keys(view.panel({ decisions: [choice('choice-b')] }, { compact: true }));
  const reordered = keys(
    view.panel({ decisions: [choice('choice-b'), choice('choice-a')] }, { compact: true }),
  );
  assert.equal(before.length, 1);
  assert.equal(after.length, 1);
  assert.notEqual(before[0], after[0], 'a new choice has no saved open state from the previous one');
  assert.deepEqual(
    reordered,
    [after[0], before[0]],
    'the same choice keeps its own reading state when ordering changes',
  );
});

test('main and companion stage details no longer render a retired saved choice', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const view = await views;
  const flow = flowSnapshot(
    { id: 'synthetic', referenceMode: 'latest' },
    {
      name: 'Synthetic.sav',
      hash: 'synthetic',
      metadata: {
        trackingMainQuest: 5820,
        quests: [
          { id: 5820, step: 1 },
          { id: 5821, step: 1 },
        ],
        inventory: [],
      },
    },
    '',
    { dialogue: null, suppressedQuestIds: [5821] },
  );
  for (const compact of [false, true]) {
    const html = view.panel(flow, { compact });
    const chapter = html.match(/<section class="flow-chapter">([\s\S]*?)<\/section>/)?.[1];
    assert(chapter);
    assert.doesNotMatch(chapter, /程钰去留|先赞成留下|带程钰返武当向清虚复命、讨论去留之前/);
    assert.match(html, /data-flow-rule="chengyu-stay-choice"/, 'offline lookup remains available');
  }
});

test('Sun Lao choice keeps a brief alternative payoff visible without expanding all numeric rewards', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const flow = flowSnapshot(
    { id: 'synthetic', referenceMode: 'latest' },
    {
      name: 'Synthetic.sav',
      hash: 'synthetic',
      metadata: {
        quests: [
          { id: 5059, step: 4 },
          { id: 11060, step: 1 },
          { id: 11061, step: 1 },
        ],
        inventory: [],
      },
    },
  );
  const row = flow.decisions.find((entry) => entry.id === 'early-sun-homesickness-choice');
  assert(row);
  for (const compact of [false, true]) {
    const html = (await views).choice(row, { compact });
    const brief = html.slice(0, html.indexOf('<details'));
    assert.match(brief, /返乡取丹药.*送花换铜钱与铁匠好感/);
    assert.doesNotMatch(brief, /600|好感\+10/);
    assert.match(html, /600/);
  }
});

test('unavailable main progress shows one useful status and keeps offline guides reachable', async () => {
  const view = await views;
  const chapters = [{ name: '合成章节', roots: [{ id: 'quest-1', name: '合成任务' }] }];
  for (const [extra, label, needsSettings] of [
    [{ reason: '存档正在更新，稍后核对' }, '正在更新进度…', false],
    [{ referenceMode: 'none' }, '查询流程资料', false],
    [{ referenceMode: 'slot', referenceNeedsSelection: true }, '暂无可读进度', true],
    [{ referenceMode: 'latest' }, '暂无可读进度', true],
  ]) {
    const flow = { available: false, chapters, ...extra };
    for (const summary of [false, true]) {
      const html = view.panel(flow, { summary });
      assert(html.includes(label));
      assert.equal(html.includes('检查游戏连接'), needsSettings);
      assert.doesNotMatch(html, /class="flow-(risks|active|opportunities)"/);
      assert(html.includes(summary ? 'data-id="checklist"' : '合成章节'));
    }
  }
  assert.doesNotMatch(view.panel(current()), /class="flow-heading"/);
});

test('compact flow keeps the complete offline guide reachable behind one closed disclosure', async () => {
  const view = await views;
  for (const available of [true, false]) {
    const html = view.panel(
      {
        available,
        guide: [{ id: 'offscreen-guide', name: '后期完整攻略', warning: '合成推进后果' }],
        chapters: [{ name: '后期章节', roots: [{ id: 'quest-900', name: '后期主线' }] }],
      },
      { compact: true, sections: [] },
    );
    const [details] = detailsWithClass(html, 'flow-offline-details');
    assert.equal(details.summary, '主线与攻略');
    assert.doesNotMatch(details.opening, /\bopen(?:\s|=|>)/);
    assert.match(details.opening, /data-persist-detail="compact-offline"/);
    assert.match(details.body, /后期完整攻略/);
    assert.match(
      details.body,
      /data-action="flow-quest" data-id="quest-900"|data-action="flow-quest"[^>]*data-id="quest-900"/,
    );
    assert.doesNotMatch(details.body, /data-action="main"/);
  }
});

test('main flow shows the first recommendation and folds additional advice', async () => {
  const view = await views;
  const advice = (id, action) => ({
    id,
    name: action,
    activeRule: true,
    recommendation: { action, reason: '合成推荐理由' },
  });
  const html = view.panel({
    ...current(),
    advice: [advice('first', '从白龟洞暗道前往关外'), advice('second', '其他准备建议')],
  });
  const start = html.indexOf('<section class="flow-advice">');
  const more = html.indexOf('data-persist-detail="main-more-advice"', start);
  assert(start >= 0 && more > start);
  assert.match(html.slice(start, more), /从白龟洞暗道前往关外/);
  assert.doesNotMatch(html.slice(start, more), /其他准备建议/);
  assert.match(html.slice(more), /其他准备建议/);
  assert.doesNotMatch(html, /<details[^>]*class="flow-advice"/);
});

test('task advice retains the recommendation and reason when its repeated lead is folded', async () => {
  const flow = current();
  flow.active[0].gameId = 1;
  flow.advice = [
    {
      id: 'prepare-first',
      questId: 1,
      activeRule: true,
      recommendation: { action: '先在村外备齐药草', reason: '避免往返跑图' },
    },
  ];
  const html = (await views).panel(flow, { summary: true });
  assert.doesNotMatch(html, /<section class="flow-advice">/);
  const advice = html.slice(html.indexOf('data-flow-suggestion="prepare-first"'));
  assert.match(advice, /<summary>做法与理由<\/summary>[\s\S]*先在村外备齐药草/);
  assert.match(advice, /避免往返跑图/);
  flow.advice[0].recommendation.hint = '交付前保留一株';
  const hinted = (await views).panel(flow, { summary: true });
  assert.match(hinted, /<p>交付前保留一株<\/p><details/);
  assert.match(hinted, /先在村外备齐药草/);
});

test('the home flow keeps later active tasks and their advice available in place', async () => {
  const flow = current();
  flow.active = [1, 2, 3, 4].map((id) => ({ ...flow.active[0], id: 'quest-' + id, gameId: id }));
  flow.advice = [
    {
      id: 'fourth',
      questId: 4,
      activeRule: true,
      recommendation: { action: '第四任务的推荐行动', reason: '保留任务收益' },
    },
  ];
  const html = (await views).panel(flow, { summary: true });
  const [remaining] = detailsWithClass(html, 'flow-all-active');
  assert.equal(remaining.summary, '其余 1 项进行中任务');
  assert.match(remaining.body, /data-flow-quest="quest-4"/);
  assert.match(remaining.body, /第四任务的推荐行动/);
});

test('active herb advice keeps the shared-material warning visible once before its details', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const flow = flowSnapshot(
    { id: 'synthetic', referenceMode: 'latest' },
    {
      name: 'Synthetic.sav',
      metadata: { quests: [11077, 11078].map((id) => ({ id, step: 1 })), inventory: [] },
    },
  );
  const warning = flow.advice.find((row) => row.id === 'medicine-shared-herbs').warning;
  assert.match(warning, /慈母委托.*地黄.*合计/);
  for (const compact of [false, true]) {
    const html = (await views).panel(flow, { compact, summary: !compact });
    const suggestion = html.match(/data-flow-suggestion="medicine-shared-herbs">([\s\S]*?)<\/article>/)?.[1];
    assert(suggestion, 'warning is reachable from the active task, not only the full guide index');
    assert(suggestion.slice(0, suggestion.indexOf('<details')).includes(warning));
    assert.equal(suggestion.split(warning).length - 1, 1);
  }
});

test('advice previews preserve a distinct warning alongside the folded action and reason', async () => {
  for (const linked of [false, true]) {
    const flow = current();
    if (linked) flow.active[0].gameId = 1;
    flow.advice = [
      {
        id: 'prepare-first',
        ...(linked ? { questId: 1 } : {}),
        activeRule: true,
        warning: '交付药草后，另一任务还需要一株',
        recommendation: { hint: '交付前先备齐药草', action: '先在村外备齐两株药草', reason: '避免往返跑图' },
      },
    ];
    for (const compact of [false, true]) {
      const html = (await views).panel(flow, { compact, summary: !compact });
      const suggestion = html.match(/data-flow-suggestion="prepare-first">([\s\S]*?)<\/article>/)?.[1];
      assert(suggestion);
      assert.match(suggestion.slice(0, suggestion.indexOf('<details')), /交付前先备齐药草/);
      assert.match(suggestion, /<summary>做法与理由<\/summary>[\s\S]*交付药草后，另一任务还需要一株/);
      assert.match(suggestion, /先在村外备齐两株药草/);
      assert.match(suggestion, /避免往返跑图/);
    }
    delete flow.advice[0].recommendation.hint;
    for (const compact of [false, true]) {
      const html = (await views).panel(flow, { compact, summary: !compact });
      const suggestion = html.match(/data-flow-suggestion="prepare-first">([\s\S]*?)<\/article>/)?.[1];
      assert.match(suggestion, /交付药草后，另一任务还需要一株/);
      assert.match(suggestion, /先在村外备齐两株药草/);
      assert.match(suggestion, /避免往返跑图/);
    }
  }
});

test('unlinked advice keeps its action preview even beside a task with no game id', async () => {
  const flow = current();
  flow.advice = [
    {
      id: 'unlinked',
      activeRule: true,
      recommendation: { action: '先去村东查看额外对话', reason: '保留可选剧情' },
    },
  ];
  const html = (await views).panel(flow, { compact: true });
  assert.match(html, /<h2>顺路可做<\/h2>/);
  assert.match(html, /data-flow-suggestion="unlinked"><p>先去村东查看额外对话<\/p>/);
});

test('compact disclosure state follows advice, task and material identities across stage changes', async () => {
  const view = await views;
  const keys = (html, summary) =>
    [...html.matchAll(/<details\b([^>]*)><summary>([\s\S]*?)<\/summary>/g)]
      .filter((match) =>
        summary === null ? /class="flow-material-details"/.test(match[1]) : match[2] === summary,
      )
      .map((match) => match[1].match(/data-persist-detail="([^"]+)"/)?.[1]);
  const advice = (id) => ({ id, recommendation: { hint: id, action: '合成行动', reason: '合成理由' } });
  const before = keys(view.panel({ advice: [advice('old')] }, { compact: true }), '做法与理由');
  const after = keys(view.panel({ advice: [advice('new')] }, { compact: true }), '做法与理由');
  assert(before[0] && after[0]);
  assert.notEqual(before[0], after[0]);
  const reordered = keys(
    view.panel({ advice: [advice('new'), advice('old')] }, { compact: true }),
    '做法与理由',
  );
  assert.deepEqual(reordered, [after[0], before[0]]);
  for (const compact of [false, true]) {
    const flow = current([material(), material({ id: 'item-6', name: '第二材料' })]);
    const initial = keys(view.taskMaterials(flow, { compact }), null);
    assert.equal(initial.length, 2);
    flow.active[0].steps[0].materials.reverse();
    assert.deepEqual(keys(view.taskMaterials(flow, { compact }), null), [...initial].reverse());
    flow.active[0].steps[0].id = 'quest-7';
    assert(keys(view.taskMaterials(flow, { compact }), null).every((key) => !initial.includes(key)));
  }
});

test('critical branch losses and prerequisites remain outside the collapsed choice explanation', async () => {
  const view = await views;
  const rules = require('../src/data/flow-guide.cjs').rules;
  for (const [id, expected] of [
    ['early-woodcutter-axe-choice', /换新.*武学笔记.*不能兼得/],
    ['kongliang-choice', /想拿漫天花雨.*攻略建议袖手旁观.*后续剧情与冷鹰好感/],
    ['golden-scorpion-choice', /交付消耗金蝎.*娜乌.*柳麻衣.*可能影响进行中的其他任务/],
    ['bai-jin-rescue-route', /交军情可能进入「血染峋谷」.*该任务记录描述白锦身亡.*同一周目取得尚待确认/],
    ['tianji-rebuild-choice', /回绝.*天机宫收益.*攻略记商颂身亡.*掌门承诺/],
    ['ganquan-prison-before-yixiantian', /直接出发.*兆成死亡.*仍会牺牲万彪/],
    ['changsheng-formation-choice', /三人、孤身.*乘黄御风.*第二战须在自动胜利前击败白惟一.*多人路线不含本次乘黄御风、太极九宫履图纸和羊脂净瓶图纸/],
    ['changsheng-rescue-choice', /错过景陇赴约前的准备.*只选相救也无法补齐前情.*前情齐备后相救.*可进入.*和解分支/],
    ['qiluo-window', /晋升执法前.*火云神掌需另一套队伍与顺序.*本段不奖励玄阳离火功/],
    ['beggar-rest-order', /直接休息可能进入坏结局.*玉伯/],
    ['mowen-thankyou-gift-choice', /3000.*六博.*战斗/],
    ['chenlinxi-critical-choice', /义正辞严.*共饮.*低于70.*共饮时好感≥70.*可能进入战斗.*可能使进行中的灭门之案线索失败/],
    ['yanfu-investigation-choice', /放弃调查.*可能结束「查明真相」分支/],
    ['chengyu-stay-choice', /送走程钰.*失去.*对话.*切磋/],
  ]) {
    const row = rules.find((entry) => entry.id === id);
    assert(row, id);
    for (const compact of [false, true]) {
      const html = view.panel({ decisions: [row] }, { compact });
      const start = html.indexOf('data-flow-decision');
      const fold = html.indexOf('<details', start);
      assert(start >= 0 && fold > start, id);
      const visible = html.slice(start, fold).replace(/<[^>]*>/g, '');
      assert.match(visible, expected, id);
      const detail = detailsWithClass(html, 'flow-choice-details')[0];
      if (id === 'golden-scorpion-choice') assert.match(detail.body, /交付会消耗一只金蝎/);
      if (id === 'changsheng-rescue-choice')
        assert.match(detail.body, /提前询问商葶苧.*顾思归60、娜乌70好感/);
      if (row.recommendation.reason)
        assert(detail.body.includes(row.recommendation.reason), id + ' retains the full reason');
    }
  }
});

test('default late-stage risk summaries expose every irreversible route before opening the details', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const view = await views;
  for (const main of [20000, 5980]) {
    const flow = flowSnapshot(
      { id: 'synthetic', referenceMode: 'slot', saveSlot: '2.sav' },
      {
        name: '2.sav',
        hash: 'a'.repeat(64),
        metadata: {
          trackingMainQuest: main,
          trackingQuest: main,
          quests: [{ id: main, step: 1 }],
          inventory: [],
        },
      },
    );
    const html = view.panel(flow, { compact: true });
    const [risks] = detailsWithClass(html, 'flow-compact-risks');
    assert.match(risks.opening, /\bopen(?:\s|=|>)/);
    const rows = detailsWithClass(risks.body, 'flow-risk-window');
    const visible = rows.map((row) => row.summary.replace(/<[^>]*>/g, '')).join('\n');
    assert.match(visible, /清虚.*社区攻略称答应接任掌门可能影响重建天机宫和救商颂/);
    if (main === 20000) {
      assert.match(visible, /阎浮镇.*放弃调查.*可能结束「查明真相」分支/);
      assert.match(visible, /小彤.*林地.*两个宝箱.*离开不返/);
      assert.match(visible, /回天剑宗完成「点醒元启」.*若未完成.*天佛窟.*元启失控袭击同伴/);
    }
    assert(rows.every((row) => !/\bopen(?:\s|=|>)/.test(row.opening)));
    const mainMessages = [...view.panel(flow).matchAll(
      /<article[^>]*data-flow-warning="[^"]+"><p class="flow-warning-message">([\s\S]*?)<\/p>/g,
    )].map((match) => match[1].replace(/<[^>]*>/g, ''));
    for (const warning of flow.warnings) {
      assert(visible.includes(warning.compactWarning), warning.id);
      assert(mainMessages.includes(warning.compactWarning), warning.id + ' appears before the main disclosure');
      assert(risks.body.includes(warning.warning), warning.id + ' preserves the full qualification');
    }
    const home = view.panel(flow, { summary: true });
    for (const warning of flow.warnings)
      assert(home.includes(warning.warning), warning.id + ' remains reachable on the home page');
    assert.doesNotMatch(home, /main-more-risks/);
    assert.equal((home.match(/class="flow-warning-message"/g) || []).length, flow.warnings.length);
  }
});

test('crossed windows ask for verification instead of repeating the pre-deadline action', async () => {
  const row = {
    id: 'crossed',
    name: '合成接取任务',
    deadlineReached: true,
    compactWarning: '推进前接取合成任务',
    warning: '已出现边界记录，但不证明任务已失败',
  };
  const html = (await views).panel({ warnings: [row] }, { compact: true });
  const [window] = detailsWithClass(html, 'flow-risk-window');
  assert.match(window.summary, /合成接取任务.*窗口已推进.*能否继续须核对/);
  assert.doesNotMatch(window.summary, /推进前接取|已经失败|永久错过/);
  assert(window.body.includes(row.warning));
});

test('the shipped Lotus warning expands directly to actions without repeating its summary and deadline', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const flow = flowSnapshot(
    { id: 'synthetic', referenceMode: 'latest' },
    {
      name: '1.sav',
      metadata: { quests: [{ id: 5200, step: 1 }], inventory: [] },
    },
  );
  const html = (await views).panel(flow, { compact: true });
  const window = detailsWithClass(html, 'flow-risk-window').find((row) => row.summary.includes('莲湖会晤'));
  assert(window);
  assert.match(window.summary, /莲湖会晤.*莲心湖.*武当山门/);
  assert.doesNotMatch(
    window.body,
    /flow-warning-message|flow-warning-detail|flow-guide-steps|截止：|莲湖会晤：先会晤|<summary>做法与影响/,
  );
  assert.match(window.body, /处理水匪后到湖中央查看场景/);
  assert.match(window.body, /data-id="quest-11942"/);
  assert.match(window.body, /武当山门相关记录出现后，这处湖中入口不再满足默认条件/);
  assert.doesNotMatch(html, /精确触发步骤待核对/);
});

test('the crossed Lotus window gives its confirmed boundary without repeating the earlier pickup advice', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const flow = flowSnapshot(
    { id: 'synthetic', referenceMode: 'latest' },
    {
      name: '1.sav',
      metadata: {
        questStates: [
          { id: 5200, step: 1 },
          { id: 5202, step: 0 },
        ],
        inventory: [],
      },
    },
  );
  const html = (await views).panel(flow, { compact: true });
  const window = detailsWithClass(html, 'flow-risk-window').find((row) => row.summary.includes('莲湖会晤'));
  assert(window);
  assert.match(window.summary, /莲湖会晤：湖中入口条件不满足/);
  assert.doesNotMatch(window.summary, /先去|能否继续须核对/);
  assert.match(window.body, /接取条件/);
  assert.match(window.body, /data-id="quest-11942"/);
  assert.match(window.body, /武当山门相关记录出现后，这处湖中入口不再满足默认条件/);
  assert.doesNotMatch(window.body, /处理水匪后到湖中央查看场景|flow-pickup|已越过提示节点|先去莲心湖/);
  const main = (await views).panel(flow);
  assert.match(main, /class="flow-warning-message">莲湖会晤：湖中入口条件不满足<\/p>/);
  assert.match(main, /武当山门相关记录出现后，这处湖中入口不再满足默认条件/);
  assert.match(html, /流程提醒 · 1 项/);
  assert.doesNotMatch(html, /推进前确认/);
  assert.match(main, /流程提醒/);
});

test('a blocked accepted Qiluo departure gives one current instruction without a contradictory travel target', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const flow = flowSnapshot(
    { id: 'synthetic', referenceMode: 'latest' },
    {
      name: 'Synthetic.sav',
      metadata: {
        questStates: [
          { id: 30150, step: 1 },
          { id: 30152, step: 1 },
          { id: 30148, step: 4 },
          { id: 16107, step: 4 },
          { id: 5858, step: 0 },
        ],
        inventory: [],
      },
    },
  );
  for (const compact of [false, true]) {
    const html = (await views).panel(flow, { compact });
    const instruction = html.match(/<p class="flow-next-action">([\s\S]*?)<\/p>/)?.[1];
    assert.match(instruction, /暂不能前往绮罗筵.*晋升执法/);
    const lead = html.slice(
      html.indexOf('data-flow-quest="quest-30150"'),
      html.indexOf('data-persist-detail="' + (compact ? 'flow-now-' : 'main-task-')),
    );
    assert.doesNotMatch(lead, /class="flow-targets"/);
    assert.match(html, /data-id="quest-30150"/);
    assert.match(html, /任务详情|完整步骤/);
  }
});

test('closed Qiluo guidance keeps prior preparation and choices behind an explicitly historical disclosure', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  for (const accepted of [false, true]) {
    const flow = flowSnapshot(
      { id: 'synthetic', referenceMode: 'latest' },
      {
        name: 'Synthetic.sav',
        metadata: {
          questStates: [
            { id: 30148, step: 4 },
            { id: 16107, step: 4 },
            { id: 5858, step: 0 },
            ...(accepted
              ? [
                  { id: 30150, step: 1 },
                  { id: 30152, step: 1 },
                ]
              : [{ id: 5850, step: 1 }]),
          ],
          inventory: [],
        },
      },
    );
    for (const compact of [false, true]) {
      const html = (await views).panel(flow, { compact });
      const previous = detailsWithClass(html, 'flow-previous-route').find((row) =>
        row.body.includes('出发前另存一份'),
      );
      assert(previous);
      assert.equal(previous.summary, '此前做法与分支');
      assert.doesNotMatch(previous.opening, /\bopen\b/);
      assert.match(previous.body, /推荐做法.*出发前另存一份.*保留白锦、冷无情/s);
      assert.match(previous.body, /苦老的火云神掌分支.*见苦老得火云神掌.*本段不发玄阳离火功/s);
      const groups = detailsWithClass(html, compact && !accepted ? 'flow-risk-window' : 'flow-rule-details');
      const current = groups.find((row) => row.body.includes('当前无法完成这一步出发'));
      assert(current);
      const outside = current.body.replace(
        previous.opening + '<summary>' + previous.summary + '</summary>' + previous.body + '</details>',
        '',
      );
      assert.match(outside, /出发条件/);
      assert.doesNotMatch(outside, /推荐做法|出发前另存一份|苦老的火云神掌分支|选参加|先核对道微|截止：/);
    }
  }
});

test('the shipped herb task shows one item quantity and one linked acquisition location per summary', async () => {
  const { flowSnapshot } = require('../src/core/flow.cjs');
  const flow = flowSnapshot(
    { id: 'synthetic', referenceMode: 'latest' },
    {
      name: '1.sav',
      metadata: {
        quests: [11052, 11054, 11077, 11078].map((id) => ({ id, step: 1 })),
        inventory: [{ id: 10262, count: 0 }],
        trackingQuest: 11078,
      },
    },
  );
  const html = (await views).taskMaterials(flow, { compact: true });
  const heads = [
    ...html.matchAll(/<div class="flow-material"><div class="row between">([\s\S]*?)<\/span><\/div>/g),
  ].map((match) => match[1]);
  const herb = heads.filter((head) => head.includes('item-10262'));
  assert.equal(herb.length, 2, 'two different tasks each keep their own requirement');
  assert(herb.every((head) => head.includes('需 1 · 持有 0 · 多任务合计缺 2')));
  for (const details of detailsWithClass(html, 'flow-material-details')) {
    assert.doesNotMatch(
      details.body,
      /class="flow-stock"|查看地点资料|查看商人资料|具体点位、单次数量与刷新单位未核实/,
    );
  }
  assert.match(html, /data-action="world-place"/);
});
