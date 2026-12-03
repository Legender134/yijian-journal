'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNpcProgressProjector } = require('../src/core/npc-progress.cjs');
const world = require('../src/data/world-index.json');
const game = require('../src/data/game-index.json');
const contracts = require('../src/data/npc-interactions.json');
const itemStats = require('../src/data/item-stats.json');
const make = (extra = {}) =>
  createNpcProgressProjector({
    world,
    game,
    itemStats,
    contracts: { ...contracts, friendlyLimits: { Compare: 20 }, ...extra },
  });
const project = make();
function checkStatus(gate, prefix) {
  const check = gate.checks.find((row) => row.text.startsWith(prefix));
  assert.ok(check, 'Missing check: ' + prefix);
  return check.status;
}
const hasGuildExemption = (skill) =>
  skill.checks.some((c) => c.status === 'met' && c.text === '武学点消耗 0（门派免费请教）');
test('live gift title gap, vigor boundaries and useful life-skill floor are distinct gates', () => {
  const input = metadata([npc(10016, { attributes: { 27: 0.8 }, inventory: [{ id: 100034, count: 1 }] })]);
  const powers = (health) => ({ 9: 0, 10: 0, 14: 0, 11: 0, 12: 0, 2: health, 4: 0 });
  input.combat.origin = 'live';
  input.combat.player.attributes = { ...input.combat.player.attributes, ...powers(0), 27: 0 };
  input.combat.npcStates[0].attributes = { ...input.combat.npcStates[0].attributes, ...powers(2000) };
  let row = project(input).people[0];
  assert.equal(row.gift.status, 'unmet', 'two title levels above player blocks the proved gift gate');
  const title = row.gift.checks.find((r) => /赠礼境界/.test(r.text));
  assert.equal(title.status, 'unmet');
  assert.match(title.text, /相差两阶/);
  assert(
    !row.learning.some((r) => r.kind === 'life'),
    'teacher below native level 1 is not a useful consult',
  );
  input.combat.npcStates[0].attributes[2] = 1000;
  row = project(input).people[0];
  assert.equal(checkStatus(row.gift, '赠礼境界：'), 'met', 'one title level passes the title check');
  assert.equal(checkStatus(row.gift, '当前入口待确认'), 'unknown');
  assert.equal(row.gift.status, 'unknown');
  for (const [vigor, status] of [
    [4, 'unmet'],
    [5, 'unknown'],
    [9, 'unknown'],
    [10, 'met'],
  ]) {
    input.combat.player.attributes[44] = vigor;
    const compare = project(input).people[0].compare;
    assert.equal(checkStatus(compare, '精力'), status);
    assert.equal(compare.status, vigor < 5 ? 'unmet' : 'unknown');
  }
  delete input.combat.origin;
  input.combat.player.attributes[44] = 100;
  row = project(input).people[0];
  assert.equal(checkStatus(row.gift, '赠礼境界待确认'), 'unknown');
  assert.equal(row.gift.status, 'unknown', 'saved base values do not determine current gift title');
});
const npc = (id, extra = {}) => ({
  id,
  level: 15,
  rawFriendliness: 70,
  visible: true,
  attributes: { 27: 0, 48: 0, 61: 0, 63: 0, 65: 0, 67: 0 },
  inventory: [],
  equipment: [],
  skills: [],
  mapKey: 'LV_25_P',
  ...extra,
});
const metadata = (npcs = [], quests = [], extra = {}) => ({
  map: 'LV_25_P',
  quests,
  inventory: [],
  combat: {
    format: 14,
    player: {
      id: 0,
      attributes: { 44: 100, 27: 1, 48: 1, 61: 1, 63: 1, 65: 1, 67: 1 },
      skills: [{ id: 850, level: 3 }],
      skillPoints: 500,
    },
    npcStates: npcs,
  },
  ...extra,
});

test('a missing raw Compare threshold stays unknown while live vigor can independently block Compare', () => {
  assert.equal(contracts.compare.basis, 'raw');
  const partial = make({ friendlyLimits: {} });
  const input = metadata([npc(10016, { rawFriendliness: 70, inventory: [{ id: 100034, count: 1 }] })]);
  input.combat.origin = 'live';
  for (const [vigor, status] of [[100, 'unknown'], [4, 'unmet']]) {
    input.combat.player.attributes[44] = vigor;
    const data = partial(input);
    const compare = data.people[0].compare;
    assert.deepEqual(
      compare.checks.filter((c) => c.text.startsWith('比武好感')).map((c) => [c.status, c.text]),
      [['unknown', '比武好感门槛待确认']],
    );
    assert.equal(compare.status, status);
    assert.equal(checkStatus(compare, vigor === 4 ? '精力不足' : '精力充足'), vigor === 4 ? 'unmet' : 'met');
    assert.deepEqual(data.locked.map((row) => [row.npcId, row.restriction.operation]), vigor === 4 ? [[10016, '比武']] : []);
  }
});

