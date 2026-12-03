'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { resolveReferenceMode, selectReferenceFile } = require('../src/core/reference-resolver.cjs');
const { encyclopedia } = require('../src/core/game-data.cjs');

// Escaping "/" makes the attribute escape observable even for a valid data URL.
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"/]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '/': '&#47;' })[c],
  );
const helpers = { esc, icon: esc, iconButton: esc, pill: esc, act: esc, when: esc, bytes: esc, hours: esc };
const validUrls = [
  `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64')}`,
  `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64')}`,
  `data:image/webp;base64,${Buffer.from('RIFF\x12\x00\x00\x00WEBPVP8 ', 'latin1').toString('base64')}`,
];
const invalidUrls = [
  null,
  42,
  {},
  'javascript:void(0)',
  'https://example.invalid/image.png',
  'data:image/svg+xml;base64,PHN2Zy8+',
  'data:image/png;base64,AA==',
  'data:image/png;base64,AB==',
  'data:image/png;base64,AAAA',
  `data:image/jpeg;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')}`,
  `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64').replace(/==$/, '') + 'B='}`,
  'data:image/png;base64,AA==" title="other',
  'data:image/png;base64,<img>',
  'data:image/png;base64,AA==\n',
  'data:image/png;base64,AA A',
  ...['', 'A', 'AAA', '====', '=AAA', 'AA=A', 'AAAA=', 'A==='].map((s) => 'data:image/png;base64,' + s),
  'data:image/png;base64,' + 'A'.repeat(4 * 1024 * 1024),
];

test('thumbnails accept only bounded raster data URLs with canonical Base64 and matching magic headers', async () => {
  const { safeThumbnailDataUrl } = await import('../src/renderer/safe-media.js');
  for (const url of validUrls) assert.equal(safeThumbnailDataUrl(url), url);
  for (const value of invalidUrls) assert.equal(safeThumbnailDataUrl(value), '');
});

for (const view of ['current save', 'historical save']) {
  test(`${view} renders only an escaped validated thumbnail and omits the empty wrapper`, async () => {
    const { createGameViews } = await import('../src/renderer/game-views.js');
    const { createProtectionViews } = await import('../src/renderer/protection-views.js');
    const render =
      view === 'current save' ? createGameViews(helpers).saveDetail : createProtectionViews(helpers).preview;
    const html = (thumbnail) => render({ name: '1.sav', metadata: { thumbnail } }, { entries: [] });
    for (const url of validUrls)
      assert.ok(html(url).includes(`class="save-thumbnail"><img src="${esc(url)}"`));
    for (const value of invalidUrls) assert.doesNotMatch(html(value), /save-thumbnail|<img\b|当时画面与难度/);
  });
}

test('quest previews prefer active primary steps over earlier side steps while honoring explicit tracking', async () => {
  const { entityCatalog } = await import('../src/renderer/entity-catalog.js');
  const { createEntityReferences } = await import('../src/renderer/entity-references.js');
  const quest = (gameId, parentId, kind, name) => ({ id: 'quest-' + gameId, gameId, parentId, kind, name });
  const quests = [
    quest(10, 0, 'Primary', '当前任务'),
    quest(11, 10, 'Side', '支线步骤'),
    quest(12, 10, 'Primary', '主线步骤'),
  ];
  const index = { entries: [], world: { quests } };
  const catalog = entityCatalog(index);
  for (const row of quests) {
    assert.equal(catalog.entries.get(row.id).kind, '任务');
    assert.equal(catalog.entries.get(row.id).questKind, row.kind);
  }
  const refs = createEntityReferences({ ...helpers, index: () => index, picture: () => '' });
  const metadata = { quests: quests.map(({ gameId }) => ({ id: gameId, step: 1 })) };
  const preview = () => refs.preview('quest-10', { reference: { metadata } });
  assert.match(preview(), /下一步：主线步骤/);
  metadata.trackingQuest = 11;
  assert.match(preview(), /下一步：支线步骤/);
});

