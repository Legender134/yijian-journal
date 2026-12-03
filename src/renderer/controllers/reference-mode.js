import { esc, when, hours } from './renderer-state.js';
import { entityCatalog, placeEntityId } from '../entity-catalog.js';

export function createReferenceController(runtime, deps = {}) {
  const profile = () => runtime.state.profiles.find((p) => p.id === runtime.state.activeProfileId);

  const stage = () => runtime.catalog.stages[profile().stage];

  const stageTitle = () => (profile().stageConfirmed === false ? '尚未标记主线阶段' : stage().title);

  const entry = (id) => runtime.catalog.entries.find((e) => e.id === id);

  const source = (id) => runtime.catalog.sources.find((s) => s.id === id);

  const orderedGoals = () =>
    [...profile().goals].sort(
      (a, b) => Number(goalDone(a)) - Number(goalDone(b)) || Number(!!b.pinned) - Number(!!a.pinned),
    );

  function goalStatus(g) {
    const completedPlan =
      g.source?.type === 'planner' &&
      profile().craftPlans?.find((plan) => plan.id === g.source.id && plan.done === true);
    if (completedPlan)
      return { tracked: false, done: true, planDone: true, label: '制作计划已完成（个人记录）' };
    const data = runtime.compact
      ? runtime.companionData?.goalProgress
      : runtime.environment?.goalProfileId === profile().id
        ? runtime.environment.goalProgress
        : null;
    const tracked = g.source?.type === 'quest' && g.progressMode !== 'manual';
    const progress = data?.[g.id];
    return tracked
      ? {
          ...progress,
          tracked,
          done: g.done || progress?.status === 'complete',
          automaticDone: !g.done && progress?.status === 'complete',
          label: progress?.label || '任务进度待核对',
        }
      : { tracked: false, done: g.done, label: '手动管理' };
  }

  const goalDone = (g) => goalStatus(g).done;

  function planningTotals(ref) {
    if (ref?.planning?.profileId === profile().id) return ref.planning.totals;
    const totals = { ...(profile().reservations || {}) };
    const records = new Map((ref?.metadata?.quests || []).map((q) => [q.id, q]));
    for (const owner of profile().allocations || []) {
      const quest = runtime.gameIndex.world.quests.find((q) => q.id === owner.questId);
      if (records.get(quest?.gameId)?.step === 4) continue;
      for (const [id, count] of Object.entries(owner.items)) totals[id] = (totals[id] || 0) + count;
    }
    return totals;
  }

  const readableSaves = () => runtime.environment.saves.files.filter((f) => f.metadata);

  const latestReference = () => readableSaves()[0]?.name || '';

  const profileReferenceMode = (p = profile()) =>
    p.referenceMode === 'none'
      ? 'none'
      : p.referenceMode === 'slot' || (!p.referenceMode && p.saveSlot)
        ? 'slot'
        : 'latest';

  const defaultFollow = () => profileReferenceMode() === 'latest';

  const defaultReference = () => {
    const mode = profileReferenceMode();
    return mode === 'none' ? '' : mode === 'slot' ? profile().saveSlot || '' : latestReference();
  };

  function reservableReference(ref) {
    if (!Array.isArray(ref?.metadata.inventory)) return ref;
    const remaining = { ...planningTotals(ref) };
    return {
      ...ref,
      metadata: {
        ...ref.metadata,
        inventory: ref.metadata.inventory.map((i) => {
          const reserved = Math.min(i.count, remaining[i.id] || 0);
          remaining[i.id] = (remaining[i.id] || 0) - reserved;
          return { ...i, count: Math.max(0, i.count - reserved) };
        }),
      },
    };
  }

  function saveReviewActions(compact = false) {
    const files = readableSaves();
    const selected = defaultReference();
    if (!files.length)
      return selected
        ? '<p class="small muted">所选进度暂不可读。</p>'
        : compact && runtime.environment.saves.files.some((file) => /^\d+\.sav$/i.test(file.name))
          ? '<p class="small muted">进度暂不可读，可先备份原文件。</p>'
          : '';
    const current = selected ? files.find((file) => file.name === selected) : files[0];
    const others = files.filter((file) => file !== current);
    const actions =
      '<div class="row wrap save-progress-actions mb">' +
      (current
        ? deps.act('save-detail', '进度回顾', 'btn', current.name, 'book')
        : '<span class="small muted">所选进度暂不可读，可查看其他进度。</span>') +
      (files.length > 1 ? deps.act('save-compare', '比较进度', 'btn', current?.name || '', 'search') : '') +
      '</div>';
    return (
      actions +
      (compact && others.length
        ? '<details class="mb save-history-list" data-persist-detail="compact-save-history"><summary>其他保存进度 · ' +
          others.length +
          '</summary>' +
          others
            .map(
              (file) =>
                '<div class="compact-backup-row"><div><strong>' +
                esc(file.metadata.mapName || file.name) +
                '</strong><span class="small muted">' +
                when(file.modifiedAt) +
                ' · ' +
                esc(file.name) +
                '</span></div>' +
                deps.act('save-detail', '回顾', 'btn', file.name, 'eye') +
                '</div>',
            )
            .join('') +
          '</details>'
        : '')
    );
  }

  function saveSlotModal(sourceFiles = runtime.environment.saves.files) {
    const mode = profileReferenceMode();
    const current = mode === 'none' ? '@none' : mode === 'slot' ? profile().saveSlot || '@latest' : '@latest';
    const files = sourceFiles.filter((f) => f.metadata);
    deps.modal(
      '游戏进度',
      '',
      `<div class="field"><label for="save-slot-select">使用进度</label><select id="save-slot-select"><option value="@latest" ${current === '@latest' ? 'selected' : ''}>自动使用最新进度</option><option value="@none" ${current === '@none' ? 'selected' : ''}>仅查资料 · 不核对游戏存档</option>${!current.startsWith('@') && !files.some((f) => f.name === current) ? `<option value="${esc(current)}" selected>${esc(current)} · 当前不可读</option>` : ''}${files.map((f) => `<option value="${esc(f.name)}" ${f.name === current ? 'selected' : ''}>${esc(f.name)} · ${esc(f.metadata.mapName)} · ${hours(f.metadata.playSeconds)} · ${when(f.modifiedAt)}</option>`).join('')}</select></div>`,
      deps.act('save-slot-save', '保存选择', 'btn primary'),
    );
  }

  function protectionEntityName(id) {
    const entry = runtime.gameIndex?.entries.find((e) => e.id === id);
    if (entry?.kind === '物品' && entry.quality) return `${entry.name}（${entry.quality}色品质）`;
    const places = (runtime.gameIndex?.world.maps || []).filter((place) => place.id === id);
    return (
      entry?.name ||
      (places.length > 1 ? '原地点（场景待核对）' : places[0]?.name) ||
      runtime.catalog?.entries.find((e) => e.id === id)?.title
    );
  }

  function historyJournalProfile() {
    return runtime.protectionView.history?.journal.profiles.find(
      (p) => p.id === runtime.protectionView.journalProfileId,
    );
  }

  function savedEntity(id, label) {
    return entityCatalog(runtime.gameIndex).resolve(id).length === 1
      ? deps.act('archive-entity', esc(label), 'text-btn', id)
      : esc(label);
  }

  function savedPlace(metadata) {
    const maps = runtime.gameIndex.world?.maps || [];
    const matches = maps.filter((place) => place.key === metadata?.map);
    return matches.length === 1
      ? savedEntity(placeEntityId(matches[0], maps), metadata.mapName || matches[0].name)
      : esc(metadata?.mapName || '未知地点');
  }

  function craftRecipeLinks(list) {
    return list
      .map((line) => {
        const recipe = deps.gameViews.byId(runtime.gameIndex, line.id);
        return (
          (recipe
            ? deps.act('database-detail', esc(recipe.name), 'text-btn', recipe.id)
            : esc('原配方（资料已变更）')) +
          ' × ' +
          line.quantity +
          ' 次'
        );
      })
      .join(' · ');
  }

  function craftRecipeSummary(list) {
    return list
      .map((line) => {
        const recipe = runtime.gameIndex.entries.find((entry) => entry.id === line.id);
        return `${recipe?.name || '原配方（资料已变更）'} × ${line.quantity} 次`;
      })
      .join(' · ');
  }

  const journalIndex = () => ({
    entries: runtime.gameIndex.entries,
    world: runtime.gameIndex.world,
    guides: runtime.catalog.entries,
  });

  return {
    profile,
    stage,
    stageTitle,
    entry,
    source,
    orderedGoals,
    goalStatus,
    goalDone,
    planningTotals,
    readableSaves,
    latestReference,
    profileReferenceMode,
    defaultFollow,
    defaultReference,
    reservableReference,
    saveReviewActions,
    saveSlotModal,
    protectionEntityName,
    historyJournalProfile,
    savedEntity,
    savedPlace,
    craftRecipeLinks,
    craftRecipeSummary,
    journalIndex,
  };
}