test('remaining private inventory is actual state, distinct from equipment, ownership and unknown NPCs', () => {
  const input = metadata(
    [
      npc(10038, {
        inventory: [
          { id: 100034, count: 1 },
          { id: 10201, count: 2 },
          { id: 10201, count: 3 },
          { id: 100, count: 0 },
        ],
        equipment: [{ id: 1002, count: 1 }],
      }),
      npc(10047),
    ],
    [
      { id: 5066, step: 4 },
      { id: 5091, step: 4 },
    ],
    { inventory: [{ id: 100034, count: 1 }] },
  );
  const before = structuredClone(input);
  const result = project(input);
  const woodcutter = result.people.find((row) => row.npcId === 10038);
  assert.deepEqual(
    woodcutter.remainingItems.map((row) => row.id),
    [100034, 10201],
  );
  assert.equal(woodcutter.remainingItems[0].owned, 1, 'owning another copy does not clear this NPC');
  assert.equal(woodcutter.remainingItems[0].important, true);
  assert.equal(woodcutter.remainingItems[1].count, 5, 'multiple private stacks count as one item kind');
  assert.deepEqual(woodcutter.unknownItems.map((item) => [item.id, item.count, item.hasZeroCount]), [[100, 0, true]]);
  assert.equal(woodcutter.collection, 'remaining');
  assert(result.cleared.some((row) => row.npcId === 10047));
  assert(!result.cleared.some((row) => row.npcId === 5003), 'unrecorded teacher is not completed');
  assert.deepEqual(input, before);
  assert.equal(project({}).available, false);
  assert.equal(project({ combat: { ...input.combat, format: 13 } }).available, false);
});

test('ordered story caps qualify gifts while Compare uses raw affinity', () => {
  const saved = npc(10047, { rawFriendliness: 90, inventory: [{ id: 100034, count: 1 }] });
  for (const [completed, cap, nextQuest] of [
    [[], 0, 5066],
    [[5066], 20, 5091],
    [[5066, 5091], 60, 14301],
    [[5066, 5091, 14301], 100, null],
  ]) {
    const row = project(metadata([saved], completed.map((id) => ({ id, step: 4 })))).people[0];
    assert.equal(row.friendship.cap, cap);
    assert.equal(row.friendship.value, Math.min(90, cap));
    assert.equal(checkStatus(row.compare, '比武好感 20（当前 90）'), 'met');
    assert.equal(checkStatus(row.compare, '精力待确认'), 'unknown');
    assert.equal(checkStatus(row.compare, '当前入口待确认'), 'unknown');
    assert.equal(row.compare.status, 'unknown');
    assert.equal(row.gift.status, 'unknown');
    const capCheck = row.gift.checks.find((c) => c.code === 'friendship-cap');
    if (nextQuest !== null) {
      assert.equal(row.friendship.checks.find((c) => c.id === nextQuest).status, 'unmet');
      assert.equal(capCheck.status, 'unknown');
      assert.equal(capCheck.text, '已达到剧情好感上限 ' + cap + '，赠礼情况待确认');
    } else assert.equal(capCheck, undefined);
  }
  const incomplete = metadata([saved]);
  delete incomplete.quests;
  const row = project(incomplete).people[0];
  assert.equal(
    row.friendship.value,
    null,
    'failed quest parsing is different from a complete collection with missing keys',
  );
  assert.equal(checkStatus(row.compare, '比武好感 20（当前 90）'), 'met');
  assert.equal(row.compare.status, 'unknown');
  const low = project(metadata([npc(10047, { rawFriendliness: 0 })])).people[0].compare;
  assert.equal(checkStatus(low, '比武好感 20（当前 0）'), 'unmet');
  assert.equal(low.status, 'unmet');
});

test('consultation compares saved life skills and learned martial arts, respecting real function and native exclusion', () => {
  const skills = [
    { id: 850, level: 10 },
    { id: 100, level: 8 },
    { id: 101, level: 7 },
  ];
  const teacher = npc(10016, { attributes: { 65: 3, 67: 2, 48: 1 }, skills });
  const input = metadata([teacher, npc(10038, { attributes: { 67: 4 }, skills })]);
  let result = project(input);
  const jiang = result.people.find((row) => row.npcId === 10016);
  assert.deepEqual(
    jiang.learning
      .filter((row) => row.kind === 'life')
      .map((row) => [row.name, row.playerLevel, row.teacherLevel]),
    [
      ['制衣', 1, 1],
      ['炼丹', 1, 3],
      ['采集', 1, 2],
    ],
  );
  assert(
    !jiang.learning.some((row) => row.id === 850),
    'an already learned skill is not recommended again at the teacher level',
  );
  assert(jiang.learning.some((row) => row.id === 100 && row.threshold === 50));
  const noConsult = result.people.find((row) => row.npcId === 10038);
  assert.equal(noConsult.consult.status, 'unknown');
  assert(noConsult.learning.length > 0);
  for (const candidate of noConsult.learning) {
    assert.equal(candidate.checks.find((c) => c.code === 'interaction-not-declared').status, 'unknown');
    assert.equal(candidate.status, 'unknown');
  }
  const filtered = make({
    skills: {
      ...contracts.skills,
      100: { ...contracts.skills[100], excluded: true },
      101: { ...contracts.skills[101], openForPlayer: false },
    },
  });
  result = filtered(input);
  const martial = result.people.find((p) => p.npcId === 10016).learning.filter((row) => row.kind === 'martial');
  assert.deepEqual(martial.map((row) => row.id), [101]);
  assert.equal(martial[0].status, 'unknown');
  assert(martial[0].checks.some((c) => c.status === 'unknown' && c.text.endsWith('的请教资格待确认')));
  const missing = metadata([npc(10016, { attributes: { 65: 3 }, skills: [] })]);
  delete missing.combat.player.attributes[65];
  assert.equal(
    project(missing).people[0].learning.length,
    0,
    'missing saved life values are not guessed to be zero',
  );
});