const contracts = {
  'resource-budget': [
    'resourceBudget',
    'subtractBudget',
    'recipeGoalList',
    'recipeBudget',
    'materialReport',
    'craftMoneySummary',
  ],
  'resource-priority': [
    'validateResourcePriority',
    'orderedOwnerIds',
    'priorityFingerprint',
    'resourcePriorityPreview',
    'priorityReferenceProfile',
  ],
  'intent-drafts': ['validateIntentDrafts', 'intentTarget', 'intentFingerprint', 'applyIntentDraftCommand'],
  'journey-state': [
    'validateJourneyState',
    'applyJourneyCommand',
    'createJourneyStateTools',
    'emptyJourneyState',
    'MAX',
    'MAX_ITINERARY_STEPS',
    'validateItinerary',
  ],
};
for (const [parent, leaf, shared] of [
  ['resource-priority', 'resource-budget', 'resource-priority-order'],
  ['intent-drafts', 'journey-state', 'intent-fingerprint'],
]) {
  for (const order of [
    [parent, leaf],
    [leaf, parent],
  ]) {
    test(`fresh CommonJS load of ${order.join(' then ')} has one-way dependencies and the original exports`, () => {
      const graph = JSON.parse(
        execFileSync(
          process.execPath,
          [
            '-e',
            `
        const path = require('node:path');
        const result = {};
        const names = process.argv.slice(1);
        const modules = new Map(names.map((name) => [name, require('./' + name + '.cjs')]));
        // Exercise the old lazy edges before inspecting the graph.
        if (modules.has('journey-state')) {
          const journey = modules.get('journey-state');
          journey.validateItinerary({ name: 'test', status: 'draft', steps: [] });
          journey.applyJourneyCommand(journey.emptyJourneyState(), { type: 'journey-todo-remove', id: 'example' });
        } else {
          modules.get('resource-priority').resourcePriorityPreview({ id: 'test', goals: [] }, null, []);
        }
        for (const [name, api] of modules) {
          const file = require.resolve('./' + name + '.cjs');
          result[name] = {
            exports: Object.keys(api).sort(),
            children: require.cache[file].children.map((child) => path.basename(child.id, '.cjs')),
          };
        }
        process.stdout.write(JSON.stringify(result));
      `,
            ...order,
          ],
          { cwd: path.join(__dirname, '../src/core'), encoding: 'utf8' },
        ),
      );
      assert.deepEqual(graph[parent].exports, [...contracts[parent]].sort());
      assert.deepEqual(graph[leaf].exports, [...contracts[leaf]].sort());
      assert.ok(graph[parent].children.includes(leaf));
      assert.ok(graph[parent].children.includes(shared));
      assert.ok(graph[leaf].children.includes(shared));
      assert.ok(!graph[leaf].children.includes(parent));
    });
  }
}

test('reference selection respects none, requires metadata for a fixed slot, and follows scan order for latest', () => {
  const stale = { name: '2.sav', metadata: {} },
    latest = { name: '1.sav', metadata: {} };
  const scan = { files: [{ name: '3.sav', metadata: null }, latest, stale] };
  const select = (referenceMode, saveSlot) => selectReferenceFile({ referenceMode, saveSlot }, scan);
  assert.deepEqual(select('none', stale.name), {
    mode: 'none',
    file: null,
    preferredSlot: '',
    missingReason: '',
  });
  const slot = { mode: 'slot', file: stale, preferredSlot: stale.name, missingReason: '' };
  assert.deepEqual(select('slot', stale.name), slot);
  assert.deepEqual(select(undefined, stale.name), slot);
  for (const name of ['3.sav', '9.sav', '']) {
    assert.deepEqual(select('slot', name), {
      mode: 'slot',
      file: null,
      preferredSlot: name,
      missingReason: '固定参照不存在或暂时无法解析',
    });
  }
  assert.equal(resolveReferenceMode(null), 'latest');
  for (const profile of [
    null,
    {},
    { referenceMode: 'latest', saveSlot: stale.name },
    { referenceMode: 'other', saveSlot: stale.name },
  ]) {
    assert.deepEqual(selectReferenceFile(profile, scan), {
      mode: 'latest',
      file: latest,
      preferredSlot: '',
      missingReason: '',
    });
  }
  assert.deepEqual(selectReferenceFile({}, { files: [scan.files[0]] }), {
    mode: 'latest',
    file: null,
    preferredSlot: '',
    missingReason: '尚无有效游戏存档',
  });
});

