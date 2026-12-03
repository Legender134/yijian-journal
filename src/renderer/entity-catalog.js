// Stable, typed relationships from the shipped index; never infer live state.
const catalogs = new WeakMap();
const list = (value) => (Array.isArray(value) ? value : []);
export const placeEntityId = (place, maps) =>
  maps.some((other) => other.id === place.id && other.key !== place.key)
    ? place.id + ':' + place.key
    : place.id;
export const questStatus = (id, reference) => {
  const rows = reference?.metadata?.quests;
  if (!Array.isArray(rows)) return '未核对存档';
  return (
    ['未开始', '进行中', '已失败', '未接取', '已完成'][rows.find((q) => q.id === id)?.step] || '未出现在记录'
  );
};

export function entityCatalog(index) {
  if (catalogs.has(index)) return catalogs.get(index);
  const quests = list(index.world?.quests);
  const maps = list(index.world?.maps);
  const entries = new Map(list(index.entries).map((e) => [e.id, e]));
  for (const q of quests) entries.set(q.id, { ...q, questKind: q.kind, kind: '任务' });
  const placeChoices = new Map();
  for (const place of maps) {
    const id = placeEntityId(place, maps);
    const entity = { ...place, id, originalId: place.id, kind: '地点' };
    entries.set(id, entity);
    if (id !== place.id) {
      if (!placeChoices.has(place.id)) placeChoices.set(place.id, []);
      placeChoices.get(place.id).push(entity);
    }
  }
  // Several distinct scenes share one official marker. Resolve a map click to
  // a choice of scenes rather than whichever overlapping button was painted last.
  const mapPoints = new Map();
  for (const marker of list(index.world?.mapAtlas?.markers)) {
    const place = maps.find((row) => row.key === marker.key);
    if (!place) continue;
    const id = `map-point:${marker.x}:${marker.y}`;
    const rows = mapPoints.get(id) || [];
    rows.push(entries.get(placeEntityId(place, maps)));
    mapPoints.set(id, rows);
  }
  for (const [id, rows] of mapPoints) if (rows.length > 1) placeChoices.set(id, rows);
  const children = new Map(),
    names = new Map(),
    questByNumber = new Map();
  for (const q of quests) {
    questByNumber.set(q.gameId, entries.get(q.id));
    if (!children.has(q.parentId)) children.set(q.parentId, []);
    children.get(q.parentId).push(entries.get(q.id));
  }
  const addName = (name, e) => {
    if (typeof name !== 'string' || name.length < 2) return;
    const rows = names.get(name) || [];
    if (!rows.some((row) => row.id === e.id)) rows.push(e);
    names.set(name, rows);
  };
  for (const e of entries.values()) {
    addName(e.name, e);
    if (e.kind === '人物' && e.name.includes('-')) addName(e.name.split('-').at(-1), e);
    if (e.kind === '任务') addName(e.name.replace(/^【[^】]+】/, ''), e);
  }
  for (const alias of list(index.world?.placeAliases)) {
    for (const place of maps.filter((place) => place.name === alias.name)) {
      for (const mention of [...list(alias.mentions), ...list(alias.ambiguousMentions)])
        addName(mention, entries.get(placeEntityId(place, maps)));
    }
  }
  // Named stages and branches explicitly referenced by the shipped flow,
  // material and duel guides. Read their canonical names from this catalogue;
  // ordinary instructions such as 赴约 and 休息一晚 remain plain prose.
  const namedTaskMentions = new Set(
    [
      5230, 5543, 5829, 5831, 8865, 11061, 11062, 11301, 12038, 12041, 12881, 12936, 13803, 16169, 16189,
      20002, 20013, 22010, 22060, 22150, 23062, 23066, 23070, 24062, 24069,
    ]
      .map((id) => entries.get('quest-' + id)?.name)
      .filter(Boolean),
  );
  // The guide calls the formal 拜师武当 ceremony 拜入武当. Bind this verified
  // wording once, rather than storing entity links in every sentence.
  const initiation = entries.get('quest-5213');
  if (initiation?.name.replace(/^【[^】]+】/, '') === '拜师武当') {
    addName('拜入武当', initiation);
    namedTaskMentions.add('拜入武当');
    namedTaskMentions.add('拜师武当');
  }
  const ceremony = entries.get('quest-5214');
  if (ceremony?.name.includes('拜师大典')) {
    addName('拜师大典', ceremony);
    namedTaskMentions.add('拜师大典');
  }
  const investigation = entries.get('quest-11272');
  if (investigation?.name.replace(/^【[^】]+】/, '') === '灭门之案 - 线索') {
    addName('灭门之案线索', investigation);
    namedTaskMentions.add('灭门之案线索');
    namedTaskMentions.add('灭门之案 - 线索');
  }
  const literalNames = Object.values(index.world?.objectives || {}).flatMap((target) =>
    list(target.literalNames),
  );
  const personNames = [...names.keys()].filter((name) =>
    names.get(name).some((entry) => entry.kind === '人物'),
  );
  const personPattern = new RegExp(
    [...new Set([...personNames, ...literalNames])]
      .sort((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|') || '(?!)',
    'gu',
  );
  // Current instructions must leave their actors and destinations individually
  // readable. General reference prose below also retains named child branches.
  const objectiveNames = [...names.keys()]
    .filter(
      (name) =>
        namedTaskMentions.has(name) ||
        !names.get(name).every((entry) => entry.kind === '任务' && entry.parentId),
    )
    .sort((a, b) => b.length - a.length || a.localeCompare(b, 'zh-CN'));
  // A navigation sentence is not a task citation merely because one step has
  // that exact instruction as its title. Quoted titles remain explicit links.
  const targetNames = [...names.keys()].filter((name) =>
    names.get(name).some((entry) => ['人物', '地点'].includes(entry.kind)),
  );
  const ordinaryAction = /^(?:赴约|回房休息|回客房休息|休息一晚|休整数日|休整几日|等待明日)$/;
  const directive = /^(?:前往|去往|返回|回到|赶往|进入|深入|离开|向|与|寻找|找寻|找到|拜见|拜会|探望|看望)/;
  const proseNames = [...names.keys()].filter((name) => {
    if (namedTaskMentions.has(name)) return true;
    if (!names.get(name).every((entry) => entry.kind === '任务' && entry.parentId)) return true;
    return (
      !ordinaryAction.test(name) &&
      !(
        directive.test(name) &&
        (/[，,。；;]/.test(name) || targetNames.some((target) => name.includes(target)))
      )
    );
  });
  const objectivePattern = new RegExp(
    [...new Set([...objectiveNames, ...literalNames])]
      .sort((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|') || '(?!)',
    'gu',
  );
  const pattern = new RegExp(
    [...new Set([...proseNames, ...literalNames])]
      .sort((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|') || '(?!)',
    'gu',
  );
  const resolve = (id) =>
    id?.startsWith('place-name:')
      ? (names.get(id.slice(11)) || []).filter((entry) => entry.kind === '地点')
      : id?.startsWith('name:')
        ? names.get(id.slice(5)) || []
        : placeChoices.get(id) || (entries.has(id) ? [entries.get(id)] : []);
  const root = (q) => {
    const seen = new Set();
    while (q.parentId && questByNumber.has(q.parentId) && !seen.has(q.gameId)) {
      seen.add(q.gameId);
      q = questByNumber.get(q.parentId);
    }
    return q;
  };
  const family = (q) => {
    const rows = [],
      seen = new Set(),
      queue = [q];
    for (let at = 0; at < queue.length; at++) {
      const next = queue[at];
      if (seen.has(next.gameId)) continue;
      seen.add(next.gameId);
      rows.push(next);
      queue.push(...(children.get(next.gameId) || []));
    }
    return rows;
  };
  const isActiveQuest = (q, status) => {
    if (status(q) !== '进行中') return false;
    const seen = new Set();
    // Match flow's blocked semantics while retaining the raw records for history.
    while (q && !seen.has(q.gameId)) {
      seen.add(q.gameId);
      if (['已失败', '未接取', '已完成'].includes(status(q))) return false;
      q = questByNumber.get(q.parentId);
    }
    return true;
  };
  const isCurrentQuestStep = (q, status) =>
    isActiveQuest(q, status) &&
    !family(q).some((child) => child.gameId !== q.gameId && isActiveQuest(child, status));
  const mentions = (text) => {
    const found = new Map();
    personPattern.lastIndex = 0;
    for (const match of String(text || '').matchAll(personPattern)) {
      for (const e of names.get(match[0]) || []) {
        if (e.kind === '人物')
          found.set(e.id, {
            entity: e,
            ambiguous: (names.get(match[0]) || []).filter((row) => row.kind === '人物').length > 1,
          });
      }
    }
    return [...found.values()];
  };
  const taskPeople = new Map();
  const peopleFor = (q) => {
    if (taskPeople.has(q.gameId)) return taskPeople.get(q.gameId);
    const rows = new Map();
    const add = (id, role) => {
      const e = entries.get('npc-' + id);
      if (!e) return;
      const row = rows.get(e.id) || { entity: e, roles: [] };
      if (!row.roles.includes(role)) row.roles.push(role);
      rows.set(e.id, row);
    };
    list(q.requestNPCs).forEach((id) => add(id, '接取人物'));
    list(q.finishNPCs).forEach((id) => add(id, '完成人物'));
    list(q.requirements)
      .filter((r) => ['Friendliness', 'FriendlinessUp', 'TeamMember'].includes(r.type))
      .forEach((r) => add(r.id, '人物条件'));
    list(q.placements).forEach((p) => add(p.npcId, p.interactionTarget ? '交互场景配置' : '事件场景配置'));
    mentions(q.name + ' ' + q.description).forEach(({ entity, ambiguous }) =>
      add(entity.gameId, ambiguous ? '说明提名（同名身份待核对）' : '任务文字提及'),
    );
    const result = [...rows.values()];
    taskPeople.set(q.gameId, result);
    return result;
  };
  const taskRelations = (q) => {
    const group = family(q),
      people = new Map(),
      items = new Map(),
      requirements = new Map();
    for (const step of group) {
      for (const row of peopleFor(step)) {
        const current = people.get(row.entity.id) || { entity: row.entity, roles: [], via: [] };
        current.roles = [...new Set([...current.roles, ...row.roles])];
        current.via.push(step);
        people.set(row.entity.id, current);
      }
      for (const m of list(step.materials)) {
        const e = entries.get('item-' + m.id);
        if (!e) continue;
        const row = items.get(e.id) || { entity: e, via: [] };
        row.via.push({ quest: step, count: m.count });
        items.set(e.id, row);
      }
      for (const r of list(step.requirements)) {
        if (!['PreQuest', 'NoQuest'].includes(r.type)) continue;
        const target = questByNumber.get(r.id);
        if (!target) continue;
        const key = target.id + ':' + r.type + ':' + r.value;
        const row = requirements.get(key) || { entity: target, type: r.type, value: r.value, via: [] };
        row.via.push(step);
        requirements.set(key, row);
      }
    }
    return {
      group,
      people: [...people.values()],
      items: [...items.values()],
      requirements: [...requirements.values()],
    };
  };
  const personCache = new Map();
  const personRelations = (e) => {
    if (personCache.has(e.id)) return personCache.get(e.id);
    const roots = new Map(),
      people = new Map(),
      items = new Map();
    for (const q of quests) {
      const persons = peopleFor(q),
        own = persons.find((p) => p.entity.id === e.id);
      if (!own) continue;
      const parent = root(entries.get(q.id));
      const row = roots.get(parent.id) || { entity: parent, roles: [], via: [] };
      row.roles = [...new Set([...row.roles, ...own.roles])];
      row.via.push(entries.get(q.id));
      roots.set(parent.id, row);
      for (const other of persons.filter((p) => p.entity.id !== e.id)) {
        const row = people.get(other.entity.id) || { entity: other.entity, roles: [], via: [] };
        row.roles = [...new Set([...row.roles, ...other.roles])];
        row.via.push(entries.get(q.id));
        people.set(other.entity.id, row);
      }
      for (const m of list(q.materials)) {
        const item = entries.get('item-' + m.id);
        if (!item) continue;
        const row = items.get(item.id) || { entity: item, via: [] };
        row.via.push({ quest: entries.get(q.id), count: m.count });
        items.set(item.id, row);
      }
    }
    const result = { quests: [...roots.values()], people: [...people.values()], items: [...items.values()] };
    personCache.set(e.id, result);
    return result;
  };
  const catalog = {
    entries,
    names,
    pattern,
    objectivePattern,
    personMentions: mentions,
    resolve,
    root,
    family,
    isActiveQuest,
    isCurrentQuestStep,
    taskRelations,
    personRelations,
  };
  catalogs.set(index, catalog);
  return catalog;
}