test('proved guild-free cost accepts zero points and keeps an unread balance uncertain', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({ esc: String, act: (_action, label) => label });
  const input = metadata(
    [npc(5007, { rawFriendliness: 50, skills: [{ id: 700, level: 8 }] })],
    [{ id: 5218, step: 4 }],
  );
  input.combat.player.skillPoints = 0;
  const saved = project(input);
  const skill = saved.people[0].learning.find((row) => row.id === 700);
  assert.equal(skill.status, 'unknown');
  assert(hasGuildExemption(skill));
  assert.match(view.person(saved.people[0]), /武学点消耗 0（门派免费请教）/);
  input.combat.origin = 'live';
  const options = { tab: 'learning', filters: ['ready'] };
  assert.match(view.page(project(input), options), /data-npc-progress-card="5007"/);
  delete input.combat.player.skillPoints;
  const unread = project(input);
  const candidate = unread.people[0].learning.find((row) => row.id === 700);
  assert(hasGuildExemption(candidate));
  assert.equal(checkStatus(candidate, '当前武学点待确认'), 'unknown');
  assert.equal(candidate.status, 'unknown');
  assert.doesNotMatch(view.page(unread, options), /data-npc-progress-card="5007"/);
});

test('guild-free quality follows only the consecutive step-4 prefix and the target NPC guild', () => {
  const sequence = [5218, 5317, 5323, 5748, 5858];
  function assertCost(row, free, message) {
    assert.equal(row.status, 'unknown', message);
    assert.equal(hasGuildExemption(row), free, message);
    if (!free) assert.equal(checkStatus(row, '武学点 0，基础消耗 400'), 'unknown', message);
  }
  for (let length = 0; length <= sequence.length; length++) {
    for (let grade = 1; grade <= 6; grade++) {
      const projector = make({ skills: { 700: { ...contracts.skills[700], grade } } });
      const input = metadata(
        [npc(5007, { skills: [{ id: 700, level: 8 }] })],
        sequence.slice(0, length).map((id) => ({ id, step: 4 })),
      );
      input.combat.player.skillPoints = 0;
      const row = projector(input).people[0].learning.find((row) => row.id === 700);
      assertCost(row, length > 0 && grade <= length + 1, `prefix ${length}, grade ${grade}`);
    }
  }
  const input = metadata([npc(5007, { skills: [{ id: 700, level: 8 }] })]);
  input.combat.player.skillPoints = 0;
  for (const quests of [
    undefined,
    sequence.slice(1).map((id) => ({ id, step: 4 })),
    sequence.map((id) => ({ id, step: id === 5218 ? 3 : 4 })),
    sequence.map((id) => ({ id, step: id === 5218 ? 5 : 4 })),
  ]) {
    input.quests = quests;
    assertCost(project(input).people[0].learning[0], false);
  }
  input.quests = [
    { id: 5218, step: 4 },
    { id: 5323, step: 4 },
    { id: 5748, step: 4 },
    { id: 5858, step: 4 },
  ];
  const higherGrade = make({ skills: { 700: { ...contracts.skills[700], grade: 3 } } });
  assertCost(higherGrade(input).people[0].learning[0], false, 'later quests cannot fill a middle gap');
  assertCost(project(input).people[0].learning[0], true, 'a later gap preserves the completed prefix');
  input.quests = sequence.map((id) => ({ id, step: 4 }));
  input.combat.player.guildId = 1;
  input.combat.npcStates[0].id = 10016;
  assertCost(project(input).people[0].learning[0], false, 'the player guild does not exempt a guild-0 teacher');
  const missingGuild = make({ people: { 5007: {} } });
  input.combat.npcStates[0].id = 5007;
  assertCost(missingGuild(input).people[0].learning[0], false, 'unknown target guild');
  const missingGrade = make({ skills: { 700: { ...contracts.skills[700], grade: undefined } } });
  assertCost(missingGrade(input).people[0].learning[0], false, 'unknown skill grade');
});