test('encyclopedia shares immutable static data and gives each caller writable top-level and world wrappers', () => {
  const a = encyclopedia();
  a.renderRequirements = () => '';
  a.world.runtimeLabel = 'only here';
  const b = encyclopedia();
  assert.notEqual(a, b);
  assert.notEqual(a.world, b.world);
  assert.equal(b.renderRequirements, undefined);
  assert.equal(b.world.runtimeLabel, undefined);
  for (const key of [
    'entries',
    'itemStats',
    'npcFacts',
    'images',
    'merchants',
    'codex',
    'questMapHints',
    'skillConsultation',
    'martialConsultation',
  ]) {
    assert.equal(a[key], b[key], key);
  }
  assert.equal(a.world.quests, b.world.quests);
  assert.throws(() => a.entries.push({}), TypeError);
  assert.throws(() => {
    a.entries[0].name = 'changed';
  }, TypeError);
});

function disclosureKeys(html) {
  return Array.from(html.matchAll(/<details\b([^>]*)><summary>(.*?)<\/summary>/gs), ([, attrs, summary]) => {
    const key = attrs.match(/\bdata-persist-detail="([^"]+)"/)?.[1];
    assert.ok(key, summary);
    return { summary, key };
  });
}

test('adding an earlier rule or unfolding extra information leaves existing rule and choice source keys stable', async () => {
  const { createFlowViews } = await import('../src/renderer/flow-views.js');
  const view = createFlowViews(helpers);
  const rule = { id: 'a', sources: [{ title: '来源' }] };
  const render = (warnings) => disclosureKeys(view.panel({ available: true, warnings }));
  const original = render([rule]);
  const inserted = render([
    { ...rule, id: 'b' },
    { ...rule, uncertainty: '待核对' },
  ]);
  assert.equal(new Set(inserted.map((row) => row.key)).size, inserted.length);
  for (const { summary, key } of original) {
    assert.ok(
      inserted.some((row) => row.summary === summary && row.key === key),
      summary,
    );
  }
  for (const summary of ['资料来源', '做法与影响'])
    assert.ok(original.some((row) => row.summary === summary));
  const choiceSources = (row) =>
    disclosureKeys(view.choice(row)).find((entry) => entry.summary === '资料来源').key;
  assert.equal(choiceSources(rule), choiceSources({ ...rule, uncertainty: '待核对' }));
});

test('material source disclosures follow their individual routes when earlier routes and materials change', async () => {
  const { createFlowViews } = await import('../src/renderer/flow-views.js');
  const view = createFlowViews(helpers);
  const route = (label) => ({ kind: 'reference', label, sources: [{ title: label }] });
  const material = { id: 'item-10', name: '物品', routes: [route('乙'), route('丙')] };
  const keys = (materials) =>
    disclosureKeys(
      view.taskMaterials({
        available: true,
        active: [{ id: 'quest-1', steps: [{ id: 'quest-2', materials }] }],
      }),
    )
      .filter((row) => row.summary === '资料来源')
      .map((row) => row.key);
  const before = keys([material]);
  assert.equal(new Set(before).size, 2);
  const after = keys([
    { ...material, id: 'item-11' },
    { ...material, routes: [route('甲'), ...material.routes] },
  ]);
  assert.equal(new Set(after).size, 5);
  assert.deepEqual(after.slice(-2), before);
  assert.deepEqual(keys([{ ...material, routes: [material.routes[1]] }]), [before[1]]);
  const sameLabel = [
    { kind: 'reference', label: '同一地点', detail: '路线甲说明', sources: [{ title: '来源甲' }] },
    { kind: 'reference', label: '同一地点', detail: '路线乙说明', sources: [{ title: '来源乙' }] },
    { kind: 'reference', label: '长'.repeat(170), detail: '超长标签', sources: [{ title: '来源丙' }] },
  ];
  const distinctKeys = keys([{ ...material, routes: sameLabel }]);
  assert.equal(new Set(distinctKeys).size, 3);
  assert.ok(distinctKeys.every((key) => key.length <= 200));
});

test('companion label and latest mode stay consistent when a profile retains a stale saveSlot', () => {
  const { companionSnapshot } = require('../src/core/companion.cjs');
  const catalog = require('../src/data/catalog.cjs');
  const snapshot = companionSnapshot(
    {
      activeProfileId: 'p1',
      profiles: [{ id: 'p1', name: '周目一', referenceMode: 'latest', saveSlot: '2.sav', goals: [] }],
    },
    catalog,
    null,
  );
  assert.equal(snapshot.referenceMode, 'latest');
  assert.equal(snapshot.referenceLabel, '跟随最新有效存档');
});
