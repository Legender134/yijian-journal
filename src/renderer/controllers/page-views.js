import { navigationView } from '../navigation-view.js';
import { icon, esc, iconButton, notice, when, pill, empty, bytes, hours } from './renderer-state.js';
import { craftMoneyNotice } from '../material-views.js';
import { writeIntentValues } from '../intent-draft-views.js';
import { compileSearch } from '../search-query.js';
import { giftStock } from '../gift-picker.js';

const headings = {
  home: '流程',
  checklist: '流程任务',
  duels: '比武请教',
  library: '精选攻略',
  database: '图鉴',
  world: '任务与地点',
  materials: '备料清单',
  goals: '行囊目标',
  saves: '存档',
  settings: '手札设置',
  archives: '离线档案',
  journey: '个人行程',
  journal: '江湖记录',
  'recipe-discovery': '用现有材料找配方',
};

export function createPageViewsController(runtime, deps = {}) {
  const {
    doc,
    root,
    overlay,
    CSS,
    setTimeout = globalThis.setTimeout,
    clearTimeout = globalThis.clearTimeout,
  } = deps;
  const {
    render: redrawPage = render,
    compactPage: buildCompactPage = compactPage,
    pages: pageOverrides,
  } = deps;
  const pages = {
    home: homePage,
    checklist: checklistPage,
    duels: duelsPage,
    library: libraryPage,
    database: databaseView,
    world: worldPage,
    materials: materialPage,
    'recipe-discovery': recipeDiscoveryPage,
    goals: goalsPage,
    saves: savesPage,
    settings: settingsPage,
    archives: archivesPage,
    journey: journeyPage,
    journal: journalPage,
    ...pageOverrides,
  };

  function render(preserve = false, navigationId = null) {
    if (!runtime.catalog || !runtime.state || runtime.composing) return;
    // Keep the current page, folds and drafts intact while only its edge tab is shown.
    if (runtime.compact && runtime.companionMode === 'tucked') return;
    if (runtime.compact && runtime.handbookSuspended) {
      // Keep the reading DOM intact, while the game still receives a genuine
      // passive hint instead of the expanded page squeezed into the hint window.
      doc.body.classList.toggle('handbook-away', runtime.companionMode === 'hint');
      if (runtime.companionMode === 'hint') {
        doc.body.classList.add('passive');
        let hint = doc.querySelector('#handbook-hint');
        if (!hint) {
          hint = doc.createElement('div');
          hint.id = 'handbook-hint';
          doc.body.append(hint);
        }
        hint.innerHTML = deps.companionViews.passive(runtime.companionData);
      }
      return;
    }
    // The search/detail overlay remains connected when only the page is redrawn.
    const previewReading = preserve ? deps.entityPreviews.captureWithin(root) : null;
    deps.entityPreviews.closeWithin(root);
    deps.captureIntentDrafts();
    const replaceRoot = (html) => {
      const journalFilters = preserve
        ? root.querySelector('#journal-filter-form, #historical-journal-filter-form')
        : null;
      const activeEditor = doc.activeElement;
      const focusedEditor =
        root.contains(activeEditor) &&
        activeEditor.id &&
        ['INPUT', 'TEXTAREA'].includes(activeEditor.tagName) &&
        !['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color', 'hidden'].includes(
          activeEditor.type,
        )
          ? activeEditor
          : null;
      const field = preserve ? journalFilters || focusedEditor || root.querySelector('#note') : null;
      if (!field) {
        root.innerHTML = html;
        return;
      }
      const template = doc.createElement('template');
      template.innerHTML = html;
      const next = template.content.querySelector('#' + field.id);
      if (
        !next ||
        field.dataset.profileId !== next.dataset.profileId ||
        field.value !== next.value ||
        field.type !== next.type ||
        field.disabled !== next.disabled ||
        field.readOnly !== next.readOnly
      ) {
        root.replaceChildren(template.content);
        return;
      }
      // Update validation/label attributes while retaining the dirty value and
      // Chromium's native edit history on the connected control.
      for (const name of field.getAttributeNames())
        if (name !== 'value' && !next.hasAttribute(name)) field.removeAttribute(name);
      for (const { name, value } of next.attributes) if (name !== 'value') field.setAttribute(name, value);
      if (journalFilters) {
        // Keep the whole pending filter group connected, including native input
        // history. Sync available options and the applied-filter summary only.
        for (const select of journalFilters.querySelectorAll('select')) {
          const replacement = next.querySelector('#' + select.id);
          const options = (node) => [...node.options].map((o) => [o.value, o.textContent]);
          if (JSON.stringify(options(select)) === JSON.stringify(options(replacement))) continue;
          const value = select.value;
          const pending = [...select.options].find((option) => option.value === value)?.cloneNode(true);
          select.replaceChildren(...[...replacement.options].map((option) => option.cloneNode(true)));
          if (pending && ![...select.options].some((option) => option.value === value))
            select.append(pending);
          select.value = value;
        }
        const summary = journalFilters.querySelector('[data-journal-filters] > summary');
        const nextSummary = next.querySelector('[data-journal-filters] > summary');
        if (summary && nextSummary) summary.textContent = nextSummary.textContent;
      }
      const oldPath = [],
        newPath = [];
      for (let node = field; node !== root; node = node.parentNode) oldPath.unshift(node);
      for (let node = next; node !== template.content; node = node.parentNode) newPath.unshift(node);
      if (
        oldPath.length !== newPath.length ||
        oldPath.some((node, i) => node.nodeName !== newPath[i].nodeName)
      ) {
        root.replaceChildren(template.content);
        return;
      }
      oldPath.unshift(root);
      newPath.unshift(template.content);
      // Chromium discards native undo even if the same field/form is reattached.
      // Keep its entire ancestor chain connected; update only surrounding nodes.
      for (let i = 0; i < oldPath.length - 1; i++) {
        const current = oldPath[i],
          replacement = newPath[i],
          kept = oldPath[i + 1],
          source = newPath[i + 1];
        if (current !== root) {
          for (const name of current.getAttributeNames())
            if (!replacement.hasAttribute(name)) current.removeAttribute(name);
          for (const { name, value } of replacement.attributes) current.setAttribute(name, value);
        }
        for (const child of [...current.childNodes]) if (child !== kept) child.remove();
        while (replacement.firstChild !== source) current.insertBefore(replacement.firstChild, kept);
        while (source.nextSibling) current.append(source.nextSibling);
      }
    };
    const active = doc.activeElement,
      focusId = preserve ? active?.id : null,
      selection =
        active && Number.isInteger(active.selectionStart) && Number.isInteger(active.selectionEnd)
          ? [active.selectionStart, active.selectionEnd]
          : null,
      fieldValue = active && active.dataset?.persist ? active.value : null;
    const previousDock = preserve ? root.querySelector('.live-choice-dock') : null;
    const dockReading = previousDock
      ? { key: previousDock.dataset.choiceKey, scroll: previousDock.scrollTop }
      : null;
    const disclosureScope = runtime.detailFolds.scope;
    const restoreDisclosures = () => {
      if (disclosureScope !== runtime.detailFolds.scope) return;
      const dock = root.querySelector('.live-choice-dock');
      if (dockReading && dock?.dataset.choiceKey === dockReading.key) dock.scrollTop = dockReading.scroll;
    };
    const referenceFocus = preserve ? deps.entityPreviews.captureFocusWithin(root) : null;
    const restoreReferenceFocus = () => {
      if (!root.inert && disclosureScope === runtime.detailFolds.scope)
        deps.entityPreviews.restoreFocusWithin(root, referenceFocus);
    };
    navigationId ||=
      root.contains(active) &&
      active.matches('.sidebar-nav .nav-btn, .companion-tabs [data-action="navigate"]')
        ? active.dataset.id
        : null;
    const restoreNavigationFocus = () => {
      if (!navigationId || root.inert) return;
      root
        .querySelector(
          `.sidebar-nav [data-action="navigate"][data-id="${CSS.escape(navigationId)}"], .companion-tabs [data-action="navigate"][data-id="${CSS.escape(navigationId)}"]`,
        )
        ?.focus({ preventScroll: true });
    };
    const itineraryFocus =
      preserve && root.contains(active) && active?.dataset?.action?.startsWith('journey-itinerary-')
        ? {
            action: active.dataset.action,
            id: active.dataset.id || '',
            targetId: active.dataset.targetId || '',
            direction: active.dataset.direction || '',
            step: active.closest('[data-itinerary-step]')?.dataset.itineraryStep || '',
          }
        : null;
    const restoreItineraryFocus = () => {
      if (!itineraryFocus) return;
      const next = [...root.querySelectorAll('[data-action]')].find(
        (el) =>
          el.dataset.action === itineraryFocus.action &&
          (el.dataset.id || '') === itineraryFocus.id &&
          (el.dataset.targetId || '') === itineraryFocus.targetId &&
          (el.dataset.direction || '') === itineraryFocus.direction &&
          (el.closest('[data-itinerary-step]')?.dataset.itineraryStep || '') === itineraryFocus.step,
      );
      next?.focus({ preventScroll: true });
    };
    const openedDetails = captureDetailFolds(preserve);
    const scroll = root.querySelector('.content')?.scrollTop || 0;
    if (runtime.compact) {
      if (runtime.companionMaterialFolds.profileId !== deps.profile().id)
        runtime.companionMaterialFolds = { profileId: deps.profile().id, values: new Map() };
      else
        for (const detail of root.querySelectorAll('.companion-material details[data-compact-detail]'))
          runtime.companionMaterialFolds.values.set(detail.dataset.compactDetail, detail.open);
      const opened = new Set(
        [...root.querySelectorAll('[data-compact-detail][open]')].map((e) => e.dataset.compactDetail),
      );
      const compactScroll = root.querySelector('.compact-body')?.scrollTop || 0;
      replaceRoot(buildCompactPage());
      const navigation = root.querySelector('.companion-tabs');
      if (navigation) {
        navigation.setAttribute('role', 'navigation');
        navigation.setAttribute('aria-label', '随行页面');
        for (const button of navigation.querySelectorAll('[data-action="navigate"]')) {
          button.classList.add('compact-tab');
          button.classList.toggle('active', button.dataset.id === runtime.route);
          if (button.dataset.id === runtime.route) button.setAttribute('aria-current', 'page');
        }
      }
      if (
        runtime.companionMode === 'expanded' &&
        deps.availableIntentDrafts().length &&
        runtime.route !== 'journey'
      )
        root.querySelector('.compact-body')?.insertAdjacentHTML('afterbegin', intentDraftBanner());
      if (runtime.companionMode === 'expanded') dockLiveChoice(true);
      deps.syncItineraryIntentEditors();
      for (const el of root.querySelectorAll('[data-compact-detail]'))
        el.open = el.closest('.companion-material')
          ? runtime.companionMaterialFolds.values.get(el.dataset.compactDetail) === true
          : opened.has(el.dataset.compactDetail);
      if (preserve)
        for (const el of root.querySelectorAll('details[data-persist-detail]'))
          if (openedDetails.has(el.dataset.persistDetail))
            el.open = openedDetails.get(el.dataset.persistDetail);
      const body = root.querySelector('.compact-body');
      if (body) {
        body.scrollTop = compactScroll;
        body.setAttribute('role', 'main');
        body.setAttribute(
          'aria-label',
          navigation?.querySelector('[aria-current="page"]')?.textContent.trim() || '随行内容',
        );
      }
      if (focusId && runtime.companionMode === 'expanded') {
        const field = doc.getElementById(focusId);
        if (field) {
          if (fieldValue !== null && focusId !== 'note') field.value = fieldValue;
          field.focus();
          if (selection && typeof field.setSelectionRange === 'function')
            try {
              field.setSelectionRange(...selection);
            } catch {}
        }
      }
      restoreItineraryFocus();
      restoreNavigationFocus();
      restoreReferenceFocus();
      restoreDisclosures();
      if (disclosureScope === runtime.detailFolds.scope)
        deps.entityPreviews.restoreWithin(root, previewReading);
      return;
    }
    const sidebarScroll = root.querySelector('.sidebar-nav')?.scrollTop || 0;
    replaceRoot(
      `<div class="layout"><aside class="sidebar"><div class="brand"><img class="app-mark" src="../assets/icon.svg" alt=""><div><div class="brand-name">逸剑手札</div></div></div><nav class="sidebar-nav" aria-label="手札页面">${navigationView({ route: runtime.route, headings, icon, goalCount: deps.profile().goals.filter((g) => !deps.goalDone(g)).length })}</nav><div class="profile-box"><div class="avatar">侠</div><div class="profile-info"><strong>${esc(deps.profile().name)}</strong></div>${iconButton('profiles', 'person', '管理周目')}</div></aside><div class="workspace"><header class="titlebar topbar"><div class="row topbar-tools"><span data-save-health>${healthAlert()}</span><span data-update-badge>${deps.appUpdateViews.badge(runtime.environment.updates)}</span><button id="global-search-trigger" class="search-trigger" data-action="search">${icon('search')}搜索<kbd>Ctrl K</kbd></button>${deps.act('compact', '打开随行', 'btn soft', '', 'pin')}</div><div class="window-buttons">${iconButton('window-minimize', 'minus', '最小化窗口')}${iconButton('window-maximize', 'maximize', '最大化或还原窗口')}${iconButton('window-close', 'close', '关闭窗口', '', 'close')}</div></header><main class="content" aria-label="${esc(headings[runtime.route] || headings.home)}">${deps.availableJournalDrafts().length ? `<div class="notice mb">${deps.act('journal-drafts', `继续写记录 · ${deps.availableJournalDrafts().length} 份草稿`, 'text-btn')}</div>` : ''}${(pages[runtime.route] || homePage)()}</main></div></div>`,
    );
    root.querySelector('.sidebar-nav').scrollTop = sidebarScroll;
    if (deps.availableIntentDrafts().length && !['home', 'journey'].includes(runtime.route))
      root.querySelector('.content')?.insertAdjacentHTML('afterbegin', intentDraftBanner());
    dockLiveChoice();
    deps.syncItineraryIntentEditors();
    root.querySelector('.sidebar-nav .nav-btn.active')?.scrollIntoView({ block: 'nearest' });
    if (preserve) {
      for (const el of root.querySelectorAll('details[data-persist-detail]'))
        if (openedDetails.has(el.dataset.persistDetail))
          el.open = openedDetails.get(el.dataset.persistDetail);
      root.querySelector('.content').scrollTop = scroll;
    }
    if (focusId) {
      const next = doc.getElementById(focusId);
      if (next) {
        if (fieldValue !== null && next.dataset.persist && !['list-search', 'note'].includes(focusId))
          next.value = fieldValue;
        next.focus();
        if (selection && typeof next.setSelectionRange === 'function')
          try {
            next.setSelectionRange(...selection);
          } catch {}
      }
    }
    restoreItineraryFocus();
    restoreNavigationFocus();
    restoreReferenceFocus();
    restoreDisclosures();
    if (disclosureScope === runtime.detailFolds.scope)
      deps.entityPreviews.restoreWithin(root, previewReading);
  }

  function captureDetailFolds(preserve) {
    const p = deps.profile();
    const scope = JSON.stringify([
      p.id,
      runtime.route,
      p.referenceMode,
      p.saveSlot || '',
      runtime.state.settings.savePath || '',
    ]);
    if (!preserve || runtime.detailFolds.scope !== scope) {
      runtime.detailFolds = { scope, values: new Map() };
    } else {
      // A save that is still settling temporarily removes its task disclosures.
      // Retain absent keys until the same reading context becomes available again.
      for (const el of root.querySelectorAll('details[data-persist-detail]'))
        runtime.detailFolds.values.set(el.dataset.persistDetail, el.open);
    }
    return runtime.detailFolds.values;
  }

  function carryLiveChoice() {
    const dock = overlay.querySelector('.live-choice-dock');
    if (dock) root.querySelector(runtime.compact ? '.compact-body' : '.content')?.before(dock);
  }

  function dockLiveChoice(compact = false) {
    const row = currentFlow()?.decisions?.find((entry) => entry.live);
    const body = root.querySelector(compact ? '.compact-body' : '.content');
    const previous = overlay.querySelector('.live-choice-dock');
    const surface = overlay.querySelector('.drawer, .modal');
    if (!row || !body) {
      if (previous) {
        deps.entityPreviews.closeWithin(previous);
        previous.remove();
      }
      const obsolete = root.querySelector('.live-choice-dock');
      if (obsolete) {
        deps.entityPreviews.closeWithin(obsolete);
        obsolete.remove();
      }
      return;
    }
    const key = JSON.stringify([deps.profile().id, row.id, row.liveSequence]);
    const retained = previous?.dataset.choiceKey === key;
    const focus = retained ? deps.entityPreviews.captureFocusWithin(previous) : null;
    const preview = retained ? deps.entityPreviews.captureWithin(previous) : null;
    const folds = retained
      ? new Map(
          [...previous.querySelectorAll('details[data-persist-detail]')].map((el) => [
            el.dataset.persistDetail,
            el.open,
          ]),
        )
      : null;
    const cards = [...root.querySelectorAll('[data-flow-decision]')].filter(
      (card) => card.dataset.flowDecision === row.id,
    );
    const dock = root.querySelector('.live-choice-dock') || doc.createElement('section');
    dock.className = 'live-choice-dock';
    dock.dataset.choiceKey = key;
    dock.dataset.flow = '';
    dock.setAttribute('aria-label', '当前关键选择');
    // Keep one canonical card outside the reading scroller, including on flow pages.
    if (cards.length) {
      dock.appendChild(cards[0]);
      for (const duplicate of cards.slice(1)) duplicate.remove();
    } else dock.innerHTML = deps.flowViews.choice(row, { compact });
    for (const section of root.querySelectorAll('.flow-current-decisions'))
      if (!section.querySelector('[data-flow-decision]')) section.remove();
    body.before(dock);
    if (surface) {
      if (previous) {
        deps.entityPreviews.closeWithin(previous);
        previous.remove();
      }
      surface.prepend(dock);
      if (folds) {
        for (const el of dock.querySelectorAll('details[data-persist-detail]'))
          if (folds.has(el.dataset.persistDetail)) el.open = folds.get(el.dataset.persistDetail);
        dock.scrollTop = previous.scrollTop;
        deps.entityPreviews.restoreFocusWithin(dock, focus);
        deps.entityPreviews.restoreWithin(dock, preview);
      }
    }
  }

  function currentFlow() {
    const flow = runtime.compact ? runtime.companionData?.flow : runtime.environment?.flow;
    return flow?.profileId === deps.profile().id ? flow : null;
  }

  function databaseView() {
    return deps.gameViews.page(
      runtime.gameIndex,
      runtime.query,
      runtime.databaseKind,
      runtime.databaseType,
      runtime.databasePage,
      deps.searchQuestStatuses(),
    );
  }

  function recipeQuantity() {
    const field = doc.querySelector('#recipe-quantity'),
      n = Number(field?.value ?? '1');
    if (field?.validity.badInput || !Number.isSafeInteger(n) || n < 1 || n > 999)
      throw Error('制作次数须为 1 至 999');
    return n;
  }

  function compactPage() {
    doc.body.classList.add('companion');
    doc.body.classList.toggle('passive', runtime.companionMode === 'hint');
    if (runtime.companionMode === 'hint') return deps.companionViews.passive(runtime.companionData);
    const frame = (body) =>
      deps.companionViews.frame(
        body,
        healthAlert(),
        ['home', 'duels', 'database', 'saves', 'recipe-discovery'].includes(runtime.route) ||
          (runtime.route === 'journal' && (runtime.journalView.trash || runtime.journalView.revisions))
          ? ''
          : headings[runtime.route],
      );
    const sourceErrors = `${runtime.companionData?.error ? notice(runtime.companionData.error) : ''}${runtime.companionData?.windowError ? notice('窗口跟随暂不可用：' + runtime.companionData.windowError) : ''}`;
    if (runtime.route === 'settings') return frame(settingsPage());
    if (runtime.route === 'materials') return frame(compactMaterialsPage());
    if (runtime.route === 'duels') return frame(duelsPage());
    if (runtime.route === 'database') return frame(databaseView());
    if (runtime.route === 'library') return frame(libraryPage());
    if (runtime.route === 'recipe-discovery') return frame(recipeDiscoveryPage());
    if (runtime.route === 'saves') return frame(compactSavesPage());
    if (runtime.route === 'journey') return frame(journeyPage());
    if (runtime.route === 'checklist') return frame(checklistPage());
    if (runtime.route === 'journal') return frame(journalPage());
    if (runtime.route === 'world') return frame(worldPage());
    if (runtime.route === 'goals') return frame(goalsPage());
    const list = pending().slice(0, 5);
    const undo =
      runtime.compactUndo?.profileId === deps.profile().id
        ? `<div class="notice"><span>已完成：${esc(runtime.compactUndo.title)}</span>${deps.act('compact-undo', '撤销这次完成', 'text-btn')}</div>`
        : '';
    const personalGoals = deps.orderedGoals().filter((g) => !deps.goalDone(g));
    const p = deps.profile();
    const hasPersonal =
      undo ||
      personalGoals.length ||
      p.notes ||
      p.stageConfirmed ||
      p.stage > 0 ||
      Object.keys(p.checks || {}).length ||
      runtime.companionData?.itinerary?.steps.length ||
      runtime.companionData?.nextActions?.some((action) => action.kind !== 'quest') ||
      runtime.companionData?.materials?.recipes?.length ||
      runtime.companionData?.materialsCompleted;
    const personal = `<details class="flow-personal" data-compact-detail="flow-personal"><summary>个人目标、行程与备料</summary><div class="row wrap">${deps.act('navigate', '备料清单', 'text-btn', 'materials', 'bag')}${deps.act('navigate', '地图', 'text-btn', 'world', 'map')}</div>${runtime.companionData?.itinerary?.steps.length ? deps.companionViews.actions(runtime.companionData) : ''}${undo}<h3 class="companion-section">我的目标</h3>${
      personalGoals
        .map(
          (g) =>
            `<div class="compact-goal"><div class="row"><button class="check" data-action="goal-toggle" data-id="${g.id}" aria-label="完成目标 ${esc(g.title)}"></button><strong>${esc(g.title)}</strong>${iconButton('goal-pin', 'pin', (g.pinned ? '取消优先提示 ' : '优先提示 ') + g.title, g.id)}</div>${g.source ? deps.act('goal-source', '查看当前详情', 'text-btn', g.id, 'book') : ''}${g.detail ? `<details data-compact-detail="${esc(g.id)}"><summary>添加时的备忘（不自动更新）</summary><p class="preserve-text">${esc(g.detail)}</p></details>` : ''}</div>`,
        )
        .join('') || '<p class="small muted">暂无目标</p>'
    }${!runtime.companionData?.itinerary?.steps.length ? deps.companionViews.actions(runtime.companionData) : ''}${deps.companionViews.materials(runtime.companionData)}<h3 class="companion-section">${esc(deps.stageTitle())}</h3><p class="small muted">手动阶段的精选清单</p>${list.map(checkRow).join('')}${deps.profile().notes ? `<details class="compact-note" data-compact-detail="note"><summary>江湖随手记</summary><p class="preserve-text">${esc(deps.profile().notes)}</p></details>` : ''}</details>`;
    return frame(
      `${sourceErrors}${deps.flowViews.panel(currentFlow(), { compact: true, sections: runtime.state.settings.companionSections })}${hasPersonal ? personal : ''}`,
    );
  }

  function compactSavesPage() {
    const backups = runtime.environment.backups || [];
    const row = (b) =>
      `<div class="compact-backup-row"><div><strong>${esc(b.label)}</strong><span class="small muted">${when(b.createdAt)}</span></div>${deps.act('backup-preview', '查看副本', 'btn', b.id, 'eye')}</div>`;
    return `<div class="companion-save-tools">${deps.act('backup', '创建备份', 'btn primary', '', 'download')}${deps.saveReviewActions(true)}</div>${restoreRecoveryBanner()}${backupCareBanner()}${runtime.environment.saves?.error ? notice(runtime.environment.saves.error) : ''}${runtime.environment.autoError && !runtime.environment.backupInventoryError ? notice(runtime.environment.autoError) : ''}${timelinePanel()}${deps.backupViews.anomalies(runtime.environment.backupAnomalies || [])}<details data-persist-detail="compact-backups" open><summary>存档备份 · ${runtime.environment.backupInventoryError ? '数量待核对' : backups.length || '暂无'}</summary>${runtime.environment.backupInventoryError ? deps.backupViews.unavailable(runtime.environment.backupInventoryError, runtime.environment.backupRoot) : backups.slice(0, 6).map(row).join('')}${backups.length > 6 ? `<details><summary>更早的 ${backups.length - 6} 份</summary>${backups.slice(6).map(row).join('')}</details>` : ''}<div class="row between mt"><span>自动备份 · ${backupStatus()}</span><button role="switch" aria-checked="${runtime.state.settings.autoBackup}" aria-label="自动备份" class="switch ${runtime.state.settings.autoBackup ? 'on' : ''}" data-action="auto-backup"></button></div></details>${!runtime.environment.saves?.path ? deps.act('choose-saves', '连接存档目录', 'btn', '', 'folder') : ''}`;
  }

  function compactMaterialsPage() {
    const own = deps.companionViews.materials(runtime.companionData, { managementLink: false });
    return `${taskMaterialsSection(true)}<details class="companion-crafting" data-persist-detail="compact-own-crafting"><summary>我的制作</summary>${own || '<p class="small muted">还没有制作清单。</p>'}${deps.act('main-materials', '打开制作与留用管理', 'btn soft', '', 'external')}</details>`;
  }

  function materialPage() {
    const p = deps.profile(),
      selected = p.craftPlans?.find((x) => x.id === p.activeCraftPlanId);
    const draftReservation = !p.craftList?.length
      ? ''
      : selected?.done
        ? `<p class="save-note">正在查看已完成计划，编辑清单不再预留材料。重新打开该计划后，按原先的预留规则核对。</p>${deps.act('craft-plan-complete', '重新打开这份计划', 'btn soft', selected.id, 'refresh')}`
        : deps.act(
            'craft-draft-reserve',
            p.reserveCraftDraft === false ? '预留清单材料' : '已预留清单材料 · 释放',
            'text-btn',
            '',
            'shield',
          );
    const rows = (p.craftPlans || [])
      .map((plan) => {
        const contents = deps.craftRecipeSummary(plan.list),
          context = plan.name + '，' + contents,
          button = (action, label, cls, glyph) =>
            deps.act(action, label, cls, plan.id, glyph, label + '：' + context);
        return `<div class="backup-row" data-craft-plan-id="${esc(plan.id)}"><div class="spacer"><h3>${esc(plan.name)}</h3><p data-craft-plan-contents>${deps.craftRecipeLinks(plan.list)}</p><p>${plan.list.length} 种配方 · ${plan.done ? '个人已制作完成 · 用料已释放' : plan.reserved === false ? '尚未预留材料' : '按本周目规则预留'} · ${when(plan.updatedAt)}</p></div>${button('craft-plan-open', '打开', 'btn', 'book')}${button('craft-plan-complete', plan.done ? '重新打开计划' : '完成整份计划…', 'btn soft', plan.done ? 'refresh' : 'check')}${button('craft-plan-copy', '另存一份', 'text-btn', 'plus')}${!plan.done ? button('craft-plan-reserve', plan.reserved === false ? '保留材料' : '释放计划用量', 'text-btn', 'shield') : ''}${iconButton('craft-plan-remove', 'trash', '移除制作计划：' + context, plan.id)}</div>`;
      })
      .join('');
    const plans = `<section class="card mb craft-plan-panel"><div class="card-header"><h2>我的制作计划</h2><div class="row wrap">${selected?.done ? '' : draftReservation}${(p.craftList || []).length ? deps.act('craft-plan-dialog', selected ? '保存为新计划' : '保存当前清单', 'btn soft', '', 'plus') + (selected ? deps.act('craft-plan-dialog', '更新「' + selected.name + '」', 'btn', selected.id, 'edit') : '') : ''}</div></div>${selected?.done ? draftReservation : ''}${rows || (p.craftList?.length ? '' : '<p class="small muted">暂无制作计划</p>')}${p.previousCraftList ? deps.act('craft-draft-restore', '找回上一次编辑清单 · ' + p.previousCraftList.length + ' 种配方', 'text-btn', '', 'refresh') : ''}</section>`;
    return (
      taskMaterialsSection() +
      deps.journeyTrashViews.entry(p) +
      deps.recipeDiscoveryViews.entry() +
      deps.materialViews.page(
        runtime.gameIndex,
        p,
        runtime.materialView,
        deps.readableSaves(),
        p.craftList?.length || p.craftPlans?.length || p.previousCraftList ? plans : '',
      ) +
      allocationLedger()
    );
  }

  function taskMaterialsSection(compact = false) {
    const flow = currentFlow();
    return `<section class="task-material-page" data-flow>${deps.flowViews.taskMaterials(flow, { compact })}</section>`;
  }

  function materialBudgetContext() {
    const view = runtime.materialView;
    const referenceName =
      view.referenceName === undefined ? undefined : view.follow ? '@latest' : view.referenceName || '';
    const ready =
      view.result &&
      !view.loading &&
      view.profileId === deps.profile().id &&
      JSON.stringify(view.resultList) === JSON.stringify(deps.profile().craftList || []) &&
      view.resultChoices === JSON.stringify(deps.profile().craftChoices || {}) &&
      view.resultIntent === deps.planningIntentSignature() &&
      (view.result.reference?.name || '') === (view.referenceName || '');
    return {
      summary: ready
        ? view.result.sharedBudget
        : referenceName === undefined && runtime.environment.goalProfileId === deps.profile().id
          ? runtime.environment.allocations
          : null,
      referenceName,
    };
  }

  function allocationLedger() {
    const { summary } = materialBudgetContext();
    return `<section class="card mt"><h2>物资用途</h2><p class="save-note">手动保留与各项任务用量分别记录并合计扣除，赠礼和制作使用同一份可用库存。先满足手动留用，再按任务记录顺序展示已分配量。已完成任务的预留仍保留记录，切换到较早存档会重新核对。</p>${
      (deps.profile().allocations || [])
        .map((owner) => {
          const progress = summary?.owners?.find((a) => a.questId === owner.questId);
          const name =
            runtime.gameIndex.world.quests.find((q) => q.id === owner.questId)?.name || owner.questId;
          return `<details class="detail-block"><summary>${esc(name)} · ${esc(progress?.status || '进度待核对 · 继续保留')}</summary>${deps.act('world-quest', '查看任务', 'text-btn', owner.questId, 'book')}${Object.entries(
            owner.items,
          )
            .map(([id, count]) => {
              const assigned = progress?.itemAllocations?.find((a) => a.id === Number(id));
              return `<div class="row wrap"><span class="spacer">${deps.gameViews.byId(runtime.gameIndex, 'item-' + id) ? deps.act('database-detail', esc(deps.gameViews.byId(runtime.gameIndex, 'item-' + id).name), 'text-btn', 'item-' + id) : '物品资料待补充'}</span><span class="small muted">${progress?.complete ? '已完成 · 不占用' : assigned?.allocated === null || !assigned ? '分配量待核对' : '已分配 ' + assigned.allocated + ' · 预留还缺 ' + assigned.missing}</span><label class="quantity-label">保留 <input id="allocation-${owner.questId}-${id}" type="number" min="0" max="999999" step="1" value="${count}" aria-label="${esc(name)}保留数量"></label>${deps.act('allocation-edit', '保存', 'btn', owner.questId + ':' + id, 'check')}</div>`;
            })
            .join(
              '',
            )}${deps.act('allocation-remove', '释放这项任务的预留', 'text-btn', owner.questId, 'trash')}</details>`;
        })
        .join('') || '<p class="small muted">在任务所需物品旁点击预留，即可按任务记录用途。</p>'
    }</section>${deps.resourcePriorityViews.entry(summary)}${craftBudgetLedger(summary)}`;
  }

  function craftBudgetLedger(summary) {
    if (!summary?.crafts?.length) return '';
    const materialLabel = (m) =>
      (m.ids || [])
        .map((id) => {
          const entry = deps.gameViews.byId(runtime.gameIndex, 'item-' + id);
          return entry ? deps.act('database-detail', esc(entry.name), 'text-btn', entry.id) : esc(m.name);
        })
        .join(' / ') || esc(m.name);
    return `<section class="card mt"><h2>制作计划已占用的库存</h2>${craftMoneyNotice(summary, esc)}<p class="save-note">${esc(summary.processingNotice || '制作与赠礼共用有限库存。')}</p><p class="small">全部用途：直接材料还差 ${summary.directMissingTotal ?? '待核对'} 件 · 按加工安排的原料还差 ${summary.baseMaterialMissingTotal ?? '待核对'} 件。两个数量分别表示直接材料与展开原料，不能相加。</p>${summary.crafts
      .map(
        (
          plan,
          i,
        ) => `<details class="detail-block"><summary>${i + 1}. ${esc(plan.name)}</summary>${plan.materials.map((m) => `<div class="world-rule"><span>${materialLabel(m)}</span><span>直接需 ${m.count} · ${m.missing === null ? '库存待核对' : '已分配 ' + m.allocation.reduce((sum, a) => sum + a.count, 0) + ' · 还缺 ' + m.missing}</span></div>`).join('')}
    ${plan.processing ? `<h3>加工另占用的真实库存</h3>${plan.processingAllocation.map((a) => `<div class="world-rule"><span>${deps.act('database-detail', esc(deps.gameViews.byId(runtime.gameIndex, 'item-' + a.id)?.name || a.id), 'text-btn', 'item-' + a.id)}</span><span>${a.count} 件</span></div>`).join('') || '<p class="small muted">没有另外分配加工原料</p>'}<p class="small">原料还缺 ${plan.processing.rawMissingTotal ?? '待核对'} 件 · 先加工 ${plan.processing.workRemaining.processing} 次 · 再制作 ${plan.processing.workRemaining.final} 次</p><p class="save-note">预计产物尚须完成制作，不算当前库存，不会供其他计划或赠礼使用。</p>` : ''}
    ${plan.id === '@draft' ? deps.act('craft-draft-reserve', '释放编辑清单用量', 'text-btn', '', 'shield') : plan.id === '@recipe-goals' ? deps.act('navigate', '管理制作目标', 'text-btn', 'goals', 'target') : deps.act('craft-plan-reserve', '释放这份计划用量', 'text-btn', plan.id, 'shield')}</details>`,
      )
      .join('')}</section>`;
  }

  function renderResourcePriorityDialog() {
    const draft = runtime.resourcePriorityDraft;
    if (
      !draft ||
      runtime.currentDrawer?.type !== 'resource-priority' ||
      runtime.currentDrawer.draft !== draft
    )
      return;
    deps.modal(
      '先支持哪项打算',
      '',
      deps.resourcePriorityViews.editor(draft, runtime.gameIndex),
      draft.loading || !draft.preview
        ? '<button class="btn primary" disabled>确认这份顺序</button>'
        : deps.act('resource-priority-save', '确认这份顺序', 'btn primary', '', 'check'),
      true,
    );
    overlay.querySelector('.modal')?.classList.add('resource-priority-modal');
  }

  async function previewResourcePriority(order, initial = false, context = null) {
    if (initial) {
      deps.closeOverlay();
      runtime.resourcePriorityDraft = {
        profileId: deps.profile().id,
        order: [...order],
        referenceName: context?.referenceName,
        owners: Object.fromEntries((context?.summary?.priorityOwners || []).map((row) => [row.id, row])),
        labels: Object.fromEntries(
          (context?.summary?.priorityOwners || []).map((row) => [
            row.id,
            row.name + (row.description ? ' · ' + row.description : ''),
          ]),
        ),
        preview: null,
        loading: true,
        error: '',
      };
      deps.rememberDrawer({ type: 'resource-priority', draft: runtime.resourcePriorityDraft });
    }
    const draft = runtime.resourcePriorityDraft;
    if (!draft) return;
    const token = ++runtime.resourcePriorityRequest;
    draft.order = [...order];
    draft.loading = true;
    draft.error = '';
    renderResourcePriorityDialog();
    try {
      const result = await deps.call('resourcePriorityPreview', draft.profileId, order, draft.referenceName);
      if (
        token !== runtime.resourcePriorityRequest ||
        runtime.resourcePriorityDraft !== draft ||
        deps.profile().id !== draft.profileId
      )
        return;
      draft.order = [...order];
      draft.preview = result;
      draft.owners = { ...draft.owners, ...Object.fromEntries(result.changes.map((row) => [row.id, row])) };
      draft.labels = {
        ...draft.labels,
        ...Object.fromEntries(
          result.changes.map((row) => [row.id, row.name + (row.description ? ' · ' + row.description : '')]),
        ),
      };
    } catch (e) {
      if (token !== runtime.resourcePriorityRequest || runtime.resourcePriorityDraft !== draft) return;
      draft.preview = null;
      draft.error = e.message;
    } finally {
      if (token === runtime.resourcePriorityRequest && runtime.resourcePriorityDraft === draft) {
        draft.loading = false;
        renderResourcePriorityDialog();
      }
    }
  }

  function craftPlanModal(
    id = '',
    list = deps.profile().craftList || [],
    addGoal = false,
    name = '',
    choices = deps.profile().craftChoices || {},
    savedDraft = null,
  ) {
    const plan = deps.profile().craftPlans?.find((x) => x.id === id);
    runtime.craftPlanDraft = {
      id,
      profileId: deps.profile().id,
      list: list.map((line) => ({ ...line })),
      choices: { ...choices },
    };
    deps.modal(
      plan ? '更新制作计划' : '保存制作计划',
      '配方和制作次数会独立保存，修改编辑清单不会改变其他计划。',
      `<div class="field"><label for="craft-plan-name">计划名称</label><input id="craft-plan-name" maxlength="80" value="${esc(name || plan?.name || '出发前的制作计划')}" placeholder="例如：武当山出发前的装备"></div><p>${list.length} 种配方</p><p data-craft-plan-contents>${deps.craftRecipeLinks(list)}</p><label><input id="craft-plan-goal" type="checkbox" ${addGoal ? 'checked' : ''}> 同时加入行囊目标</label><label><input id="craft-plan-reserved" type="checkbox" ${(plan ? plan.reserved !== false : deps.profile().reserveCraftDraft !== false) ? 'checked' : ''}> 为计划保留材料，赠礼时扣除</label>`,
      deps.act('craft-plan-save', '保存计划', 'btn primary', '', 'check'),
    );
    doc.querySelector('#craft-plan-name')?.focus();
    if (savedDraft) writeIntentValues('craft-plan', savedDraft.values, overlay);
    deps.activateIntentEditor(
      'craft-plan',
      id,
      { list: runtime.craftPlanDraft.list, choices: runtime.craftPlanDraft.choices },
      savedDraft,
    );
  }

  function recipeDiscoveryPage() {
    const view = runtime.recipeDiscoveryView;
    return deps.recipeDiscoveryViews.page(
      view.result && { ...view.result, filters: view.options },
      view,
      runtime.gameIndex,
      deps.profile(),
    );
  }

  function worldPage() {
    return deps.worldViews.page(runtime.gameIndex, runtime.worldView, deps.readableSaves());
  }

  function duelsPage() {
    return (
      deps.flowViews.stateNotice(currentFlow()) +
      deps.duelViews.page(currentFlow(), {
        compact: runtime.compact,
        scope: deps.profile().id,
        npcProgress: runtime.npcProgressView,
      })
    );
  }

  function journalPage() {
    if (runtime.journalView.revisions)
      return deps.eventJournalViews.revisions(deps.profile(), runtime.journalView);
    if (runtime.journalView.trash)
      return deps.eventJournalViews.trash(deps.profile(), runtime.journalView, deps.journalIndex());
    return (
      deps.eventJournalViews.drafts(deps.availableJournalDrafts()) +
      deps.eventJournalViews.page(deps.profile(), runtime.journalView, deps.journalIndex())
    );
  }

  function intentDraftBanner() {
    return `<div class="notice mb">${deps.act('intent-drafts', `继续未完成安排 · ${deps.availableIntentDrafts().length} 份草稿`, 'text-btn')}</div>`;
  }

  function noteBlock() {
    return `<div class="note-paper"><div class="row between wrap"><h3>江湖随手记</h3>${deps.act('navigate', '逐条记录与回顾', 'text-btn', 'journal', 'feather')}</div><textarea id="note" data-persist="note" data-profile-id="${esc(deps.profile().id)}" maxlength="20000" aria-label="江湖随手记" placeholder="随手记…">\n${esc(runtime.drafts.get(deps.profile().id) ?? deps.profile().notes)}</textarea><div id="note-status" class="note-footer">${runtime.drafts.has(deps.profile().id) ? '正在保存…' : '已保存到本机'}</div>${deps.act('note-history', '找回旧内容 · ' + (deps.profile().noteRevisions?.length || 0), 'text-btn', '', 'archive')}<details class="small"><summary>旧内容保留规则</summary><p class="save-note">自动保留最近 20 份非空旧内容；连续编辑每隔 5 分钟留一份，清空或恢复前立即保留。更早的内容可通过导出手札备份另行保存。</p></details></div>`;
  }

  function pending() {
    if (deps.profile().stageConfirmed === false) return [];
    const p = deps.profile();
    return runtime.catalog.entries
      .filter((e) => e.checklist && !p.checks[e.id] && e.stage <= p.stage)
      .sort((a, b) => Number(!!b.checkpoint) - Number(!!a.checkpoint) || b.stage - a.stage);
  }

  function checkRow(e) {
    const done = deps.profile().checks[e.id] === 'done';
    return `<div class="check-row ${done ? 'done' : ''}"><button class="check ${done ? 'checked' : ''}" data-action="check" data-id="${e.id}" aria-label="${done ? '取消完成' : '标记完成'} ${esc(e.title)}">${done ? icon('check') : ''}</button><div class="check-body"><div class="check-title">${deps.entityReferences.text(e.title)}</div><div class="check-description">${deps.entityReferences.text(e.location)}</div></div>${e.checkpoint ? pill('核对时机', 'orange') : pill(e.kind)}${iconButton('detail', 'chevron', '查看线索', e.id)}</div>`;
  }

  function pageActions(buttons = '') {
    return buttons ? `<div class="page-actions">${buttons}</div>` : '';
  }

  function startPanel() {
    const connected = !!runtime.state.settings.savePath && runtime.environment.saves.files.length > 0;
    const readable = runtime.environment.saves.files.some((f) => f.metadata);
    const enabled = runtime.environment.timeline?.enabled;
    const warning = runtime.environment.health?.protection?.warning;
    const sourceUnavailable =
      !!runtime.state.settings.savePath &&
      !!runtime.environment.saves.error &&
      !enabled &&
      !runtime.environment.timeline?.error &&
      !runtime.environment.timeline?.pending &&
      !runtime.environment.timeline?.busy &&
      !runtime.environment.timeline?.quiescing &&
      !runtime.environment.recovery &&
      !runtime.environment.health?.quitting;
    const detectedSource =
      sourceUnavailable && runtime.environment.detected.length === 1 ? runtime.environment.detected[0] : '';
    const pathIssue = runtime.environment.timeline?.pathIssue || '';
    const preparationFailed = !!runtime.assistanceError && !enabled && !warning;
    const supported =
      runtime.environment.game.installed &&
      runtime.environment.game.build === runtime.gameIndex.build &&
      !pathIssue;
    const offered = runtime.state.settings.offerAutoSaveOnStart !== false;
    const action = sourceUnavailable
      ? detectedSource
        ? 'reconnect-detected'
        : 'choose-saves'
      : warning
        ? 'navigate'
        : !pathIssue && (preparationFailed || (connected && supported && !enabled && offered))
          ? 'start-assistance'
          : 'launch';
    const title = sourceUnavailable
      ? '先前的存档目录暂不可用'
      : warning
        ? '有一项存档保护需要核对'
        : preparationFailed
          ? '自动存档暂未准备好'
          : enabled
            ? '自动存档已开启，继续出发吧'
            : connected
              ? runtime.environment.recent
                ? '已连接本机进度'
                : '查询与备份已准备好，可以直接用了'
              : '先逛江湖，手札会帮你留意进度';
    const message = sourceUnavailable
      ? `图鉴、攻略和已有备份仍可使用。${detectedSource ? '已找到本机存档，点击即可重新连接。' : runtime.environment.detected.length > 1 ? '检测到了多个账户，可在下面选一次；也可重新选择目录。' : '可以直接重新选择本机存档目录。'}`
      : warning
        ? runtime.environment.health.protection.reason
        : preparationFailed
          ? runtime.assistanceError + '。查询与已有备份仍然可用。'
          : enabled
            ? '进入游戏存档后自动留住进度；查询、备料和历史都已准备好。'
            : connected
              ? `${readable ? '存档回顾、任务查询和备料现在就能使用。' : '已找到存档文件，但暂时无法读取进度和库存。图鉴、任务资料与完整备份仍可使用；可在游戏里重新保存后刷新，或核对存档目录与游戏版本。'}${runtime.state.settings.autoBackup ? '完整备份已自动开启。' : '沿用你之前的备份设置。'}${supported ? (offered ? '点击开始游戏，可一次开启自动存档。' : '开始游戏会直接启动；自动存档可稍后开启。') : ''}`
              : runtime.environment.detected.length > 1
                ? '检测到多个账户，登录 Steam 后会自动识别；也可以在这里选一次账户。'
                : runtime.environment.journalRecovery?.needsSaveConfirmation
                  ? '手札已经恢复，图鉴、记录和规划可直接使用。请先明确选择本机存档目录，再接入已保存进度。'
                  : '图鉴和攻略可以直接查。游戏里保存一次后，手札会自动寻找本机存档。';
    const healthy =
      connected && readable && !sourceUnavailable && !warning && !preparationFailed && !pathIssue;
    if (healthy)
      return `<section class="start-actions" aria-label="直接开始"><button class="btn primary" data-action="${action}" ${runtime.startingAssistance ? 'disabled' : ''}>${icon('game')}${runtime.startingAssistance ? '正在准备…' : '开始游戏'}</button></section>`;
    return `<section class="card mb start-panel${healthy ? ' start-panel-compact' : ''}" aria-label="直接开始"><div class="row between wrap"><div class="spacer"><h2>${icon('shield')} ${title}</h2><p class="small muted">${esc(message)}</p></div><button class="btn primary" data-action="${action}" ${sourceUnavailable ? (detectedSource ? `data-id="${esc(detectedSource)}"` : '') : warning ? 'data-id="saves"' : ''} ${runtime.startingAssistance ? 'disabled' : ''}>${icon(sourceUnavailable ? 'folder' : warning ? 'shield' : 'game')}${runtime.startingAssistance ? '正在准备…' : sourceUnavailable ? (detectedSource ? '重新连接存档' : '重新选择存档目录') : warning ? '查看存档匣' : preparationFailed && !pathIssue ? '重新准备' : '开始游戏'}</button>${sourceUnavailable || warning || (preparationFailed && !pathIssue) ? deps.act('launch', '开始游戏', 'btn', '', 'game') : ''}${deps.act('navigate', '查询图鉴', 'btn', 'database', 'book')}</div>${!connected && runtime.environment.detected.length > 1 ? `<label class="small">这次使用的账户 <select id="detected-save" class="input" aria-label="选择游戏账户"><option value="">自动识别 Steam 账户</option>${runtime.environment.detected.map((p) => `<option value="${esc(p)}">账户 ${esc(p.split(/[\\/]/).at(-2))}</option>`).join('')}</select></label>` : ''}<details data-persist-detail="home-start"><summary>连接与偏好</summary><p class="small muted">默认跟随最近保存的进度，开启游戏内轻提示并保持静音。备料、收藏、笔记和显示位置都可以以后再调整。${pathIssue ? esc(pathIssue) : connected && !supported ? '当前游戏的自动存档尚未适配，存档回顾和完整备份仍可使用。' : '自动存档首次开启只需确认一次，之后沿用；更换账户或游戏版本时会重新核对。'}</p><div class="row wrap">${connected && supported && !enabled ? deps.act('start-assistance', '开启自动存档', 'text-btn', '', 'shield') : ''}${deps.act('navigate', '查看存档与历史', 'text-btn', 'saves', 'clock')}${deps.act('navigate', '调整偏好', 'text-btn', 'settings', 'settings')}${!connected ? deps.act('choose-saves', '手动找存档', 'text-btn', '', 'folder') : ''}</div></details></section>`;
  }

  function recoveryConnectionNotice() {
    if (!runtime.environment.journalRecovery?.needsSaveConfirmation) return '';
    return `<section class="card mb" aria-label="恢复后的本机连接"><h2>手札已恢复，请重新确认本机连接</h2><p>原来的资料和连接记录已保留。旧机器的存档目录与自动存读档授权没有沿用；离线查询、记录和规划现在就能用。</p><div class="row wrap">${deps.act('choose-saves', '选择本机存档目录', 'btn primary', '', 'folder')}${deps.act('folder', '查看保留的原始资料', 'btn', 'data', 'folder')}</div><p class="save-note">选择目录后可核对本机已保存进度。原生自动存读档仍需要你另行启用与确认。</p></section>`;
  }

  function homePage() {
    const goals = deps.orderedGoals().filter((g) => !deps.goalDone(g));
    const start = startPanel();
    const quickStart = start.startsWith('<section class="start-actions"');
    return `${recoveryConnectionNotice()}${pageActions(quickStart ? start : '')}${quickStart ? '' : start}${runtime.environment.preferredSaveMissing ? notice('所选进度暂不可读，请在设置中重新选择。', true) : ''}${deps.flowViews.panel(currentFlow(), { summary: true })}${deps.intentDraftViews.panel(deps.availableIntentDrafts(), runtime.gameIndex, false, '', deps.profile())}<details class="home-optional card" data-persist-detail="home-personal"><summary>我的安排${goals.length ? ' · ' + goals.length + ' 项目标' : ''}</summary>${homeJourney()}<div class="dashboard-grid"><section class="card"><div class="card-header"><h2>个人目标</h2>${deps.act('goal-add', '添加', 'text-btn', '', 'plus')}</div>${goals.slice(0, 4).map(goalRow).join('') || '<p class="small muted">暂无目标</p>'}${goals.length > 4 ? deps.act('navigate', '全部目标', 'text-btn', 'goals') : ''}</section>${noteBlock()}</div>${deps.recipeDiscoveryViews.entry()}</details>`;
  }

  function stageStrip() {
    return `<div class="stage-strip">${runtime.catalog.stages.map((s) => `<button class="stage-step ${s.id === deps.profile().stage && deps.profile().stageConfirmed !== false ? 'active' : s.id < deps.profile().stage ? 'past' : ''}" data-action="stage-change" data-id="${s.id}" title="${esc(s.sub)}"><span class="stage-dot">${s.id + 1}</span><span>${s.short}</span></button>`).join('')}</div>`;
  }

  function checklistPage() {
    return `${deps.flowViews.panel(currentFlow())}<details class="card flow-legacy" data-persist-detail="flow-legacy"><summary>手动精选清单与旧阶段记录</summary>${legacyChecklistPage()}</details>`;
  }

  function legacyChecklistPage() {
    const selectedFilter =
      runtime.filter === 'current' && deps.profile().stageConfirmed === false ? 'all' : runtime.filter;
    let list = runtime.catalog.entries.filter((e) => e.checklist);
    if (selectedFilter === 'current')
      list = list.filter(
        (e) =>
          e.stage === deps.profile().stage ||
          (e.stage < deps.profile().stage && e.checkpoint && !deps.profile().checks[e.id]),
      );
    if (selectedFilter === 'pending') list = list.filter((e) => !deps.profile().checks[e.id]);
    if (selectedFilter === 'done') list = list.filter((e) => deps.profile().checks[e.id] === 'done');
    if (selectedFilter === 'skip') list = list.filter((e) => deps.profile().checks[e.id] === 'skip');
    if (runtime.query) list = list.filter(matchesQuery);
    return `${pageActions(deps.act('stage', '调整当前进度', 'btn', '', 'edit'))}${stageStrip()}${notice(deps.profile().stageConfirmed === false ? '尚未标记主线阶段；可先浏览精选提醒并勾选。需要按阶段筛选时，再点「调整当前进度」。' : '阶段由你手动选择。这里只列精选提醒；较早阶段的未处理条目会保留供核对，不代表已经错过。', true)}<div class="toolbar">${[
      ['current', '当前阶段'],
      ['pending', '全部待办'],
      ['done', '已完成'],
      ['skip', '暂不做'],
      ['all', '全部'],
    ]
      .map(
        ([id, label]) =>
          `<button class="chip ${selectedFilter === id ? 'active' : ''}" data-action="filter" data-id="${id}">${label}</button>`,
      )
      .join(
        '',
      )}<span class="spacer"></span>${searchInput('搜索人物、任务或地点')}${pill(`${list.length} 项`)}</div><div class="entry-list">${list.length ? list.map(entryRow).join('') : empty('这里暂时没有条目', '可以切换筛选、清空搜索，或在行囊目标里补充自己的计划。')}</div><p class="scroll-hint">勾选只更新手札记录，不会改变游戏里的任务状态。</p>`;
  }

  function entryRow(e) {
    const status = deps.profile().checks[e.id];
    return `<article class="entry-row ${status === 'done' ? 'done' : ''}"><button class="check ${status === 'done' ? 'checked' : ''}" data-action="check" data-id="${e.id}" aria-label="${status === 'done' ? '取消完成' : '标记完成'} ${esc(e.title)}">${status === 'done' ? icon('check') : ''}</button><div class="entry-main"><div class="row"><h3 class="check-title">${deps.entityReferences.text(e.title)}</h3>${e.checkpoint ? pill('时机提醒', 'orange') : ''}${status === 'skip' ? pill('暂不做') : ''}</div><div class="entry-meta"><span>${deps.entityReferences.text(e.location)}</span><span>·</span><span>${runtime.catalog.stages[e.stage].title}</span></div><p class="entry-hint">${deps.entityReferences.text(e.hint)}</p></div><div class="entry-actions">${iconButton('favorite', 'star', deps.profile().favorites.includes(e.id) ? '取消收藏' : '收藏线索', e.id, `favorite ${deps.profile().favorites.includes(e.id) ? 'on' : ''}`)}${iconButton('detail', 'chevron', '查看线索', e.id)}</div></article>`;
  }

  function matchesQuery(e) {
    try {
      return compileSearch(runtime.query)(e);
    } catch {
      return false;
    }
  }

  function searchInput(placeholder) {
    return `<label class="search-input">${icon('search')}<input id="list-search" data-persist="list-search" placeholder="${placeholder}" value="${esc(runtime.query)}" aria-label="${placeholder}" maxlength="100"></label>`;
  }

  function libraryPage() {
    const list = runtime.catalog.entries.filter(
      (e) => (runtime.kind === '全部' || e.kind === runtime.kind) && (!runtime.query || matchesQuery(e)),
    );
    return `<div class="toolbar">${['全部', '队友', '支线', '武学', '装备', '玩法'].map((k) => `<button class="chip ${runtime.kind === k ? 'active' : ''}" data-action="kind" data-id="${k}">${k}</button>`).join('')}<span class="spacer"></span>${searchInput('搜索姓名、物品、地点')}${pill(`${list.length} 项`)}</div>${list.length ? `<div class="card-grid">${list.map(entryCard).join('')}</div>` : empty('没有找到这条线索', '', deps.act('library-search-all', '查全部图鉴与任务', 'btn soft', '', 'search') + deps.act('goal-add', '记为我的目标', 'text-btn', '', 'plus'))}`;
  }

  function entryCard(e) {
    return `<article class="entry-card" tabindex="0" role="button" aria-label="查看 ${esc(e.title)}" data-action="detail" data-id="${e.id}"><div class="entry-card-top"><h3>${deps.entityReferences.text(e.title)}</h3>${iconButton('favorite', 'star', deps.profile().favorites.includes(e.id) ? '取消收藏' : '收藏线索', e.id, `favorite ${deps.profile().favorites.includes(e.id) ? 'on' : ''}`)}</div><p>${deps.entityReferences.text(e.hint)}</p><div class="entry-card-bottom"><span>${deps.entityReferences.text(e.location)}</span>${pill(e.kind)}</div></article>`;
  }

  function itemGoal(g) {
    return (
      g?.source?.type === 'database' && deps.gameViews.byId(runtime.gameIndex, g.source.id)?.kind === '物品'
    );
  }

  function personalGoal(g) {
    return (
      !g?.source ||
      !['quest', 'planner', 'database'].includes(g.source.type) ||
      (g.source.type === 'database' &&
        !['物品', '配方'].includes(deps.gameViews.byId(runtime.gameIndex, g.source.id)?.kind))
    );
  }

  function goalRow(g) {
    const progress = deps.goalStatus(g),
      done = progress.done;
    const tracking =
      g.source?.type === 'quest'
        ? `<p class="small muted">${esc(progress.label)}${progress.reason ? ' · ' + esc(progress.reason) : ''}</p>${deps.act('goal-tracking', progress.tracked ? '改为手动管理' : '按存档自动跟踪', 'text-btn', g.id, 'refresh')}`
        : progress.planDone
          ? `<p class="small muted">${esc(progress.label)} · 用料已释放；你独立勾选的目标状态仍保留。</p>${deps.act('craft-plan-complete', '重新打开制作计划', 'text-btn', g.source.id, 'refresh')}`
          : '';
    const detail = !g.detail
      ? ''
      : g.source?.type === 'quest' && runtime.state.settings.spoiler === 'hints'
        ? `<details data-persist-detail="goal-note-${esc(deps.profile().id)}-${esc(g.id)}"><summary>任务备忘 · 可能涉及剧情</summary><p>${esc(g.detail)}</p></details>`
        : `<p>${esc(g.detail)}</p>`;
    const place =
      runtime.gameIndex.world.maps.filter((p) => p.id === g.placeId).length === 1
        ? runtime.gameIndex.world.maps.find((p) => p.id === g.placeId)
        : null;
    const location = personalGoal(g)
      ? `<p class="small muted">${place ? '地点：' + deps.act('world-place', esc(place.name), 'text-btn', g.placeId) : '地点未定'}</p>${deps.act('goal-place-edit', place ? '修改或移除地点' : '补充地点', 'text-btn', g.id, 'map')}`
      : '';
    return `<div id="goal-${esc(g.id)}" class="goal-row ${done ? 'done' : ''}" tabindex="-1"><button id="goal-toggle-${esc(g.id)}" class="check ${done ? 'checked' : ''}" data-action="goal-toggle" data-id="${g.id}" ${progress.planDone ? 'disabled' : ''} aria-label="${progress.planDone ? '关联制作计划已完成，请先重新打开计划' : progress.automaticDone ? '保留为手动待办' : done ? '取消完成' : '完成目标'} ${esc(g.title)}">${done ? icon('check') : ''}</button><div class="spacer"><h3>${g.pinned ? '<span class="small muted">置顶 · </span>' : ''}${esc(g.title)}</h3>${itemGoal(g) ? `<p class="small muted">收集数量：${g.source.quantity || 1} 件</p>` : ''}${tracking}${detail}${location}${g.source ? deps.act('goal-source', g.source.type === 'planner' ? '重新核对备料清单' : g.source.type === 'quest' ? '查看任务资料与记录' : itemGoal(g) ? '查看物品原资料' : g.source.quantity ? '打开配方，重新核对材料' : '查看原资料', 'text-btn', g.id, 'arrow') : ''}</div>${iconButton('goal-pin', 'pin', (g.pinned ? '取消置顶目标 ' : '置顶目标 ') + g.title, g.id, g.pinned ? 'on' : '')}${iconButton('goal-edit', 'edit', '编辑目标 ' + g.title, g.id)}${iconButton('goal-remove', 'trash', '删除目标 ' + g.title, g.id)}</div>`;
  }

  function goalsPage() {
    const p = deps.profile();
    const favorites = p.favorites.map((id) => deps.entry(id)).filter(Boolean);
    return `${pageActions(deps.act('goal-add', '添加目标', 'btn primary', '', 'plus'))}${deps.journeyTrashViews.entry(p)}<div class="saved-goals"><div class="stack"><section class="card"><div class="card-header"><h2>我的待办</h2>${pill(`${p.goals.filter((g) => !deps.goalDone(g)).length} 件未完成`)}</div>${p.goals.length ? deps.orderedGoals().map(goalRow).join('') : '<p class="small muted">还没有目标</p>'}</section><details class="card" data-persist-detail="goal-favorites"${favorites.length ? ' open' : ''}><summary>收藏线索 · ${favorites.length}</summary><div class="row mt">${deps.act('navigate', '查找线索', 'text-btn', 'library', 'search')}</div>${favorites.map((e) => `<div class="check-row"><div class="check-body"><div class="check-title">${deps.entityReferences.text(e.title)}</div><p class="check-description">${deps.entityReferences.text(e.location)} · ${e.kind}</p></div>${iconButton('detail', 'chevron', '查看线索', e.id)}${iconButton('entry-goal', 'plus', '加入待办', e.id)}${iconButton('favorite', 'star', '取消收藏', e.id, 'favorite on')}</div>`).join('')}</details></div><div class="stack">${noteBlock()}<details class="small"><summary>周目说明</summary><p>清单、收藏和随手记按周目分别保存。${runtime.compact ? '打开完整手札后可切换或新建周目。' + deps.act('main', '打开完整手札', 'text-btn', '', 'external') : '可在左下角切换或新建周目。'}</p></details></div></div>`;
  }

  function nodeDraftPanel() {
    const entries = Object.entries(runtime.environment.activity?.drafts || {});
    return entries.length
      ? `<section class="card mb"><details data-persist-detail="save-node-drafts"><summary>尚未正式保存的节点草稿 · ${entries.length} 份</summary><p class="save-note">草稿文字保存在本机。节点若已轮换，可把文字转存到当前周目的随手记；草稿不会自动留住游戏存档。</p>${entries.map(([id, v]) => `<div class="backup-row"><div class="spacer"><h3>${esc(v.label || '未命名草稿')}</h3><p>${esc(v.note).slice(0, 160)}</p></div>${deps.act('node-draft-review', '继续或找回草稿', 'btn', id, 'edit')}${iconButton('node-draft-remove', 'trash', '放弃这份草稿', id)}</div>`).join('')}</details></section>`
      : '';
  }

  function activityPanel() {
    const log = runtime.environment.activity,
      events = log?.events || [];
    const latestError = events[0]?.level === 'error' ? events[0] : null;
    const title = latestError
      ? '最近操作失败 · ' + latestError.message.slice(0, 80) + (latestError.message.length > 80 ? '…' : '')
      : '操作记录 · ' + events.length + ' 条';
    return (
      nodeDraftPanel() +
      (log?.warning ? notice(log.warning) : '') +
      (events.length
        ? '<details class="card mb operation-history" data-persist-detail="save-operation-history"><summary>' +
          esc(title) +
          '</summary>' +
          events
            .map(
              (event) =>
                '<div class="operation-row ' +
                event.level +
                '"><span>' +
                icon(event.level === 'error' ? 'info' : event.level === 'success' ? 'check' : 'clock') +
                '</span><div><strong>' +
                esc(event.message) +
                '</strong><small>' +
                when(event.at) +
                '</small></div></div>',
            )
            .join('') +
          '</details>'
        : '')
    );
  }

  function timelinePanel() {
    const t = runtime.environment.timeline;
    const passive =
      !t.enabled &&
      !t.count &&
      !t.busy &&
      !t.pending &&
      !t.quiescing &&
      !t.error &&
      !runtime.environment.health?.timeline?.error;
    const content = deps.timelineViews.page(t, {
      ...runtime.timelineView,
      recoveryBlocked: !!runtime.environment.recovery,
    });
    return passive
      ? `<details class="mb" data-persist-detail="unused-timeline"><summary>游戏内自动存档 · 未开启</summary><div class="mt">${content}</div></details>`
      : content;
  }

  function restoreRecoveryBanner() {
    const recovery = runtime.environment.recovery;
    if (!recovery) return '';
    if (recovery.error && runtime.environment.backupInventoryError) return '';
    const guidance = recovery.error
      ? `<p class="save-note">请先退出游戏，保留当前存档和全部保护副本。手札无法确认上次覆盖到了哪一步，因此会阻止继续恢复或更换存档目录；资料查询和查看副本仍可使用。</p><p class="save-note">需要核对时，请保留备份目录中的恢复记录及副本，并提供下方诊断文字；无需发送存档文件。不要删除恢复记录来绕过核对。</p><details data-persist-detail="restore-diagnostic"><summary>查看恢复诊断</summary><p class="small mono preserve-text">${esc(recovery.recordPath || '备份目录中的恢复记录')}${recovery.diagnostic ? '\n' + esc(recovery.diagnostic) : ''}</p></details>`
      : '';
    return `<section class="recovery-banner mb" aria-label="存档恢复待核对">${notice(recovery.error || '发现上次未完成的存档恢复。请先退出游戏，再核对并回退到恢复前的安全副本。')}${guidance}<div class="row mt">${recovery.error ? '' : deps.act('recover-restore', '核对并处理恢复中断', 'btn danger', '', 'shield')}${deps.act('folder', '打开备份目录', 'btn', 'backups', 'folder')}${runtime.state.settings.savePath ? deps.act('folder', '查看当前存档目录', 'btn', 'saves', 'folder') : ''}</div></section>`;
  }

  function backupCareBanner() {
    return (runtime.environment.backupCare || [])
      .map(
        (pending) =>
          `<section class="recovery-banner mb" aria-label="副本清理待处理">${notice(pending.error || (pending.blocking === false ? '上次清理计划尚未提交，原副本仍保留。' : '上次副本清理尚未完成，导出留底仍可用于恢复。'), pending.blocking !== false)}<p class="save-note">${pending.blocking === false ? '临时记录保留在管理目录，无需执行恢复。可以重新选择副本、导出留底并确认清理。' : pending.canRollback ? '尚未开始删除，可以将全部暂存副本放回列表。' : pending.error ? '管理记录无法核对，请保留全部残留内容。' : '已经开始删除，剩余副本暂存保留；选择原保护包重新校验后才能继续。'}</p><details data-persist-detail="backup-care-${esc(pending.id)}"><summary>查看这批副本 · ${pending.ids?.length || 0} 份</summary>${(pending.backups || []).map((b) => '<p>' + esc(b.label) + ' · ' + when(b.createdAt) + '</p>').join('')}</details><div class="row wrap mt">${pending.canRollback ? deps.act('backup-cleanup-rollback', '放回全部暂存副本', 'btn', pending.id, 'refresh') : ''}${!pending.error && pending.blocking !== false && pending.canFinish !== false ? deps.act('backup-cleanup-finish', '选择原保护包并继续…', 'btn danger', pending.id, 'archive') : ''}${deps.act('folder', '查看管理目录', 'text-btn', 'backups', 'folder')}</div></section>`,
      )
      .join('');
  }

  function savesPage() {
    const save = runtime.environment.saves,
      files = save.files,
      backups = runtime.environment.backups;
    const warnings = `${runtime.environment.game.build && runtime.environment.game.build !== runtime.gameIndex.build ? notice(`游戏已更新到 Build ${runtime.environment.game.build}，手札图鉴资料为 Build ${runtime.gameIndex.build}；名称与配方请以游戏内为准。`, true) : ''}${save.error ? notice(save.error) : ''}${files.some((f) => /^\d+\.sav$/i.test(f.name) && !f.metadata) ? notice('部分存档暂时无法读取进度，仍可完整备份原文件。请在游戏里重新保存后刷新，或核对存档目录与游戏版本；没有可读进度时，库存与任务状态不会自动填入。', true) : ''}${runtime.environment.autoError && !runtime.environment.backupInventoryError ? notice(runtime.environment.autoError) : ''}`;
    const connection = `<div class="card mb save-connection"><div class="row between save-connection-header"><div class="row save-connection-description"><div class="save-icon">${icon('folder')}</div><div><h3>${files.length ? '已连接本机存档' : '尚未连接存档'}</h3><p class="small muted">${files.length ? '文件会被只读扫描，备份保存在手札的数据目录。' : '选择游戏的 SaveGames 文件夹即可开始。'}</p></div></div><div class="save-stats"><div><strong>${files.filter((f) => /\.sav$/i.test(f.name)).length}</strong><small>存档文件</small></div><div>${runtime.environment.recovery ? '<button class="btn" disabled title="请先核对完整存档恢复">更换目录 · 先核对恢复</button>' : deps.act('choose-saves', '更换目录', 'btn')}</div></div></div><div class="separator"></div><div class="row between save-connection-path"><span class="mono muted">${esc(save.path || '等待选择目录')}</span>${save.path ? deps.act('folder', '打开目录', 'text-btn', 'saves', 'external') : ''}</div></div>`;
    return `${pageActions(`${deps.act('refresh', '刷新', 'btn', '', 'refresh')}${deps.act('backup', '创建备份', 'btn primary', '', 'download')}`)}${restoreRecoveryBanner()}${backupCareBanner()}${warnings}${deps.saveReviewActions()}${timelinePanel()}${deps.protectionViews.exportResult(runtime.protectionView.exportResultOverride || runtime.environment.protectionExportResult)}${!save.path || !files.length ? connection : ''}
 <div class="row between mb"><h2>完整备份 <span class="small muted">${runtime.environment.backupInventoryError ? '· 数量待核对' : backups.length ? `· ${backups.length} 份` : ''}</span></h2><div class="row"><span class="small muted">完整自动备份 · ${backupStatus()}</span><button role="switch" aria-checked="${runtime.state.settings.autoBackup}" aria-label="自动备份" class="switch ${runtime.state.settings.autoBackup ? 'on' : ''}" data-action="auto-backup"></button></div></div>
 ${deps.backupViews.anomalies(runtime.environment.backupAnomalies || [])}${runtime.environment.backupInventoryError ? deps.backupViews.unavailable(runtime.environment.backupInventoryError, runtime.environment.backupRoot) : backups.length ? deps.backupViews.page(backups, runtime.backupView) : '<p class="small muted mb">还没有备份</p>'}${deps.protectionViews.controls(runtime.protectionView)}${activityPanel()}<details class="save-backup-help mb" data-persist-detail="backup-help"><summary>备份设置与说明</summary><p class="small">完整自动备份 · ${backupStatus()}</p><p class="save-note">原生游戏连接工作时暂停完整自动备份，避免重复复制其他槽位；等待连接或关闭时间线时仍保护文件。关闭时间线后立即检查，之后每分钟核对文件变化；稳定后复制已保存的文件，不会替游戏执行保存。副本不会自动删除。可按名称、类型和日期整理或分批导出；上方完整换机会自动分卷，请一并带走分卷目录。</p></details>
 <details class="card save-files" data-persist-detail="save-files"><summary>存档目录与文件</summary>${save.path && files.length ? connection : ''} <div class="section-heading"><h2>当前存档文件</h2><div class="row"><span class="small muted">共 ${files.length} 个文件 · ${bytes(save.total)}</span>${files.some((f) => f.metadata) ? deps.act('save-compare', '比较两份存档', 'btn', '', 'search') : ''}</div></div>${
   files.length
     ? `<div class="table-wrap"><table class="save-table"><thead><tr><th>文件</th><th>保存时间</th><th>游玩时长</th><th>场景 / 队伍</th><th>大小</th></tr></thead><tbody>${files
         .map(
           (f) =>
             `<tr><td><span class="file-name">${icon('scroll')}${esc(f.name)}</span>${f.name === 'JHSaveConfig.sav' ? '<br><small>存档索引</small>' : f.metadata ? `<br>${deps.act('save-detail', '查看存档回顾', 'text-btn', f.name)}` : ''}</td><td>${when(f.modifiedAt)}</td><td>${f.metadata ? hours(f.metadata.playSeconds) : '—'}</td><td>${
               f.metadata
                 ? `${deps.savedPlace(f.metadata)}<br><small>${(f.metadata.team || [])
                     .slice(0, 3)
                     .map((n) => deps.savedEntity(`npc-${n.id}`, n.name))
                     .join(
                       '、',
                     )} ${f.metadata.teamIds?.length > 3 ? `等 ${f.metadata.teamIds.length} 人` : ''}</small>`
                 : /^\d+\.sav$/i.test(f.name)
                   ? '进度暂无法读取'
                   : '—'
             }</td><td><small>${bytes(f.bytes)}</small></td></tr>`,
         )
         .join('')}</tbody></table></div>`
     : empty('还没有读取到文件', '如果游戏已有存档，请在上方连接目录。')
 }
 </details>`;
  }

  function backupStatus() {
    return runtime.environment.health?.backupUnavailable
      ? '目录不可用'
      : !runtime.state.settings.autoBackup
        ? '未开启'
        : runtime.environment.health?.backupStatus === 'paused'
          ? '已暂停'
          : runtime.environment.autoError
            ? '已停止 · 请核对错误'
            : '正在检查变化';
  }

  function shortcutSettings() {
    const s = runtime.environment.shortcuts || {
      values: { save: 'Control+Alt+S', history: 'Control+Alt+H' },
      errors: {},
      active: {},
    };
    return `<details class="card settings-section" data-persist-detail="settings-shortcuts"><summary>后台与快捷键</summary><div class="setting-row"><div><h3>关闭窗口后继续自动保存</h3><p>${runtime.environment.health?.background ? '关闭主窗口后留在系统托盘。双击托盘图标可打开手札；正常退出会等待正在进行的存读档完成。' : '托盘未启用，关闭主窗口将退出。自动保存需要手札运行。'}</p></div>${deps.act('window-quit', '退出手札', 'btn', '', 'close')}</div><p class="small muted mb">保存快捷键静默保存并收藏当前进度；历史快捷键打开存档匣。读档仍需预览和确认。Ctrl+Alt+J 开关随行小窗。</p><div class="shortcut-fields">${[
      ['save', '保存进度', 'Ctrl+Alt+S'],
      ['history', '打开历史', 'Ctrl+Alt+H'],
    ]
      .map(
        ([key, title, example]) =>
          `<label>${title}<input id="shortcut-${key}" data-persist="true" class="input" maxlength="40" value="${esc(runtime.shortcutDrafts[key] ?? s.values[key])}" placeholder="${esc(example)}"><span class="small muted">${esc(s.errors[key] || (s.active[key] ? '已启用' : s.values[key] ? '未注册' : '已停用'))}</span></label>`,
      )
      .join(
        '',
      )}${deps.act('shortcuts-save', '应用快捷键', 'btn', '', 'check')}</div><div class="setting-row"><div><h3>系统通知反馈</h3><p>手动保存完成或保存故障时给出静音系统通知；自动保存成功始终不提示。默认关闭。</p></div><button class="switch ${runtime.state.settings.saveFeedback ? 'on' : ''}" role="switch" aria-label="系统通知反馈" aria-checked="${!!runtime.state.settings.saveFeedback}" data-action="save-feedback"></button></div><p class="small muted">桌面「逸剑风云决 · 存档守护」同时打开游戏和手札。托盘角标：绿色表示存档保护就绪，黄色表示等待或暂停，红色表示故障；悬停可查看具体状态。</p><p class="small muted">支持 Ctrl+Alt+字母或 F1–F12，可加 Shift；留空停用。快捷键被占用时保留原设置。</p></details>`;
  }

  function windowLayoutSettings() {
    return `<details class="card settings-section" data-persist-detail="settings-layout"><summary>窗口布局</summary><p class="small muted">拖动标题栏移动，拖动边缘缩放；自动记住布局。</p><div class="row wrap mt">${deps.act('window-layout-reset', '恢复主窗口默认位置与大小', 'btn', '', 'reset')}${deps.act('compact', '打开随行调整布局', 'btn', '', 'pin')}</div></details>`;
  }

  function companionSettings() {
    const opacity = runtime.state.settings.compactOpacity ?? 0.96;
    const presets = [1, 0.96, 0.85, 0.75, 0.65];
    const options = presets.includes(opacity) ? presets : [...presets, opacity].sort((a, b) => b - a);
    return `<details class="card settings-section" data-persist-detail="settings-companion"><summary>游戏内轻提示</summary><div class="setting-row"><div><h3>平时显示一至两条</h3><p>轻提示随游戏显示；手动展开后保持可见，点击“收起”留在屏幕边缘。</p></div><button class="switch ${runtime.state.settings.companionEnabled !== false ? 'on' : ''}" role="switch" aria-checked="${runtime.state.settings.companionEnabled !== false}" aria-label="游戏内轻提示" data-action="companion-enabled"></button></div><div class="setting-row"><label for="companion-position">显示位置</label><select id="companion-position" class="input">${[
      ['top-right', '右上角'],
      ['bottom-right', '右下角'],
      ['top-left', '左上角'],
      ['bottom-left', '左下角'],
    ]
      .map(
        ([id, text]) =>
          `<option value="${id}" ${id === (runtime.state.settings.companionPosition || 'top-right') ? 'selected' : ''}>${text}</option>`,
      )
      .join(
        '',
      )}</select><label for="companion-opacity">提示透明度</label><select id="companion-opacity" class="input">${options.map((n) => `<option value="${n}" ${n === opacity ? 'selected' : ''}>${Number((n * 100).toFixed(2))}%${presets.includes(n) ? '' : '（当前）'}</option>`).join('')}</select></div><p class="small muted">Esc 关闭详情，再按返回轻提示。使用窗口化或无边框模式。</p></details>`;
  }

  function settingsPage() {
    return `<div class="stack"><section class="card"><h2 class="mb">常用设置</h2><div class="setting-row"><div><h3>游戏进度</h3><p>${deps.profile().referenceMode === 'none' ? '仅查资料' : deps.profile().saveSlot ? esc(deps.profile().saveSlot) : '自动使用最新进度'}</p></div>${deps.act('save-slot', '更改', 'btn', '', 'edit')}</div><div class="setting-row"><div><label for="reading-scale" title="Ctrl + / −，Ctrl + 0 恢复默认"><strong>界面大小</strong></label></div><div class="row wrap"><select id="reading-scale" class="input" aria-label="界面大小">${[100, 110, 125, 150].map((size) => `<option value="${size}"${(runtime.state.settings.readingScale || 100) === size ? ' selected' : ''}>${size}%${size === 100 ? ' · 默认' : ''}</option>`).join('')}</select>${deps.act('reading-scale-reset', '恢复默认', 'text-btn', '', '', '恢复默认大小')}</div></div><div class="setting-row"><div><h3>使用帮助</h3></div>${deps.act('help', '查看', 'btn', '', 'book', '打开使用说明')}</div><div class="setting-row"><div><h3>少剧透提示</h3></div><button class="switch ${runtime.state.settings.spoiler === 'hints' ? 'on' : ''}" role="switch" aria-checked="${runtime.state.settings.spoiler === 'hints'}" aria-label="少剧透提示" data-action="spoiler"></button></div><div class="setting-row"><div><h3 title="Ctrl + Alt + J">随行小窗</h3></div>${deps.act('compact', '打开', 'btn', '', 'pin', '打开随行小窗')}</div><div class="setting-row"><div><h3>当前周目：${esc(deps.profile().name)}</h3></div>${deps.act('profiles', '管理', 'btn', '', 'person', '管理周目')}</div></section>
 ${windowLayoutSettings()}${companionSettings()}${shortcutSettings()}<details class="card settings-section" data-persist-detail="settings-connection"><summary>本机连接</summary><div class="setting-row"><div><h3>逸剑风云决 ${runtime.environment.game.installed ? '· 已找到' : '· 由 Steam 启动'}</h3><p>${esc(runtime.environment.game.path || '使用 Steam 游戏入口启动')}${runtime.environment.game.build ? ` · Build ${esc(runtime.environment.game.build)}` : ''}</p></div>${deps.act('launch', '启动游戏', 'btn', '', 'game')}</div><div class="setting-row"><div><h3>游戏存档目录</h3><p class="mono">${esc(runtime.state.settings.savePath || '尚未选择')}</p></div>${deps.act('choose-saves', '选择目录', 'btn', '', 'folder')}</div>${runtime.environment.detected.length > 1 ? `<div class="setting-row"><div><h3>检测到多个存档目录</h3><p>请选择你本次游玩的账户目录。</p></div><select id="detected-save" class="input">${runtime.environment.detected.map((p) => `<option value="${esc(p)}" ${p === runtime.state.settings.savePath ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div>` : ''}<div class="setting-row"><div><h3>完整自动备份 · ${backupStatus()}</h3><p>保存后自动留存副本；游戏内自动存档在存档匣设置。</p></div><button class="switch ${runtime.state.settings.autoBackup ? 'on' : ''}" role="switch" aria-checked="${runtime.state.settings.autoBackup}" aria-label="自动备份" data-action="auto-backup"></button></div></details>
 ${deps.protectionViews.exportResult(runtime.protectionView.exportResultOverride || runtime.environment.protectionExportResult)}${deps.protectionViews.controls(runtime.protectionView)}<details class="card settings-section" data-persist-detail="settings-data"><summary>记录与数据</summary><div class="setting-row"><div><h3>手札备份</h3><p>导出全部周目的记录。导入前会保留当前手札副本；此功能不包含游戏存档。</p></div><div class="row">${deps.act('import', '导入', 'btn', '', 'upload')}${deps.act('export', '导出手札', 'btn', '', 'download')}</div></div><div class="setting-row"><div><h3>本地数据目录</h3><p class="mono">${esc(runtime.environment.userData)}</p></div>${deps.act('folder', '打开', 'btn', 'data', 'folder')}</div><div class="setting-row"><div><h3>游戏存档备份目录</h3><p class="mono">${esc(runtime.environment.backupRoot)}</p></div>${deps.act('folder', '打开', 'btn', 'backups', 'folder')}</div></details>
 <section class="card"><h2 class="mb">软件更新</h2>${deps.updatePanel()}</section><details class="card settings-section" data-persist-detail="settings-about"><summary>资料与版本 ${pill(`v${runtime.version}`)}</summary><p class="small muted mb">${esc(runtime.gameIndex.source)} · Build ${esc(runtime.gameIndex.build)}。非官方助手。</p><details data-persist-detail="settings-reading-source"><summary>读取方式与资料说明</summary><p>未接入游戏时，保存后更新。接入后，跟随最新进度的任务、人物和已支持对话选择会现场更新。</p><p>背包、铜钱和备料仍按保存记录核对。</p><p>图鉴基础等级与商品资料可能随剧情、难度和培养变化。</p><p>${esc(runtime.catalog.notice)}</p></details><details data-persist-detail="settings-sources"><summary>资料来源</summary><div class="source-grid">${runtime.catalog.sources.map((s) => `<div class="source-row"><div class="row between"><strong>${esc(s.title)}</strong>${iconButton('source', 'external', '打开资料来源', s.id)}</div><p>${esc(s.author)} · ${esc(s.date)}</p><p>${esc(s.version)}</p></div>`).join('')}</div></details></details></div>`;
  }

  function homeJourney() {
    const plan = runtime.environment.journey;
    if (!plan || plan.profileId !== deps.profile().id) return '';
    return deps.journeyViews.home(plan, runtime.gameIndex);
  }

  function archivesPage() {
    return (
      deps.protectionViews.exportResult(
        runtime.protectionView.exportResultOverride || runtime.environment.protectionExportResult,
      ) + deps.protectionViews.page(runtime.protectionView)
    );
  }

  function journeyPage() {
    if (runtime.journeyTrashView.open)
      return deps.journeyTrashViews.panel(deps.profile(), deps.journalIndex(), runtime.journeyTrashView);
    return (
      deps.journeyTrashViews.entry(deps.profile()) +
      deps.intentDraftViews.panel(
        deps.availableIntentDrafts(),
        runtime.gameIndex,
        false,
        '',
        deps.profile(),
      ) +
      deps.journeyViews.page(
        runtime.environment.journey?.profileId === deps.profile().id ? runtime.environment.journey : null,
        runtime.journeyView,
        runtime.gameIndex,
      )
    );
  }

  function journeyDialog(kind, id = '', savedDraft = null) {
    const p = deps.profile(),
      state = p.journey || { places: [], todos: [], gifts: [] };
    const record =
      kind === 'place'
        ? state.places.find((r) => r.placeId === id)
        : kind === 'todo'
          ? state.todos.find((r) => r.id === id)
          : state.gifts.find((r) => r.id === id);
    runtime.journeyDraft = {
      kind,
      profileId: p.id,
      id: savedDraft?.targetId || record?.id,
      record,
      placePicker: {
        selectedId: savedDraft?.values.placeId || record?.placeId || '',
        query: savedDraft?.values.placeQuery || '',
        page: 1,
      },
    };
    let body, title;
    if (kind === 'place') {
      const matches = runtime.gameIndex.world.maps.filter((m) => m.id === id);
      const place = matches.length === 1 ? matches[0] : null;
      if (!place && !record) throw Error('请选择资料中的具体地点');
      runtime.journeyDraft.placeId = id;
      title = place ? '记下地点：' + place.name : '编辑原地点记录';
      body = `<div class="field"><label for="journey-note">在这里想做什么</label><textarea id="journey-note" maxlength="1000">\n${esc(record?.note || '')}</textarea></div><label><input id="journey-favorite" type="checkbox" ${record?.favorite !== false ? 'checked' : ''}> 优先显示这个地点</label><label><input id="journey-done" type="checkbox" ${record?.done ? 'checked' : ''}> 这项地点目标已完成</label>`;
    } else if (kind === 'todo') {
      title = record ? '编辑个人待办' : '添加个人待办';
      body = `<div class="field"><label for="journey-title">待办标题</label><input id="journey-title" maxlength="120" required value="${esc(record?.title || '')}" placeholder="例如：去药铺前先核对炼丹材料"></div><div class="field"><label for="journey-note">补充说明</label><textarea id="journey-note" maxlength="2000">\n${esc(record?.detail || '')}</textarea></div>${deps.placePicker.field(runtime.gameIndex, runtime.journeyDraft.placePicker)}<label><input id="journey-done" type="checkbox" ${record?.done ? 'checked' : ''}> 这项个人待办已完成</label>`;
    } else {
      const pair = savedDraft
        ? [savedDraft.values.npcId, savedDraft.values.itemId]
        : record
          ? [record.npcId, record.itemId]
          : id.split(':');
      runtime.journeyDraft.giftPicker = {
        person: { selectedId: pair[0] || '', query: savedDraft?.values.personQuery || '', page: 1 },
        item: {
          selectedId: pair[1] || '',
          personId: pair[0] || '',
          query: savedDraft?.values.itemQuery || '',
          quality: savedDraft?.values.itemQuality || 'all',
          preferredOnly: savedDraft?.values.preferredOnly || false,
          stockOnly: savedDraft?.values.stockOnly || false,
          page: 1,
        },
      };
      title = record ? '调整赠礼' : '准备赠礼';
      const ungiftable =
        runtime.gameIndex.entries.find((row) => row.id === pair[1] && row.kind === '物品')?.giftable ===
        false;
      body = `${deps.giftPicker.field(runtime.gameIndex, 'person', runtime.journeyDraft.giftPicker.person)}${deps.giftPicker.field(runtime.gameIndex, 'item', runtime.journeyDraft.giftPicker.item)}<div class="field"><label for="journey-quantity">件数</label><input id="journey-quantity" type="number" min="1" max="999" step="1" required value="${record?.quantity || 1}"><p id="journey-gift-quantity-status" class="small" role="status"></p></div><details class="gift-more-details"${record?.placeId || record?.note || record?.done || savedDraft?.values.placeId || savedDraft?.values.note || savedDraft?.values.done ? ' open' : ''}><summary>地点、备注与完成状态</summary>${deps.placePicker.field(runtime.gameIndex, runtime.journeyDraft.placePicker, '想在什么地点办理')}<div class="field"><label for="journey-note">备注</label><textarea id="journey-note" maxlength="1000">\n${esc(record?.note || '')}</textarea></div><label><input id="journey-done" type="checkbox" ${record?.done ? 'checked' : ''}> <span id="journey-gift-done-label">${ungiftable ? '这项个人安排已完成' : '我已经完成这份赠礼'}</span></label></details><p id="journey-gift-budget-note" class="save-note">${ungiftable ? '' : '赠礼安排会参与库存分配；实际赠送后再标为完成。'}</p>`;
    }
    deps.modal(
      title,
      '',
      '<div class="journey-intent-body">' + body + '</div>',
      (record ? deps.act('journey-intent-remove', '移除这项个人记录', 'btn danger') : '') +
        deps.act('journey-intent-save', '保存', 'btn primary', '', 'check'),
    );
    overlay.querySelector('.modal').classList.add('journey-intent-modal');
    if (savedDraft) writeIntentValues('journey-' + kind, savedDraft.values, overlay);
    deps.activateIntentEditor(
      'journey-' + kind,
      kind === 'place' ? id : savedDraft?.targetId || record?.id || '',
      {},
      savedDraft,
    );
    if (kind === 'gift') {
      overlay.querySelector('.modal').classList.add('gift-intent-modal');
      const missing = ['person', 'item'].find((value) => !runtime.journeyDraft.giftPicker[value].selectedId);
      doc
        .querySelector(
          missing
            ? missing === 'person'
              ? '#journey-person-search'
              : '#journey-item-search'
            : '#journey-quantity',
        )
        ?.focus();
    } else doc.querySelector('#journey-title, #journey-note, #journey-person')?.focus();
    if (kind === 'gift') loadGiftStock(runtime.journeyDraft);
  }

  function refreshPlacePicker(page) {
    const view = runtime.journeyDraft?.placePicker;
    if (!view) return;
    const field = doc.querySelector('#journey-place');
    if (field) view.selectedId = field.value;
    view.query = doc.querySelector('#journey-place-search')?.value || '';
    view.page = page || 1;
    const focused = doc.activeElement?.id;
    doc.querySelector('#journey-place-options').innerHTML = deps.placePicker.options(runtime.gameIndex, view);
    writeIntentValues(
      runtime.journeyDraft.kind === 'goal' ? 'goal' : 'journey-' + runtime.journeyDraft.kind,
      { placeId: view.selectedId },
      overlay,
    );
    if (focused === 'journey-place') doc.querySelector('#journey-place').focus();
  }

  function refreshGiftPicker(kind, page) {
    const view = runtime.journeyDraft?.giftPicker?.[kind];
    if (!view) return;
    const target = kind === 'person' ? 'journey-person' : 'journey-item';
    const selectedField = doc.querySelector('#' + target);
    if (selectedField) view.selectedId = selectedField.value;
    view.query = doc.querySelector('#' + target + '-search')?.value || '';
    if (kind === 'item') {
      view.quality = doc.querySelector('#journey-item-quality')?.value || 'all';
      view.personId = runtime.journeyDraft.giftPicker.person.selectedId;
      view.preferredOnly = !!doc.querySelector('#journey-item-preferred')?.checked;
      view.stockOnly = !!doc.querySelector('#journey-item-stock')?.checked;
    }
    view.page = page || 1;
    const selectedPerson = runtime.gameIndex.entries.find(
      (row) => row.kind === '人物' && row.id === runtime.journeyDraft.giftPicker.person.selectedId,
    );
    const progress = selectedPerson
      ? runtime.journeyDraft.giftProgress?.people?.find((row) => row.npcId === selectedPerson.gameId)
      : null;
    if (kind === 'person') {
      view.progress = progress;
      view.progressOrigin = runtime.journeyDraft.giftProgress?.origin;
    } else view.minimumQuality = progress?.gift?.minimumQuality;
    const focusedId = doc.activeElement?.id;
    doc.querySelector('#' + target + '-options').innerHTML = deps.giftPicker.options(
      runtime.gameIndex,
      kind,
      view,
    );
    doc.querySelector('#' + target + '-selection').innerHTML = deps.giftPicker.selection(
      runtime.gameIndex,
      kind,
      view,
    );
    doc.querySelector('#' + target + '-picker > summary').innerHTML = deps.giftPicker.choiceSummary(
      kind,
      view,
      !!view.selectedId,
    );
    writeIntentValues('journey-gift', { [kind === 'person' ? 'npcId' : 'itemId']: view.selectedId }, overlay);
    refreshGiftQuantityHint();
    if (focusedId === target) doc.querySelector('#' + target).focus();
  }

  function refreshGiftQuantityHint() {
    const status = doc.querySelector('#journey-gift-quantity-status'),
      view = runtime.journeyDraft?.giftPicker?.item;
    if (!status || !view) return;
    const selected = runtime.gameIndex.entries.find(
      (row) => row.id === view.selectedId && row.kind === '物品',
    );
    const ungiftable = selected?.giftable === false,
      budgetNote = doc.querySelector('#journey-gift-budget-note'),
      doneLabel = doc.querySelector('#journey-gift-done-label');
    if (budgetNote)
      budgetNote.textContent = ungiftable ? '' : '赠礼安排会参与库存分配；实际赠送后再标为完成。';
    if (doneLabel) doneLabel.textContent = ungiftable ? '这项个人安排已完成' : '我已经完成这份赠礼';
    if (ungiftable) {
      status.textContent = '';
      status.className = 'small muted';
      return;
    }
    const quantity = Number(doc.querySelector('#journey-quantity')?.value),
      available = selected && view.stock?.known ? view.stock.available[selected.gameId] || 0 : null;
    const missing =
      selected && Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 999 && available !== null
        ? Math.max(0, quantity - available)
        : null;
    status.textContent = !selected
      ? ''
      : missing === null
        ? '可用数量待核对'
        : missing
          ? '还缺 ' + missing + ' 件'
          : '';
    status.className = missing ? 'small gift-quantity-shortage' : 'small muted';
  }

  async function loadGiftStock(draft) {
    if (!doc.querySelector('#journey-item-options')) return;
    const request = Symbol('stock');
    draft.stockRequest = request;
    draft.giftProgress = null;
    draft.giftPicker.item.stock = null;
    refreshGiftPicker('person', draft.giftPicker.person.page);
    doc.querySelector('#journey-item-stock').disabled = true;
    refreshGiftPicker('item', draft.giftPicker.item.page);
    const reference =
      runtime.environment.journey?.profileId === draft.profileId
        ? runtime.environment.journey.reference
        : null;
    if (!reference || !reference.name) return;
    try {
      const file = await deps.call('saveDetails', reference.name);
      if (
        runtime.journeyDraft !== draft ||
        draft.stockRequest !== request ||
        deps.profile().id !== draft.profileId ||
        !doc.querySelector('#journey-item-options')
      )
        return;
      if (file.hash !== reference.hash || file.modifiedAt !== reference.modifiedAt) return;
      draft.giftProgress = file.metadata?.npcProgress || null;
      draft.giftPicker.item.stock = giftStock(file, draft.profileId, draft.id);
      refreshGiftPicker('person', draft.giftPicker.person.page);
      const toggle = doc.querySelector('#journey-item-stock');
      if (toggle) toggle.disabled = !draft.giftPicker.item.stock;
      refreshGiftPicker('item', draft.giftPicker.item.page);
    } catch {
      /* A missing or changed reference is shown as unknown, never as empty stock. */
    }
  }

  function revealJourneyEntry(entry) {
    if (!entry) return;
    const focus = entry.querySelector('[data-itinerary-continuation] select') || entry;
    for (let parent = focus.parentElement; parent; parent = parent.parentElement)
      if (parent.tagName === 'DETAILS') parent.open = true;
    if (focus === entry) entry.tabIndex = -1;
    focus.scrollIntoView({ block: 'center' });
    focus.focus({ preventScroll: true });
  }

  function healthAlert(h = runtime.environment.health) {
    return h?.protection?.warning || h?.timeline?.error || h?.timeline?.pending || h?.timeline?.busy
      ? deps.timelineViews.chip(h)
      : '';
  }

  function handlePageInput(event) {
    if (event.target.hasAttribute('data-journey-trash-query') && !event.isComposing && !runtime.composing) {
      if (event.target.dataset.journeyTrashQuery === 'history')
        runtime.historicalJourneyTrashViews.set(event.target.dataset.profileId, {
          query: event.target.value,
          page: 1,
        });
      else Object.assign(runtime.journeyTrashView, { query: event.target.value, page: 1 });
      redrawPage(true);
      return;
    }
    if (event.target.closest('.personal-intent-editor')) deps.captureIntentEditor(runtime.activeIntentEditor);
    if (
      ['journal-revision-query', 'historical-journal-revision-query'].includes(event.target.id) &&
      !event.isComposing &&
      !runtime.composing
    ) {
      const view = event.target.id.startsWith('historical-')
        ? runtime.historyJournalView
        : runtime.journalView;
      view.revisionQuery = event.target.value;
      view.revisionPage = 1;
      redrawPage(true);
      return;
    }
    if (
      ['journal-trash-query', 'historical-journal-trash-query'].includes(event.target.id) &&
      !event.isComposing &&
      !runtime.composing
    ) {
      const view = event.target.id.startsWith('historical-')
        ? runtime.historyJournalView
        : runtime.journalView;
      view.trashQuery = event.target.value;
      view.trashPage = 1;
      redrawPage(true);
      return;
    }
    if (event.target.hasAttribute('data-itinerary-draft')) {
      runtime.itineraryFormDrafts.set(deps.itineraryDraftKey(event.target.id), event.target.value);
      deps.captureIntentEditor(runtime.itineraryIntentEditors.get(deps.intentEditorKey(event.target.id)));
      return;
    }
    if (event.target.id === 'recipe-discovery-search' && !event.isComposing && !runtime.composing) {
      runtime.recipeDiscoveryView.options.query = event.target.value;
      runtime.recipeDiscoveryView.options.page = 1;
      clearTimeout(runtime.recipeDiscoveryTimer);
      runtime.recipeDiscoveryTimer = setTimeout(() => deps.refreshRecipeDiscovery(), 250);
      return;
    }
    if (event.target.matches('[data-recipe-discovery-quantity]')) {
      if (event.target.checkValidity()) {
        runtime.recipeDiscoveryView.options.quantities[event.target.dataset.recipeDiscoveryQuantity] = Number(
          event.target.value,
        );
        clearTimeout(runtime.recipeDiscoveryTimer);
        runtime.recipeDiscoveryTimer = setTimeout(() => deps.refreshRecipeDiscovery(), 250);
      }
      return;
    }
    if (event.target.id === 'journey-place-search') {
      refreshPlacePicker();
      return;
    }
    if (event.target.id === 'journey-quantity' && runtime.journeyDraft?.kind === 'gift') {
      refreshGiftQuantityHint();
      return;
    }
    if (['journey-person-search', 'journey-item-search'].includes(event.target.id)) {
      refreshGiftPicker(event.target.id === 'journey-person-search' ? 'person' : 'item');
      return;
    }
    if (event.target.closest('#journal-entry-form') && event.target.id !== 'journal-reference-query') {
      deps.captureJournalDraft();
      return;
    }
    if (event.target.id === 'journey-search' && !event.isComposing && !runtime.composing) {
      runtime.journeyView.query = event.target.value;
      redrawPage(true);
      return;
    }
    if (event.target.id === 'npc-progress-search' && !event.isComposing && !runtime.composing) {
      runtime.npcProgressView.query = event.target.value;
      runtime.npcProgressView.page = 0;
      redrawPage(true);
      return;
    }
    if (['timeline-label', 'timeline-note'].includes(event.target.id)) {
      deps.captureNodeDraft();
      return;
    }
    if (event.target.id === 'world-search' && !event.isComposing && !runtime.composing) {
      runtime.worldView.query = event.target.value;
      runtime.worldView.page = 0;
      redrawPage(true);
      return;
    }
    if (event.target.id === 'journal-reference-query' && !event.isComposing && !runtime.composing) {
      const results = doc.querySelector('#journal-reference-results');
      if (results)
        results.innerHTML = deps.eventJournalViews.referenceResults(
          deps.profile(),
          deps.journalIndex(),
          event.target.value,
        );
      return;
    }
    if (
      ['backup-search', 'historical-backup-search'].includes(event.target.id) &&
      !event.isComposing &&
      !runtime.composing
    ) {
      const view = event.target.id === 'backup-search' ? runtime.backupView : runtime.historyBackupView;
      view.query = event.target.value;
      view.page = 0;
      redrawPage(true);
      return;
    }
    if (event.target.id === 'craft-search' && !event.isComposing && !runtime.composing) {
      runtime.materialView.query = event.target.value;
      runtime.materialView.searchPage = 0;
      redrawPage(true);
      return;
    }
    if (event.target.id === 'compare-inventory-search' && runtime.comparisonState?.result) {
      runtime.comparisonState.query = event.target.value;
      doc.querySelector('#compare-inventory-results').innerHTML = deps.comparisonViews.inventory(
        runtime.comparisonState.result,
        runtime.gameIndex,
        runtime.comparisonState.query,
        runtime.comparisonState.filter,
      );
    }
    if (event.target.id === 'compare-quest-search' && runtime.comparisonState?.result) {
      runtime.comparisonState.questQuery = event.target.value;
      doc.querySelector('#compare-quest-results').innerHTML = deps.comparisonViews.quests(
        runtime.comparisonState.result,
        runtime.comparisonState.questQuery,
      );
    }
    if (event.target.id === 'save-inventory-search') {
      doc.querySelector('#save-inventory-results').innerHTML = deps.gameViews.inventoryList(
        runtime.selectedSave.metadata.inventory,
        event.target.value,
        runtime.gameIndex,
      );
      return;
    }
    if (event.target.id === 'recipe-quantity') {
      event.target.setCustomValidity('');
      try {
        const e = deps.gameViews.byId(runtime.gameIndex, runtime.databaseId);
        const n = recipeQuantity();
        doc.querySelector('#recipe-materials').innerHTML = deps.gameViews.recipeMaterials(
          e,
          n,
          runtime.gameIndex,
          deps.reservableReference(runtime.referenceSave),
        );
        event.target.setCustomValidity('');
      } catch (e) {
        event.target.setCustomValidity(e.message);
        doc.querySelector('#recipe-materials').innerHTML = notice(
          '填写 1 至 999 的整数制作次数后查看材料与预计总产物。',
        );
      }
      return;
    }
    if (event.target.id === 'note') deps.captureNote(event.target);
    if (event.target.id === 'list-search' && !event.isComposing && !runtime.composing) {
      runtime.query = event.target.value;
      runtime.databasePage = 0;
      redrawPage(true);
    }
    if (event.target.id === 'global-search' && !event.isComposing && !runtime.composing)
      deps.showSearchResults(event.target.value);
    if (['shortcut-save', 'shortcut-history'].includes(event.target.id))
      runtime.shortcutDrafts[event.target.id.slice(9)] = event.target.value;
    if (event.target.id === 'timeline-search' && !event.isComposing && !runtime.composing) {
      runtime.timelineView.query = event.target.value;
      runtime.timelineView.page = 0;
      redrawPage(true);
    }
  }

  function handleCompositionEnd(event) {
    runtime.composing = false;
    deps.captureIntentDrafts();
    if (event.target.hasAttribute('data-journey-trash-query')) {
      if (event.target.dataset.journeyTrashQuery === 'history')
        runtime.historicalJourneyTrashViews.set(event.target.dataset.profileId, {
          query: event.target.value,
          page: 1,
        });
      else Object.assign(runtime.journeyTrashView, { query: event.target.value, page: 1 });
    }
    if (['journal-revision-query', 'historical-journal-revision-query'].includes(event.target.id)) {
      const view = event.target.id.startsWith('historical-')
        ? runtime.historyJournalView
        : runtime.journalView;
      view.revisionQuery = event.target.value;
      view.revisionPage = 1;
    }
    if (['journal-trash-query', 'historical-journal-trash-query'].includes(event.target.id)) {
      const view = event.target.id.startsWith('historical-')
        ? runtime.historyJournalView
        : runtime.journalView;
      view.trashQuery = event.target.value;
      view.trashPage = 1;
    }
    if (event.target.id === 'global-search') deps.showSearchResults(event.target.value);
    if (event.target.id === 'world-search') {
      runtime.worldView.query = event.target.value;
      runtime.worldView.page = 0;
    }
    if (event.target.id === 'craft-search') runtime.materialView.query = event.target.value;
    if (event.target.id === 'npc-progress-search') {
      runtime.npcProgressView.query = event.target.value;
      runtime.npcProgressView.page = 0;
    }
    if (event.target.id === 'list-search') runtime.query = event.target.value;
    if (event.target.id === 'timeline-search') {
      runtime.timelineView.query = event.target.value;
      runtime.timelineView.page = 0;
    }
    redrawPage(true);
  }

  async function handlePageChange(event) {
    if (event.target.hasAttribute('data-npc-progress-filter')) {
      await deps.handle('npc-progress-filter', event.target.dataset.npcProgressFilter, event.target);
      return;
    }
    if (event.target.id === 'database-kind-picker') {
      await deps.handle('database-kind', event.target.value, event.target);
      return;
    }
    if (event.target.closest('.personal-intent-editor')) deps.captureIntentEditor(runtime.activeIntentEditor);
    if (event.target.hasAttribute('data-itinerary-draft')) {
      runtime.itineraryFormDrafts.set(deps.itineraryDraftKey(event.target.id), event.target.value);
      deps.captureIntentEditor(runtime.itineraryIntentEditors.get(deps.intentEditorKey(event.target.id)));
      return;
    }
    if (event.target.id === 'recipe-discovery-craft') {
      await deps.refreshRecipeDiscovery({ craft: event.target.value, page: 1 });
      return;
    }
    if (event.target.id === 'recipe-discovery-learned') {
      await deps.refreshRecipeDiscovery({ learned: event.target.value, page: 1 });
      return;
    }
    if (event.target.id === 'recipe-discovery-target-plan') {
      runtime.recipeDiscoveryView.targetPlanId = event.target.value;
      redrawPage(true);
      return;
    }
    if (event.target.id === 'journey-place' && runtime.journeyDraft?.placePicker) {
      runtime.journeyDraft.placePicker.selectedId = event.target.value;
      refreshPlacePicker(runtime.journeyDraft.placePicker.page);
      return;
    }
    if (
      [
        'journey-person',
        'journey-item',
        'journey-item-quality',
        'journey-item-preferred',
        'journey-item-stock',
      ].includes(event.target.id)
    ) {
      const kind = event.target.id === 'journey-person' ? 'person' : 'item';
      if (
        runtime.journeyDraft?.giftPicker?.[kind] &&
        ['journey-person', 'journey-item'].includes(event.target.id)
      )
        runtime.journeyDraft.giftPicker[kind].selectedId = event.target.value;
      refreshGiftPicker(kind, runtime.journeyDraft?.giftPicker?.[kind]?.page);
      if (kind === 'person') refreshGiftPicker('item');
      if (
        ['journey-person', 'journey-item'].includes(event.target.id) &&
        runtime.journeyDraft.giftPicker[kind].selectedId
      ) {
        doc.querySelector((kind === 'person' ? '#journey-person' : '#journey-item') + '-picker').open = false;
        deps.captureIntentEditor(runtime.activeIntentEditor);
      }
      return;
    }
    const backupFilter = /^(historical-backup|backup)-(kind|from|to|lock)$/.exec(event.target.id);
    if (backupFilter) {
      const view = backupFilter[1] === 'backup' ? runtime.backupView : runtime.historyBackupView;
      view[backupFilter[2]] = event.target.value;
      view.page = 0;
      redrawPage(true);
      return;
    }
    if (event.target.id === 'reading-scale') {
      const value = Number(event.target.value);
      const next = runtime.readingScaleQueue
        .catch(() => {})
        .then(() => deps.mutation({ type: 'settings', value: { readingScale: value } }));
      runtime.readingScaleQueue = next;
      try {
        await next;
      } catch (e) {
        deps.toast(e.message, true);
        redrawPage(true);
      }
      return;
    }
    if (['companion-position', 'companion-opacity'].includes(event.target.id)) {
      const value =
        event.target.id === 'companion-position'
          ? { companionPosition: event.target.value }
          : { compactOpacity: Number(event.target.value) };
      try {
        await deps.mutation({ type: 'settings', value });
      } catch (e) {
        deps.toast(e.message, true);
        redrawPage(true);
      }
      return;
    }
    if (event.target.id === 'timeline-target') {
      await deps.handle('timeline-target', event.target.value);
      return;
    }
    if (event.target.id === 'timeline-filter') {
      runtime.timelineView.kind = event.target.value;
      runtime.timelineView.page = 0;
      redrawPage(true);
      return;
    }
    if (event.target.id === 'timeline-interval') {
      try {
        const result = await deps.call('timelineConfigure', {
          enabled: runtime.environment.timeline.enabled,
          interval: Number(event.target.value),
        });
        if (!result.cancelled) runtime.environment = result.environment;
        redrawPage(true);
      } catch (e) {
        deps.toast(e.message, true);
        redrawPage(true);
      }
      return;
    }
    if (event.target.classList.contains('craft-count')) {
      const id = event.target.dataset.id,
        quantity = Number(event.target.value),
        profileId = deps.profile().id;
      deps.invalidateMaterials();
      try {
        await deps.mutation({ type: 'craft-set', id, quantity, profileId });
      } catch (e) {
        deps.toast(e.message, true);
        redrawPage(true);
      }
      return;
    }
    if (event.target.id === 'world-status') {
      runtime.worldView.status = event.target.value;
      runtime.worldView.page = 0;
      redrawPage(true);
      return;
    }
    if (event.target.id === 'world-scope') {
      runtime.worldView.roots = event.target.value === 'roots';
      runtime.worldView.page = 0;
      redrawPage(true);
      return;
    }
    if (['compare-left', 'compare-right'].includes(event.target.id) && runtime.comparisonState) {
      runtime.detailRequest++;
      runtime.comparisonState[event.target.id === 'compare-left' ? 'left' : 'right'] = event.target.value;
      runtime.comparisonState.result = null;
      overlay.querySelector('.compare-source-selection > summary').textContent = '选择比较进度';
      doc.querySelector('#compare-status').textContent = '';
      doc.querySelector('#comparison-result').innerHTML =
        '<p class="save-note">所选槽位已改变，请点击「比较记录」。</p>';
      return;
    }
    if (event.target.id === 'database-type') {
      runtime.databaseType = event.target.value;
      runtime.databasePage = 0;
      redrawPage(true);
    }
    if (event.target.id === 'detected-save') {
      try {
        const r = await deps.call('useDetectedSaves', event.target.value);
        runtime.state = r.state;
        runtime.environment = r.environment;
        deps.invalidateBackupPreview('存档来源已改变，旧预览已失效。请重新校验后再恢复。');
        runtime.referenceSaveName = undefined;
        runtime.referenceSave = null;
        redrawPage();
        deps.toast('已切换存档目录');
      } catch (e) {
        deps.toast(e.message, true);
      }
    }
  }

  return {
    render,
    captureDetailFolds,
    carryLiveChoice,
    dockLiveChoice,
    currentFlow,
    databaseView,
    recipeQuantity,
    compactPage,
    compactSavesPage,
    compactMaterialsPage,
    materialPage,
    taskMaterialsSection,
    materialBudgetContext,
    allocationLedger,
    craftBudgetLedger,
    renderResourcePriorityDialog,
    previewResourcePriority,
    craftPlanModal,
    recipeDiscoveryPage,
    worldPage,
    duelsPage,
    journalPage,
    intentDraftBanner,
    noteBlock,
    pending,
    checkRow,
    pageActions,
    startPanel,
    recoveryConnectionNotice,
    homePage,
    stageStrip,
    checklistPage,
    legacyChecklistPage,
    entryRow,
    matchesQuery,
    searchInput,
    libraryPage,
    entryCard,
    itemGoal,
    personalGoal,
    goalRow,
    goalsPage,
    nodeDraftPanel,
    activityPanel,
    timelinePanel,
    restoreRecoveryBanner,
    backupCareBanner,
    savesPage,
    backupStatus,
    shortcutSettings,
    windowLayoutSettings,
    companionSettings,
    settingsPage,
    homeJourney,
    archivesPage,
    journeyPage,
    journeyDialog,
    refreshPlacePicker,
    refreshGiftPicker,
    refreshGiftQuantityHint,
    loadGiftStock,
    revealJourneyEntry,
    healthAlert,
    handlePageInput,
    handleCompositionEnd,
    handlePageChange,
  };
}