test('guild-free cost never bypasses affinity, vigor, skill requirements or a missing consult menu', () => {
  const input = metadata(
    [npc(5007, { rawFriendliness: 50, skills: [{ id: 700, level: 8 }] })],
    [{ id: 5218, step: 4 }],
  );
  input.combat.player.skillPoints = 0;
  input.combat.npcStates[0].rawFriendliness = 49;
  const lowAffinity = project(input).people[0].learning[0];
  assert(hasGuildExemption(lowAffinity));
  assert.equal(checkStatus(lowAffinity, '好感 50（当前 49）'), 'unmet');
  assert.equal(lowAffinity.status, 'unmet');
  input.combat.npcStates[0].rawFriendliness = 50;
  input.combat.player.attributes[44] = 29;
  assert.equal(checkStatus(project(input).people[0].learning[0], '精力待确认'), 'unknown');
  input.combat.origin = 'live';
  const lowVigor = project(input).people[0].learning[0];
  assert.equal(checkStatus(lowVigor, '精力不足'), 'unmet');
  assert.equal(lowVigor.status, 'unmet');
  input.combat.player.attributes[44] = 40;
  const conditional = project(input).people[0].learning[0];
  assert.equal(checkStatus(conditional, '精力 40'), 'unknown');
  assert.equal(conditional.status, 'unknown');
  input.combat.player.attributes[44] = 100;
  const required = make({
    skills: { 700: { ...contracts.skills[700], requirements: [{ type: 'PreQuest', id: 999999, value: 4 }] } },
  });
  const prerequisite = required(input).people[0].learning[0];
  assert.equal(prerequisite.checks.find((c) => c.id === 999999).status, 'unmet');
  assert.equal(prerequisite.status, 'unmet');
  const noMenu = createNpcProgressProjector({
    world: {
      ...world,
      people: world.people.map((person) => (person.gameId === 5007 ? { ...person, functions: [] } : person)),
    },
    game,
    itemStats,
    contracts,
  });
  const undeclared = noMenu(input).people[0].learning[0];
  assert.equal(undeclared.checks.find((c) => c.code === 'interaction-not-declared').status, 'unknown');
  assert(hasGuildExemption(undeclared));
  assert.equal(undeclared.status, 'unknown');
});

test('hidden saved locations remain blocked leads, never a claim of death or permanent route loss', () => {
  const row = project(metadata([npc(10038, { visible: false, inventory: [{ id: 100034, count: 1 }] })]))
    .people[0];
  assert.equal(row.compare.status, 'unknown');
  assert.match(row.compare.checks.map((x) => x.text).join(''), /地图中暂未显示/);
  assert.equal(row.collection, 'remaining');
  assert.equal(row.place.name, '梧桐村');
  assert.equal(Object.hasOwn(row, 'dead'), false);
});

test('pending NPC views stay concise, linked, searchable and escaped in both sidebar and codex', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const esc = (value) =>
    String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  const view = createNpcProgressViews({
    esc,
    act: (action, label, cls, id) => `<button data-action="${action}" data-id="${esc(id)}">${label}</button>`,
  });
  const data = project(metadata([npc(10038, { inventory: [{ id: 100034, count: 1 }] }), npc(10047)]));
  const html = view.page(data, { query: '寒铁', scope: 'synthetic' });
  assert.match(html, /data-npc-progress-card="10038"/);
  assert.doesNotMatch(html, /data-npc-progress-card="10047"/);
  assert.match(html, /data-id="item-100034"/);
  assert.match(html, /data-id="place-9"/);
  assert.match(html, /data-persist-detail="npc-progress-synthetic-10038"/);
  assert.doesNotMatch(html, /<details[^>]* open/);
  assert.match(view.person(null), /还没有此人物的状态/);
  data.people[0].name = '<img src=x onerror=bad>';
  assert.doesNotMatch(view.page(data), /<img src=x/);
  const bai = project(metadata([npc(10131, { inventory: [{ id: 100034, count: 1 }] })])).people[0];
  assert.match(view.person(bai), /data-action="world-quest" data-id="quest-12001"/);
  assert.doesNotMatch(view.person(bai), /data-id="npc-10131">白锦<\/button>的好奇/);
});

test('effective friendship 100 blocks further gift instead of inviting waste', () => {
  const input = metadata([npc(10016, { rawFriendliness: 100 })]);
  const row = project(input).people[0];
  assert.equal(row.friendship.value, 100);
  assert.equal(row.gift.status, 'unmet');
  assert(row.gift.checks.some((check) => check.status === 'unmet' && /好感已满/.test(check.text)));
});

test('gift quality boundaries and private stack count are directly usable by the UI', async () => {
  for (const [friend, quality] of [
    [0, '白'],
    [19, '白'],
    [20, '绿'],
    [39, '绿'],
    [40, '蓝'],
    [59, '蓝'],
    [60, '金'],
    [79, '金'],
    [80, '暗金'],
    [99, '暗金'],
  ]) {
    const row = project(metadata([npc(10016, { rawFriendliness: friend })])).people[0];
    assert.equal(row.gift.minimumQuality, quality, `affinity ${friend}`);
  }
  const input = metadata([npc(10047)]);
  delete input.quests;
  assert.equal(
    project(input).people[0].gift.minimumQuality,
    null,
    'unknown effective affinity has no inferred threshold',
  );
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({ esc: String, act: (_a, label) => label });
  const data = project(metadata([npc(10038, { inventory: [{ id: 100034, count: 3 }] })]));
  const summary = view.page(data).match(/data-npc-progress-card="10038"[^>]*><summary>([\s\S]*?)<\/summary>/)[1];
  assert.match(summary, /寒铁.*×3/);
});

