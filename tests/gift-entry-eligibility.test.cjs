'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const index = require('../src/core/game-data.cjs').encyclopedia();
const state = require('../src/core/journey-state.cjs');
const planner = require('../src/core/journey-plan.cjs');
const views = import(
  'data:text/javascript;base64,' +
    fs.readFileSync(path.join(root, 'src/renderer/gift-picker.js')).toString('base64')
);
const missing = [8500, 10011, 10309, 19112];
const gift = (npcId, id = 'new-gift') => ({
  type: 'journey-gift-put',
  id,
  npcId,
  itemId: 'item-134',
  quantity: 1,
  note: '',
  done: false,
});

test('a fixed menu without Gift leaves each exact person available for planning', async () => {
  const { giftChoices } = await views;
  for (const id of missing) {
    const result = giftChoices(index, 'person', { query: 'npc-' + id });
    assert.equal(result.total, 1);
    assert.deepEqual(result.rows.map((row) => row.id), ['npc-' + id]);
    assert.equal(result.excludedMatch, false);
    assert.equal(result.selected, undefined);
  }
  assert.equal(giftChoices(index, 'person', { query: 'npc-9001' }).rows[0].id, 'npc-9001');
  const ungiftable = giftChoices(index, 'item', { query: 'item-248' });
  assert.equal(ungiftable.total, 0);
  assert.equal(ungiftable.excludedMatch, true);
  const rows = [
    { kind: '人物', id: 'npc-unknown', name: '未收录功能' },
    { kind: '人物', id: 'npc-future', name: '暂时好感受限', functions: ['Gift'], affinityCap: 0 },
    { kind: '人物', id: 'npc-none', name: '已知无功能', functions: [] },
  ];
  assert.deepEqual(
    new Set(giftChoices({ entries: rows }, 'person').rows.map((row) => row.id)),
    new Set(['npc-unknown', 'npc-future', 'npc-none']),
  );
});

test('old exact selections remain visible and explain the missing Gift entry', async () => {
  const { giftChoices, createGiftPicker } = await views;
  const options = createGiftPicker({
    esc: (value) => String(value),
    act: () => '',
    picture: () => '',
    qualityText: { name: (_, value) => value },
  }).field;
  for (const id of missing) {
    const view = { query: 'npc-' + id, selectedId: 'npc-' + id };
    const result = giftChoices(index, 'person', view);
    assert.equal(result.pinned, null);
    assert.equal(result.selected.id, 'npc-' + id);
    const html = options(index, 'person', view);
    assert.match(html, new RegExp('<option value="npc-' + id + '" selected>'));
    assert.match(html, /固定资料无常规赠礼入口，当前情况待确认/);
  }
  const offPage = { query: 'npc-9001', selectedId: 'npc-8500' };
  assert.equal(giftChoices(index, 'person', offPage).pinned.id, offPage.selectedId);
  assert.match(options(index, 'person', offPage), /<option value="npc-8500" selected>[^<]+当前已选/);
});

test('exact recipient changes preserve original intent and invalid gifts are rejected', () => {
  const original = state.emptyJourneyState();
  const before = JSON.stringify(original);
  const valid = state.applyJourneyCommand(original, gift('npc-9001'));
  const beforeEdit = structuredClone(valid);
  for (const id of missing) {
    const command = gift('npc-' + id);
    assert.equal(state.applyJourneyCommand(original, command).gifts[0].npcId, command.npcId);
    const edited = state.applyJourneyCommand(valid, command);
    assert.deepEqual(edited.gifts, [{ ...valid.gifts[0], npcId: command.npcId }]);
  }
  assert.throws(() => state.applyJourneyCommand(valid, gift('npc-999999')), /赠礼人物不存在/);
  assert.throws(() => state.applyJourneyCommand(valid, { ...gift('npc-8500'), itemId: 'item-248' }), /不可赠送/);
  assert.throws(() => state.applyJourneyCommand(valid, { ...gift('npc-8500'), quantity: 0 }), /赠礼数量/);
  assert.equal(JSON.stringify(original), before);
  assert.deepEqual(valid, beforeEdit);
  assert.equal(valid.gifts[0].npcId, 'npc-9001');
});