test('learning summary prioritizes an unconfirmed candidate while retaining known restrictions in details', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({ esc: String, act: (_action, label) => label });
  const projector = createNpcProgressProjector({
    world: {
      people: [{ id: 'npc-1', gameId: 1, name: '合成教师', functions: ['Consult'], friendshipLocks: [] }],
      quests: [],
      maps: [],
    },
    game: { entries: [1, 2, 3].map((id) => ({ id: 'skill-' + id, gameId: id, name: '合成功法' + id })) },
    contracts: { skills: { 1: { friendliness: 90 }, 2: { friendliness: 90 }, 3: { friendliness: 40 } } },
  });
  const input = {
    combat: {
      format: 14,
      player: { attributes: { 44: 100 }, skills: [] },
      npcStates: [
        {
          id: 1,
          attributes: { 44: 100 },
          skills: [1, 2, 3].map((id) => ({ id, level: 1 })),
          inventory: [],
          rawFriendliness: 50,
          visible: true,
          mapKey: '',
          level: 1,
        },
      ],
    },
    quests: [],
  };
  let data = projector(input);
  assert.deepEqual(
    data.people[0].learning.map((row) => row.status),
    ['unmet', 'unmet', 'unknown'],
  );
  const before = structuredClone(data);
  const html = view.page(data, { tab: 'learning' });
  const summary = html.match(/<details class="npc-progress-card"[\s\S]*?<summary>([\s\S]*?)<\/summary>/)[1];
  assert.match(summary, /合成功法3/);
  assert.doesNotMatch(summary, /合成功法1|合成功法2|好感 90/);
  const details = view.person(data.people[0], true);
  assert(details.indexOf('合成功法3') < details.indexOf('合成功法1'));
  assert.match(details, /合成功法1.*好感 90（当前 50）.*合成功法2.*好感 90（当前 50）/s);
  assert.deepEqual(data, before, 'presentation cannot reorder or modify shared progress');
  input.combat.npcStates[0].rawFriendliness = 30;
  data = projector(input);
  assert.equal(data.learning.length, 0, 'a fully restricted teacher leaves the actionable list');
  assert.match(view.person(data.people[0], true), /好感 90/, 'full restrictions remain available');
});

test('expanded learning retains satisfied affinity and point costs without adding them to the card summary', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({ esc: String, act: (_action, label) => label });
  const projector = createNpcProgressProjector({
    world: {
      people: [{ id: 'npc-1', gameId: 1, name: '合成教师', functions: ['Compare', 'Consult', 'Gift'] }],
      quests: [],
      maps: [],
    },
    game: { entries: [{ id: 'skill-1', gameId: 1, name: '合成功法' }] },
    contracts: {
      friendlyLimits: { Compare: 20, Consult: 10 },
      compare: { basis: 'raw', vigor: 10, talentVigor: 5 },
      skills: { 1: { friendliness: 40, skillPointCost: 10 } },
    },
  });
  const input = metadata([npc(1, { attributes: { 27: 3 }, skills: [{ id: 1, level: 1 }] })]);
  const savedLife = projector(input).people[0].learning.find((item) => item.kind === 'life');
  assert.equal(savedLife.levelSource, 'saved-base');
  assert(!savedLife.checks.some((check) => check.text.startsWith('好感 30')));
  input.combat.origin = 'live';
  const data = projector(input);
  const row = data.people[0];
  const life = row.learning.find((item) => item.kind === 'life');
  assert.equal(life.status, 'unknown');
  assert.equal(checkStatus(life, '好感 30（当前 70）'), 'met');
  const cost = row.learning
    .find((item) => item.kind === 'martial')
    .checks.find((check) => /基础消耗/.test(check.text));
  assert.equal(cost.status, 'met');
  const summary = view
    .page(data, { tab: 'learning' })
    .match(/<details class="npc-progress-card"[\s\S]*?<summary>([\s\S]*?)<\/summary>/)[1];
  assert.doesNotMatch(summary, /好感|基础消耗|精力充足/);
  const details = view.person(row, true);
  assert.match(details, /锻造.*?好感 30（当前 70）/s);
  assert.match(details, /比武：.*?好感 20/s);
  assert(details.includes(cost.text), 'martial candidates retain their known point cost');
  assert.doesNotMatch(details, /精力充足/);
  assert.equal((details.match(/好感 10/g) || []).length, 1, 'the common consult gate appears once');
});

test('NPC details show shared story blockers once and the locked summary exposes its actual restricted operation', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({
    esc: String,
    act: (action, label, cls, id) => `<button data-action="${action}" data-id="${id}">${label}</button>`,
  });
  const data = project(
    metadata([
      npc(10047, {
        rawFriendliness: 90,
        inventory: [{ id: 100034, count: 1 }],
        skills: [{ id: 151, level: 5 }],
      }),
    ]),
  );
  const row = data.people[0];
  const html = view.person(row);
  for (const check of row.friendship.checks.filter((check) => check.status !== 'met')) {
    if (check.entityId)
      assert.equal((html.match(new RegExp(`data-id="${check.entityId}"`, 'g')) || []).length, 1);
  }
  assert.match(html, /暂时上限/);
  assert.match(html, /比武|请教/);
  assert.equal(checkStatus(row.compare, '比武好感 20（当前 90）'), 'met');
  assert.equal(row.compare.status, 'unknown');
  assert.equal(row.friendship.value, 0);
  assert.equal(row.gift.checks.find((c) => c.code === 'friendship-cap').status, 'unknown');
  assert.equal(row.gift.status, 'unknown');
  assert.equal(row.restriction.operation, '请教');
  const card = view
    .page(data, { tab: 'locked' })
    .match(/data-npc-progress-card="[^\"]+"[\s\S]*?<summary>([\s\S]*?)<\/summary>/)[1];
  assert.match(card, /npc-progress-blocker">请教：好感 50（当前 0）/);
  assert.match(html, /剩余私物 1 种/);
});

test('actionable opponents and teachers rank ahead of nearby unresolved leads', () => {
  const nearbyUnknown = npc(10038, { visible: false, inventory: [{ id: 100034, count: 1 }] });
  const ready = npc(10016, {
    mapKey: 'LV_26_P',
    attributes: { 65: 3 },
    inventory: [{ id: 100034, count: 1 }],
  });
  const unknownTeacher = npc(10047, { attributes: { 65: 3 }, rawFriendliness: 90 });
  const input = metadata([nearbyUnknown, unknownTeacher, ready]);
  delete input.quests;
  const saved = project(input);
  assert.equal(saved.remaining[0].npcId, 10038);
  assert.equal(saved.learning[0].npcId, 10047);
  input.combat.origin = 'live';
  const result = project(input);
  assert.equal(result.remaining[0].npcId, 10016);
  assert.equal(result.learning[0].npcId, 10016);
  const teacher = result.people.find((row) => row.npcId === 10047);
  assert.equal(teacher.friendship.value, null);
  assert.equal(checkStatus(teacher.learning[0], '好感 30（剧情上限待确认）'), 'unknown');
  assert.equal(teacher.learning[0].status, 'unknown');
  const hidden = result.people.find((row) => row.npcId === 10038);
  assert.equal(checkStatus(hidden.compare, '地图中暂未显示此人物'), 'unknown');
  assert.equal(hidden.compare.status, 'unknown');
});

test('player backpack stacks sum without clearing remaining NPC loot; unknown ownership stays unknown', () => {
  const input = metadata([npc(10038, { inventory: [{ id: 100034, count: 1 }] })], [], {
    inventory: [
      { id: 100034, count: 2 },
      { id: 100034, count: 3 },
    ],
  });
  const before = structuredClone(input);
  let result = project(input);
  assert.equal(result.inventoryKnown, true);
  assert.equal(result.remaining[0].remainingItems[0].owned, 5);
  assert.equal(result.remaining[0].collection, 'remaining');
  assert.deepEqual(input, before);
  delete input.inventory;
  result = project(input);
  assert.equal(result.inventoryKnown, false);
  assert.equal(result.remaining[0].remainingItems[0].owned, null);
});

test('readiness, scene and unowned key-item filters retain search, unknowns and collection boundaries', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({
    esc: String,
    act: (action, label, cls, id) => `<button data-action="${action}" data-id="${id}">${label}</button>`,
  });
  const input = metadata(
    [
      npc(10038, { visible: false, inventory: [{ id: 100034, count: 1 }] }),
      npc(10016, { mapKey: 'LV_26_P', inventory: [{ id: 100073, count: 1 }], attributes: { 65: 3 } }),
    ],
    [],
    { inventory: [{ id: 100073, count: 1 }] },
  );
  const cards = (html) =>
    [...html.matchAll(/data-npc-progress-card="(\d+)"/g)].map((match) => Number(match[1]));
  const saved = view.page(project(input), { filters: ['ready'] });
  assert.doesNotMatch(saved, /id="npc-progress-filter-ready"/);
  assert.deepEqual(cards(saved), [10038, 10016]);
  input.combat.origin = 'live';
  const beforeInput = structuredClone(input);
  const data = project(input);
  const before = structuredClone(data);
  assert.deepEqual(cards(view.page(data, { filters: ['ready'] })), [10016]);
  assert.deepEqual(cards(view.page(data, { filters: ['nearby'] })), [10038]);
  assert.deepEqual(cards(view.page(data, { filters: ['missing'] })), [10038]);
  assert.deepEqual(cards(view.page(data, { tab: 'learning', filters: ['ready'] })), [10016]);
  const noMatch = view.page(data, { filters: ['missing'], query: '江吟风' });
  assert.deepEqual(cards(noMatch), []);
  assert.match(noMatch, /data-action="npc-progress-filter" data-id="all"/);
  assert.match(noMatch, /value="江吟风"/);
  assert.deepEqual(data, before);
  assert.deepEqual(input, beforeInput);
  delete input.inventory;
  const unknown = view.page(project(input), { filters: ['missing'] });
  assert.deepEqual(cards(unknown), []);
  assert.match(unknown, /背包状态未读取/);
  delete input.map;
  assert.match(view.page(project(input), { filters: ['nearby'] }), /场景未读取/);
  input.inventory = [];
  assert.deepEqual(cards(view.page(project(input), { filters: ['missing'] })), [10016, 10038]);
});