test('legacy gifts remain valid and editable, with current warning preserved in action and itinerary', () => {
  for (const id of missing) {
    const old = state.emptyJourneyState();
    const { type, ...row } = gift('npc-' + id, 'legacy-' + id);
    old.gifts = [row];
    assert.equal(state.validateJourneyState(old), old);
    const edited = state.applyJourneyCommand(old, { type, ...row, note: '稍后改选', done: true });
    assert.equal(edited.gifts[0].note, '稍后改选');
    assert.equal(edited.gifts[0].done, true);
    assert.equal(old.gifts[0].note, '');
    const profile = { id: 'synthetic', goals: [], referenceMode: 'latest', journey: old };
    const action = planner.journeyPlan(profile, null, null).actions.find((row) => row.kind === 'gift');
    assert.match(action.title, /固定资料无常规赠礼入口，当前情况待确认/);
    assert.equal(action.gift.npcId, 'npc-' + id);
    assert(action.navigation.some((link) => link.id === 'npc-' + id));
    old.itinerary = {
      name: '旧行程',
      status: 'active',
      steps: [
        {
          actionId: action.id,
          title: '旧版已保存的名称',
          sources: action.sources
            .filter((source) => source.type === 'user' || source.type === 'database')
            .map(({ type, id, field }) => ({ type, id, field })),
          skipped: false,
          progressMode: 'manual',
        },
      ],
    };
    const step = planner.journeyPlan(profile, null, null).itinerary.steps[0];
    assert.match(step.title, /固定资料无常规赠礼入口，当前情况待确认/);
    assert.equal(step.selectedTitle, '旧版已保存的名称');
    assert.equal(old.gifts[0].npcId, 'npc-' + id);
  }
});

function giftStore(t) {
  const os = require('node:os');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yijian-gift-entry-'));
  t.after(() => {
    assert(path.basename(directory).startsWith('yijian-gift-entry-'));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const { Store } = require('../src/core/store.cjs');
  const { intentTarget } = require(path.join(root, 'src/core/intent-drafts.cjs'));
  const catalog = require(path.join(root, 'src/data/catalog.cjs'));
  const reopen = () => new Store(directory, catalog);
  const store = reopen();
  const putDraft = (id, itemId) => store.mutate({
    type: 'intent-draft-put',
    id,
    kind: 'journey-gift',
    targetId: '',
    context: {},
    values: {
      npcId: 'npc-8500',
      itemId,
      quantity: '1',
      placeId: '',
      note: '保留草稿',
      done: false,
      personQuery: '',
      itemQuery: '',
      itemQuality: 'all',
      preferredOnly: false,
      stockOnly: false,
      placeQuery: '',
    },
    expectedRevision: 0,
    expectedTarget: intentTarget(store.get().profiles[0], 'journey-gift', '', {}),
  });
  return { store, putDraft, reopen };
}

test('Store persists direct and draft gift plans for a fixed-menu recipient and consumes the committed draft', (t) => {
  const { store, putDraft, reopen } = giftStore(t);
  store.mutate(gift('npc-8500'));
  putDraft('valid-draft', 'item-134');
  const validDraft = store.get().profiles[0].intentDrafts[0];
  store.mutate({ type: 'intent-draft-commit', id: validDraft.id, expectedDraft: validDraft });
  const committed = store.get().profiles[0];
  assert.deepEqual(committed.journey.gifts.map(({ id, npcId, itemId }) => [id, npcId, itemId]), [
    ['new-gift', 'npc-8500', 'item-134'],
    ['draft-valid-draft', 'npc-8500', 'item-134'],
  ]);
  assert.deepEqual(committed.intentDrafts, []);
  assert.deepEqual(reopen().get().profiles[0], committed);
});

test('Store atomically rejects ungiftable items and retains the failed draft and editable legacy record', (t) => {
  const { store, putDraft, reopen } = giftStore(t);
  putDraft('invalid-draft', 'item-248');
  const before = store.get();
  const bytes = fs.readFileSync(store.file);
  const draft = before.profiles[0].intentDrafts[0];
  assert.throws(() => store.mutate({ ...gift('npc-8500'), itemId: 'item-248' }), /不可赠送/);
  assert.deepEqual(store.get(), before);
  assert.deepEqual(fs.readFileSync(store.file), bytes);
  assert.throws(
    () => store.mutate({ type: 'intent-draft-commit', id: draft.id, expectedDraft: draft }),
    /不可赠送/,
  );
  assert.deepEqual(store.get(), before);
  assert.deepEqual(fs.readFileSync(store.file), bytes);
  assert.deepEqual(reopen().get(), before);
  const legacy = store.get();
  const { type, ...row } = gift('npc-8500', 'old-gift');
  legacy.profiles[0].journey = { ...state.emptyJourneyState(), gifts: [row] };
  store.commit(legacy);
  store.mutate({ type, ...row, note: '更新旧备注', done: true });
  const restarted = reopen();
  assert.equal(restarted.get().profiles[0].journey.gifts[0].note, '更新旧备注');
  assert.equal(restarted.get().profiles[0].journey.gifts[0].done, true);
  assert.deepEqual(restarted.get().profiles[0].intentDrafts, [draft]);
  restarted.mutate(gift('npc-9001', 'valid-gift'));
  assert(restarted.get().profiles[0].journey.gifts.some((row) => row.npcId === 'npc-9001'));
});