test('collapsed cards expose one actionable condition and current power, keeping all conditions in details', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({ esc: String, act: (_action, label) => label });
  const input = metadata([npc(10016, { rawFriendliness: 0, inventory: [{ id: 100034, count: 1 }] })]);
  input.combat.player.attributes[44] = 0;
  const data = project(input);
  const html = view.page(data, { tab: 'locked' });
  const summary = html.match(/data-npc-progress-card="[^\"]+"[\s\S]*?<summary>([\s\S]*?)<\/summary>/)[1];
  assert.match(summary, /比武好感 20/);
  assert.doesNotMatch(summary, /比武：比武/);
  assert.doesNotMatch(summary, /精力不足/);
  assert.match(html, /精力待确认/);
  assert.doesNotMatch(html, /精力不足/);
  const powers = { 9: 100, 10: 10, 14: 20, 11: 100, 12: 10, 2: 1000, 4: 800, 44: 100 };
  input.combat.origin = 'live';
  const liveLow = view.page(project(input), { tab: 'locked' });
  const lowSummary = liveLow.match(/data-npc-progress-card="10016"[^>]*><summary>([\s\S]*?)<\/summary>/)[1];
  assert.match(lowSummary, /比武好感 20（当前 0）/);
  assert.doesNotMatch(lowSummary, /精力不足/);
  assert.match(liveLow, /精力不足（当前 0，至少 5）/);
  input.combat.player.attributes = powers;
  input.combat.npcStates[0].attributes = { ...powers, 2: 2000 };
  input.combat.npcStates[0].rawFriendliness = 70;
  const ready = view
    .page(project(input))
    .match(/data-npc-progress-card="[^\"]+"[\s\S]*?<summary>([\s\S]*?)<\/summary>/)[1];
  assert.match(ready, /比武：当前入口待确认/);
  assert.match(ready, /战力：你 \d+ \/ 对方 \d+/);
  assert.doesNotMatch(ready, /可比武|必胜|胜率/);
  delete input.combat.origin;
  assert.doesNotMatch(
    view
      .page(project(input))
      .match(/data-npc-progress-card="[^\"]+"[\s\S]*?<summary>([\s\S]*?)<\/summary>/)[1],
    /战力：/,
  );
});

test('unowned key-item results preview the missing reward rather than already owned private loot', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({
    esc: String,
    act: (action, label, cls, id) => `<button data-action="${action}" data-id="${id}">${label}</button>`,
  });
  const data = project(
    metadata(
      [
        npc(10038, {
          inventory: [100034, 100073, 100076].map((id) => ({ id, count: 1 })),
        }),
      ],
      [],
      { inventory: [100034, 100073].map((id) => ({ id, count: 1 })) },
    ),
  );
  const html = view.page(data, { filters: ['missing'] });
  const summary = html.match(/data-npc-progress-card="[^\"]+"[\s\S]*?<summary>([\s\S]*?)<\/summary>/)[1];
  assert.match(summary, /data-id="item-100076"/);
  assert.doesNotMatch(summary, /data-id="item-100034"|data-id="item-100073"/);
  assert.match(summary, /背包无 1 种/);
  for (const id of [100034, 100073, 100076])
    assert.equal((html.match(new RegExp(`data-id="item-${id}"`, 'g')) || []).length, 1);
});

test('three action filters intersect and saved/live labels follow the actual data source', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({ esc: String, act: (_action, label) => label });
  const input = metadata([
    npc(10016, { inventory: [{ id: 100034, count: 1 }] }),
    npc(10038, { visible: false, inventory: [{ id: 100034, count: 1 }] }),
    npc(10047, { mapKey: 'LV_26_P', inventory: [{ id: 100034, count: 1 }] }),
  ]);
  const options = { filters: ['nearby', 'ready', 'missing'] };
  const before = structuredClone(input);
  const saved = view.page(project(input), options);
  assert.deepEqual(
    [...saved.matchAll(/data-npc-progress-card="(\d+)"/g)].map((match) => Number(match[1])),
    [10016, 10038],
  );
  assert.match(saved, /data-npc-progress-origin="saved"/);
  assert.match(view.person(project(input).people[0], false, 'saved'), /data-npc-progress-origin="saved"/);
  assert.match(saved, /保存时的场景/);
  assert.match(saved, /保存时背包无重点/);
  assert.doesNotMatch(saved, /id="npc-progress-filter-ready"|已知条件满足|现在可比武|现在可请教/);
  assert.deepEqual(input, before);
  input.combat.origin = 'live';
  const live = view.page(project(input), options);
  assert.deepEqual(
    [...live.matchAll(/data-npc-progress-card="(\d+)"/g)].map((match) => Number(match[1])),
    [10016],
  );
  assert.doesNotMatch(live, /data-npc-progress-origin="saved"|保存时可比武|保存时的场景/);
  assert.match(live, /当前场景/);
  assert.match(live, /data-npc-progress-filter="ready" checked><span>已知条件满足/);
  assert.match(live, /背包无重点私物/);
  assert.doesNotMatch(
    view.person(project(input).people[0], false, 'live'),
    /data-npc-progress-origin="saved"/,
  );
  delete input.combat.origin;
  assert.equal(view.page(project(input), options), saved);
});

test('restricted preview names the operation that actually caused inclusion, not an unrelated gift limit', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({ esc: String, act: (_action, label) => label });
  const input = metadata([npc(10016, { rawFriendliness: 100, attributes: { 65: 3 } })]);
  input.combat.player.attributes[44] = 20;
  assert.deepEqual(project(input).locked, []);
  input.combat.origin = 'live';
  const data = project(input);
  assert.equal(data.locked[0].restriction.operation, '请教');
  const html = view.page(data, { tab: 'locked' });
  const summary = html.match(/data-npc-progress-card="[^\"]+"[\s\S]*?<summary>([\s\S]*?)<\/summary>/)[1];
  assert.match(summary, /请教：精力不足/);
  assert.doesNotMatch(summary, /好感已满/);
  assert.match(html, /好感已满/);
});

test('same-level Qingxu remains a life experience candidate below the configured maximum', () => {
  const { readNpcObservation } = require('../src/core/live-npc-state.cjs');
  const observedMetadata = (playerLevel, teacherLevel, friend = 100, vigor = 100) => {
    const now = 1792800000000;
    const attrs = (level) =>
      Object.fromEntries(
        [5, 27, 48, 61, 63, 65, 67, 44, 9, 10, 14, 11, 12, 2, 4].map((id) => [
          id,
          id === 27 ? level : id === 44 ? vigor : id === 5 ? 90 : 0,
        ]),
      );
    const packet = {
      schema: 1,
      world: 'synthetic-life-world',
      pawn: 'synthetic-life-pawn',
      sampledAt: now / 1000,
      quests: [],
      npcs: [
        {
          id: 0,
          attributes: attrs(playerLevel),
          rawFriendliness: 0,
          visible: true,
          mapKey: '',
          guildId: 1,
          skillPoints: 100000,
          inventory: [],
          skills: [],
        },
        {
          id: 5003,
          attributes: attrs(teacherLevel),
          rawFriendliness: friend,
          visible: true,
          mapKey: '',
          guildId: 1,
          skillPoints: 100000,
          inventory: [],
          skills: [],
        },
      ],
    };
    const observation = readNpcObservation(packet, { world: packet.world, pawn: packet.pawn, now });
    assert(observation, 'the complete synthetic reading passes the production observation boundary');
    return { combat: observation, questStates: observation.questStates, inventory: [] };
  };
  const life = (input) => project(input).people[0].learning.filter((row) => row.kind === 'life');
  for (const [playerLevel, teacherLevel, present] of [
    [2, 3, true],
    [3, 3, true],
    [4, 3, false],
    [9, 9, true],
    [9, 10, true],
    [10, 10, false],
    [3.9, 3.1, true],
  ]) {
    const input = observedMetadata(playerLevel, teacherLevel);
    const rows = life(input);
    assert.equal(rows.length, present ? 1 : 0, `${playerLevel}/${teacherLevel}`);
    if (present) {
      const row = rows[0];
      assert.equal(row.status, 'unknown');
      assert.equal(row.threshold, 10 * Math.trunc(teacherLevel));
      assert.equal(checkStatus(row, '好感 ' + row.threshold + '（当前 100）'), 'met');
      assert.equal(checkStatus(row, '精力充足'), 'met');
      assert.equal(row.checks.find((c) => c.code === 'interaction-unverified').status, 'unknown');
      assert(project(input).learning.some((row) => row.npcId === 5003));
    }
  }
  const low = life(observedMetadata(3, 3, 29))[0];
  assert.equal(checkStatus(low, '好感 30（当前 29）'), 'unmet');
  assert.equal(low.status, 'unmet');
  for (const [vigor, expected] of [[20, 'unmet'], [29, 'unmet'], [30, 'unknown'], [40, 'unknown'], [59, 'unknown'], [60, 'met']]) {
    const row = life(observedMetadata(3, 3, 30, vigor))[0];
    assert.equal(checkStatus(row, '好感 30（当前 30）'), 'met');
    assert.equal(checkStatus(row, '精力'), expected);
    assert.equal(row.status, vigor < 30 ? 'unmet' : 'unknown');
  }
  const fractional = life(observedMetadata(3.9, 3.1, 30))[0];
  assert.equal(fractional.threshold, 30);
  assert.equal(checkStatus(fractional, '好感 30（当前 30）'), 'met');
  assert.equal(checkStatus(fractional, '确认时的好感要求待核对'), 'unknown');
  assert.equal(fractional.status, 'unknown');
});

test('saved life levels label both characters and martial candidates retain preview priority', async () => {
  const { createNpcProgressViews } = await import('../src/renderer/npc-progress-views.js');
  const view = createNpcProgressViews({ esc: String, act: (_action, label) => label });
  const input = metadata([
    npc(5003, {
      rawFriendliness: 100,
      attributes: { 27: 3 },
      skills: [
        { id: 100, level: 8 },
        { id: 101, level: 6 },
      ],
    }),
  ]);
  input.combat.player.attributes[27] = 3;
  input.combat.player.skillPoints = 100000;
  const data = project(input);
  const row = data.people[0];
  assert.equal(row.learning.length, 3);
  assert(row.learning.every((item) => item.status === 'unknown'));
  assert.equal(row.learning.find((item) => item.kind === 'life').levelSource, 'saved-base');
  assert.deepEqual(row.learning.filter((item) => item.kind === 'martial').map((item) => item.id), [100, 101]);
  const html = view.page(data, { tab: 'learning' });
  const summary = html.match(/<details class="npc-progress-card"[\s\S]*?<summary>([\s\S]*?)<\/summary>/)[1];
  for (const id of [100, 101]) {
    const name = game.entries.find((entry) => entry.id === 'skill-' + id).name;
    assert(summary.includes(name));
  }
  assert.doesNotMatch(summary, /锻造|→/);
  const details = view.person(row, true);
  assert.match(details, /锻造 · 存档基础等级：你 3 级 · 对方 3 级/);
  assert.doesNotMatch(details, /3\s*→\s*3|升到|一次升/);
});
