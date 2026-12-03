import {
  iconButton,
  esc,
  icon,
  notice,
  when,
  pill,
  hours,
  bytes,
  kindIcon,
  empty,
} from './renderer-state.js';
import { codexEntries } from '../game-views.js';
import { placeChoiceLabel } from '../place-picker.js';
import {
  searchFilterFields,
  searchFilterSuggestions,
  compileSearch,
  compareSearchTitles,
} from '../search-query.js';
import { writeIntentValues } from '../intent-draft-views.js';

export function createOverlayController(runtime, deps = {}) {
  const { doc, win, root, overlay, CSS, setTimeout = globalThis.setTimeout } = deps;
  const {
    showOverlay: presentOverlay = showOverlay,
    modal: presentModal = modal,
    toast: notify = toast,
  } = deps;

  function showOverlay(html, drawer = false, preserve = false, opener = null, retainDrawer = false) {
    const previewReading = preserve ? deps.entityPreviews.captureWithin(overlay) : null;
    const referenceFocus = preserve ? deps.entityPreviews.captureFocusWithin(overlay) : null;
    deps.entityPreviews.close();
    ++runtime.backupPreviewRequest;
    if (
      runtime.resourcePriorityDraft &&
      !html.includes('class="resource-priority-editor"') &&
      (!drawer ||
        ![runtime.currentDrawer, ...runtime.drawerHistory].some(
          (view) => view?.type === 'resource-priority' && view.draft === runtime.resourcePriorityDraft,
        ))
    ) {
      runtime.resourcePriorityRequest++;
      runtime.resourcePriorityDraft = null;
    }
    deps.captureJournalDraft();
    deps.captureIntentDrafts();
    runtime.activeIntentEditor = null;
    const oldScroll = preserve ? overlay.querySelector('.drawer-body')?.scrollTop || 0 : 0;
    const focusedId = preserve && overlay.contains(doc.activeElement) ? doc.activeElement.id : null;
    const opened = preserve
      ? [...overlay.querySelectorAll('details[open]')].map(
          (e) => e.dataset?.persistDetail || e.id || e.querySelector('summary')?.textContent,
        )
      : [];
    if (!overlay.firstChild) runtime.lastFocus = opener || doc.activeElement;
    if (!drawer && !retainDrawer) {
      runtime.currentDrawer = null;
      runtime.drawerHistory.length = 0;
    }
    root.inert = true;
    deps.carryLiveChoice();
    overlay.innerHTML = `<div class="overlay-backdrop ${drawer ? 'drawer-backdrop' : ''}" data-backdrop="true">${html}</div>`;
    deps.dockLiveChoice(runtime.compact);
    if (
      runtime.compact &&
      ((drawer &&
        [
          'database',
          'world-quest',
          'world-place',
          'guide',
          'timeline',
          'save',
          'backup',
          'comparison',
          'entity-choice',
        ].includes(runtime.currentDrawer?.type)) ||
        html.includes('class="modal search-modal"')) &&
      !runtime.handbookSuspended
    ) {
      const head = overlay.querySelector('.drawer-head, .search-input');
      head
        ?.querySelector('[data-action="close-overlay"]')
        ?.insertAdjacentHTML(
          'beforebegin',
          iconButton('main', 'external', '打开完整手札', '', 'handbook-open'),
        );
    }
    if (drawer && runtime.drawerHistory.length)
      overlay
        .querySelector('.drawer-head')
        ?.insertAdjacentHTML(
          'afterbegin',
          iconButton(
            'drawer-back',
            'arrow',
            runtime.drawerHistory.at(-1).type === 'search' ? '返回搜索结果' : '返回上一页',
            '',
            'drawer-back',
          ),
        );
    const focusable = [
      ...(overlay.querySelector('.drawer, .modal') || overlay).querySelectorAll(
        'input,textarea,select,button',
      ),
    ].find((el) => !el.closest('.live-choice-dock'));
    ((focusedId && overlay.querySelector('#' + CSS.escape(focusedId))) || focusable)?.focus();
    if (preserve)
      for (const e of overlay.querySelectorAll('details'))
        e.open = opened.includes(e.dataset?.persistDetail || e.id || e.querySelector('summary')?.textContent);
    if (preserve && overlay.querySelector('.drawer-body'))
      overlay.querySelector('.drawer-body').scrollTop = oldScroll;
    if (preserve) {
      deps.entityPreviews.restoreFocusWithin(overlay, referenceFocus);
      deps.entityPreviews.restoreWithin(overlay, previewReading);
    }
    if (runtime.currentDrawer?.type === 'timeline')
      deps.nodeControlsDisabled(
        runtime.currentDrawer.data.record.id,
        runtime.submittingNodes.has(runtime.currentDrawer.data.record.id) ||
          runtime.refreshingTimelineNodes.has(runtime.currentDrawer.data.record.id),
      );
    if (runtime.currentDrawer?.type === 'timeline') deps.updateHealth(runtime.environment.health);
  }

  function dismissOverlay() {
    const backup = runtime.backupRenameDraft;
    if (backup && overlay.querySelector('[data-action="backup-rename-save"]')) {
      runtime.backupRenameDraft = null;
      const previousOverlay = overlay.firstChild,
        request = ++runtime.backupPreviewRequest,
        scope = backupPreviewScope();
      deps
        .call('inspectBackup', backup.id)
        .then((current) => {
          if (
            overlay.firstChild !== previousOverlay ||
            request !== runtime.backupPreviewRequest ||
            scope !== backupPreviewScope()
          )
            return;
          runtime.drawerHistory.splice(0, runtime.drawerHistory.length, ...backup.history);
          showBackupPreview({ type: 'backup', data: current, status: 'verified', scope });
          overlay.querySelector('[data-action="backup-rename"]')?.focus({ preventScroll: true });
          overlay.querySelector('.drawer-body').scrollTop = backup.scroll;
        })
        .catch((error) => {
          if (
            overlay.firstChild !== previousOverlay ||
            request !== runtime.backupPreviewRequest ||
            scope !== backupPreviewScope()
          )
            return;
          closeOverlay();
          notify('无法重新打开备份预览：' + error.message, true);
        });
      return;
    }
    const note = runtime.noteRestoreConfirmation;
    if (note && overlay.querySelector('[data-note-restore-preview]')) {
      runtime.noteRestoreConfirmation = null;
      if (note.profileId === deps.profile().id) {
        showNoteHistory(note.returnContext);
        return;
      }
    }
    const draft = runtime.journalRemoveDraft;
    if (
      draft?.mode === 'single' &&
      draft.returnToRecord &&
      overlay.querySelector('[data-action="journal-entry-remove-confirm"]')
    ) {
      runtime.journalRemoveDraft = null;
      if (
        draft.profileId === deps.profile().id &&
        deps.profile().journalEntries?.some((entry) => entry.id === draft.id)
      ) {
        presentOverlay(deps.eventJournalViews.detail(deps.profile(), draft.id), true);
        overlay.querySelector('[data-action="journal-entry-remove"]')?.focus({ preventScroll: true });
        overlay.querySelector('.drawer-body').scrollTop = draft.scroll;
        return;
      }
    }
    const intent = runtime.journeyTrashConfirmation;
    if (
      intent?.type === 'remove' &&
      intent.returnContext &&
      overlay.querySelector('[data-action="journey-intent-remove-confirm"]')
    ) {
      runtime.journeyTrashConfirmation = null;
      if (intent.profileId === deps.profile().id) {
        overlay.replaceChildren(intent.returnContext.content);
        runtime.activeIntentEditor = intent.returnContext.editor;
        runtime.journeyDraft = intent.returnContext.draft;
        overlay.querySelector('[data-action="journey-intent-remove"]')?.focus({ preventScroll: true });
        overlay.querySelector('.journey-intent-body').scrollTop = intent.returnContext.scroll;
        if (runtime.journeyDraft?.kind === 'gift') deps.loadGiftStock(runtime.journeyDraft);
        return;
      }
    }
    closeOverlay();
  }

  function closeOverlay() {
    ++runtime.backupPreviewRequest;
    runtime.backupRenameDraft = null;
    runtime.noteRestoreConfirmation = null;
    runtime.journalRemoveDraft = null;
    runtime.journeyTrashConfirmation = null;
    runtime.itineraryClearConfirmation = null;
    runtime.craftCompletionDraft = null;
    runtime.resourcePriorityRequest++;
    runtime.resourcePriorityDraft = null;
    deps.captureNodeDraft();
    deps.captureJournalDraft();
    deps.captureIntentDrafts();
    runtime.activeIntentEditor = null;
    win.journal.timelineRelease().catch(() => {});
    runtime.detailRequest++;
    runtime.comparisonState = null;
    runtime.currentDrawer = null;
    runtime.drawerHistory.length = 0;
    deps.carryLiveChoice();
    overlay.innerHTML = '';
    root.inert = false;
    runtime.drawerId = null;
    runtime.databaseId = null;
    runtime.revealed = false;
    let returnFocus = runtime.lastFocus?.isConnected ? runtime.lastFocus : null;
    if (!returnFocus && runtime.lastFocus?.id)
      returnFocus = root.querySelector('#' + CSS.escape(runtime.lastFocus.id));
    if (!returnFocus && runtime.lastFocus?.dataset.action) {
      const matches = [...root.querySelectorAll('[data-action]')].filter((element) =>
        ['action', 'id', 'direction', 'targetId'].every(
          (key) => element.dataset[key] === runtime.lastFocus.dataset[key],
        ),
      );
      if (matches.length === 1) returnFocus = matches[0];
    }
    (returnFocus || root.querySelector('.nav-btn.active, .compact-tab.active'))?.focus();
    deps.entityPreviews.close(true);
  }

  function modal(title, description, body, footer, retainDrawer = false, closeLabel = '取消') {
    presentOverlay(
      `<section class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="row between"><h2>${esc(title)}</h2>${iconButton('close-overlay', 'close', '关闭')}</div>${description ? `<p>${esc(description)}</p>` : ''}${body}<div class="modal-footer">${deps.act('close-overlay', esc(closeLabel), 'btn')}${footer}</div></section>`,
      false,
      false,
      null,
      retainDrawer,
    );
  }

  function toast(text, error = false, recoveryAction = '') {
    const div = doc.createElement('div');
    div.className = `toast${error ? ' error' : ''}`;
    div.innerHTML = `${icon(error ? 'info' : 'check')}<span>${esc(text)}</span>${recoveryAction}`;
    if (recoveryAction) div.style.pointerEvents = 'auto';
    const container = doc.querySelector('#toasts');
    container.append(div);
    while (container.children.length > 2) container.firstElementChild.remove();
    setTimeout(() => div.remove(), error || recoveryAction ? 7000 : 3300);
  }

  function showComparison(rightName = '', previous = null) {
    const files = runtime.environment.saves.files.filter((f) => f.metadata);
    if (!files.length && !previous) throw Error('请先连接至少一份可读取的游戏存档');
    runtime.comparisonState = previous
      ? { ...previous }
      : {
          left: files.find((f) => f.name !== (rightName || files[0].name))?.name || files[0].name,
          right: rightName || files[0].name,
          result: null,
          query: '',
          questQuery: '',
          filter: 'all',
        };
    if (
      !files.some((f) => f.name === runtime.comparisonState.left) ||
      !files.some((f) => f.name === runtime.comparisonState.right)
    )
      runtime.comparisonState.result = null;
    deps.rememberDrawer(
      { type: 'comparison', data: runtime.comparisonState },
      runtime.currentDrawer?.type === 'comparison',
    );
    presentOverlay(deps.comparisonViews.shell(files, runtime.comparisonState), true);
    if (runtime.comparisonState.result)
      deps.comparisonViews.populate(
        runtime.comparisonState.result,
        runtime.gameIndex,
        runtime.comparisonState,
      );
  }

  async function readComparison() {
    const view = runtime.comparisonState,
      token = ++runtime.detailRequest;
    if (!view || !doc.querySelector('#compare-left')) return;
    view.left = doc.querySelector('#compare-left').value;
    view.right = doc.querySelector('#compare-right').value;
    view.result = null;
    const status = doc.querySelector('#compare-status'),
      container = doc.querySelector('#comparison-result');
    status.textContent = '正在读取两份记录…';
    container.innerHTML = '';
    container.setAttribute('aria-busy', 'true');
    try {
      const result = await deps.call('compareSaves', view.left, view.right);
      if (token !== runtime.detailRequest || runtime.comparisonState !== view) return;
      view.result = result;
      container.innerHTML = deps.comparisonViews.result(result, view);
      deps.comparisonViews.populate(result, runtime.gameIndex, view);
      status.textContent = '';
      const source = overlay.querySelector('.compare-source-selection');
      source.querySelector('summary').textContent = result.left.name + ' → ' + result.right.name;
      source.open = false;
      container.tabIndex = -1;
      container.focus({ preventScroll: true });
      container.scrollIntoView({ block: 'start' });
    } catch (error) {
      if (token === runtime.detailRequest && runtime.comparisonState === view) {
        status.textContent = '比较未完成';
        container.innerHTML = notice(error.message);
        throw error;
      }
    } finally {
      container.removeAttribute('aria-busy');
    }
  }

  function backupPreviewScope() {
    return JSON.stringify([runtime.route, runtime.state.activeProfileId, runtime.state.settings.savePath]);
  }

  function backupPreviewCurrent(view, request, owner, scope) {
    return (
      request === runtime.backupPreviewRequest &&
      runtime.currentDrawer === view &&
      overlay.firstChild === owner &&
      scope === backupPreviewScope()
    );
  }

  function showBackupPreview(view, replace = false, preserve = false) {
    deps.rememberDrawer(view, replace);
    const b = view.data;
    if (view.status !== 'verified') {
      const busy = view.status === 'checking' || view.status === 'restoring';
      presentOverlay(
        `<section class="drawer save-drawer" role="dialog" aria-modal="true" aria-label="备份预览" data-backup-preview-state="${view.status}"><div class="drawer-head"><span class="small muted">存档匣 / 备份预览</span>${iconButton('close-overlay', 'close', '关闭详情')}</div><div class="drawer-body"><h1>${esc(b.label || '完整备份')}</h1>${b.createdAt ? `<p class="small muted">创建于 ${when(b.createdAt)}</p>` : ''}<div role="status">${notice(view.error || (view.status === 'checking' ? '正在重新校验副本并比较当前存档…' : '正在核对恢复请求。旧预览已失效，请等待本次结果。'), busy)}</div><p class="save-note">重新校验与预览成功后，才可再次恢复。</p>${deps.act('backup-folder', '打开这份副本', 'btn', b.id, 'folder')}</div><div class="drawer-actions">${busy ? '' : deps.act('backup-preview', '重新校验并预览', 'btn primary', b.id, 'refresh')}${deps.act('close-overlay', '关闭预览', 'btn')}</div></section>`,
        true,
        preserve,
      );
      return;
    }
    const c = b.comparison,
      status = { unchanged: '一致', changed: '将覆盖', missing: '将补回', unknown: '未对照' };
    presentOverlay(
      `<section class="drawer save-drawer" role="dialog" aria-modal="true" aria-label="备份预览" data-backup-preview-state="verified"><div class="drawer-head"><span class="small muted">存档匣 / 备份预览</span>${iconButton('close-overlay', 'close', '关闭详情')}</div><div class="drawer-body"><div class="tag-row">${pill('校验已通过', 'green')}${pill(`${b.files.length} 个文件`)}</div><h1>${esc(b.label)}</h1><p class="small muted">创建于 ${when(b.createdAt)}</p><div class="detail-block"><h3>与当前存档的区别</h3>${c.available ? `<div class="comparison-grid backup-preview-stats"><div><strong>${c.changed}</strong><span>内容不同</span></div><div><strong>${c.missing}</strong><span>当前缺少</span></div><div><strong>${c.unchanged}</strong><span>完全一致</span></div></div><p class="save-note">恢复会覆盖备份中的同名文件；当前目录中额外的 ${c.extra} 个文件会保留。</p>` : notice(c.error || '连接对应存档目录后，可以比较文件差异。', true)}</div><div class="detail-block"><h3>这份副本里的存档</h3><div class="backup-file-list">${b.files.map((f) => `<div><span class="spacer"><strong>${esc(f.name)}${f.metadata ? ` · ${deps.savedPlace(f.metadata)}` : ''}</strong><small>${f.metadata ? hours(f.metadata.playSeconds) + ' · ' : ''}${when(f.modifiedAt)}</small></span>${pill(status[f.status], f.status === 'changed' ? 'orange' : f.status === 'unchanged' ? 'green' : '')}</div>`).join('')}</div></div><details class="backup-source-details" data-persist-detail="backup-source-${esc(b.id)}"><summary>文件与来源</summary><p class="small muted mono">原目录：${esc(b.source)}</p>${b.files.map((f) => `<p class="small">${esc(f.name)} · ${bytes(f.bytes)}</p>`).join('')}</details>${c.available && c.sameSource === false ? '<p class="small muted">备份来源与当前目录不同，暂不能直接恢复。</p>' : ''}<div class="row mt">${deps.act('backup-rename', '修改备份名称', 'btn', b.id, 'edit')}${deps.act('backup-folder', '打开这份副本', 'btn', b.id, 'folder')}</div></div><div class="drawer-actions">${c.sameSource && !runtime.backupRestorePending ? deps.act('restore', '恢复这份存档', 'btn primary', b.id, 'refresh') + deps.act('close-overlay', '先不恢复', 'btn') : deps.act('close-overlay', '关闭预览', 'btn primary')}</div></section>`,
      true,
      preserve,
    );
  }

  function invalidateBackupPreview(message) {
    ++runtime.backupPreviewRequest;
    if (runtime.currentDrawer?.type !== 'backup') return;
    const view = runtime.currentDrawer;
    view.data = { id: view.data.id, label: view.data.label, createdAt: view.data.createdAt };
    view.status = 'invalid';
    view.error = message;
    showBackupPreview(view, true, true);
  }

  async function inspectBackupPreview(id) {
    const previous = runtime.currentDrawer?.type === 'backup' && runtime.currentDrawer.data.id === id;
    const b = (previous && runtime.currentDrawer.data) ||
      runtime.environment.backups.find((b) => b.id === id) || { id };
    const view = {
      type: 'backup',
      data: { id, label: b.label, createdAt: b.createdAt },
      status: 'checking',
    };
    showBackupPreview(view, previous, previous);
    const request = runtime.backupPreviewRequest,
      owner = overlay.firstChild,
      scope = backupPreviewScope();
    try {
      const inspected = await deps.call('inspectBackup', id);
      if (!backupPreviewCurrent(view, request, owner, scope)) return;
      if (runtime.backupRestorePending) {
        invalidateBackupPreview('恢复请求仍在处理。请等待本次结果后重新校验并预览。');
        return;
      }
      view.data = inspected;
      view.status = 'verified';
      view.scope = scope;
      showBackupPreview(view, true, true);
    } catch (error) {
      if (!backupPreviewCurrent(view, request, owner, scope)) return;
      invalidateBackupPreview('无法校验这份副本：' + error.message);
    }
    if (runtime.currentDrawer === view) return view;
  }

  async function restoreBackupPreview(id) {
    const view = runtime.currentDrawer;
    if (
      runtime.backupRestorePending ||
      view?.type !== 'backup' ||
      view.status !== 'verified' ||
      view.scope !== backupPreviewScope() ||
      view.data.id !== id ||
      !view.data.comparison.sameSource
    )
      return;
    runtime.backupRestorePending = true;
    view.data = { id, label: view.data.label, createdAt: view.data.createdAt };
    view.status = 'restoring';
    showBackupPreview(view, true, true);
    const request = runtime.backupPreviewRequest,
      owner = overlay.firstChild,
      scope = backupPreviewScope();
    try {
      const result = await deps.call('restore', id);
      if (result.cancelled) {
        if (backupPreviewCurrent(view, request, owner, scope))
          invalidateBackupPreview('已取消恢复，旧预览已失效。请重新校验后再恢复。');
        return;
      }
      if (scope === backupPreviewScope()) runtime.environment = result.environment;
      if (backupPreviewCurrent(view, request, owner, scope)) closeOverlay();
      deps.render(true);
      notify(`已恢复 ${result.restored} 个文件，恢复前副本已保留`);
    } catch (error) {
      if (!backupPreviewCurrent(view, request, owner, scope)) return;
      invalidateBackupPreview('恢复未完成，旧预览已失效：' + error.message);
    } finally {
      runtime.backupRestorePending = false;
    }
  }

  function searchModal(context) {
    if (!context) {
      runtime.worldRequest++;
      runtime.referenceSaveName = undefined;
      runtime.referenceFollow = deps.defaultFollow();
      runtime.referenceSave = null;
      runtime.worldView.referenceName = undefined;
      runtime.worldView.follow = deps.defaultFollow();
      runtime.worldView.reference = null;
    } else if (Object.hasOwn(context, 'referenceName')) {
      runtime.referenceSaveName = context.referenceName;
      runtime.referenceSave = context.reference;
      runtime.referenceFollow = context.follow;
    }
    deps.captureNodeDraft();
    runtime.detailRequest++;
    const value = context?.query ?? runtime.lastSearchQuery;
    presentOverlay(
      `<section class="modal search-modal" role="dialog" aria-modal="true" aria-label="搜索江湖索引"><label class="search-input">${icon('search')}<input id="global-search" role="combobox" aria-autocomplete="list" aria-controls="search-filter-options" aria-expanded="false" autofocus placeholder="找一位侠客，一本武学，一个地方……" maxlength="200" aria-label="全局搜索">${iconButton('close-overlay', 'close', '关闭搜索')}</label><details class="search-tools"><summary>全部 7 种筛选与语法 · 保存搜索</summary><div class="row wrap">${deps.act('search-save', '保存当前搜索', 'text-btn', '', 'star')}${deps.act('search-run', '绿色物品', 'chip', '种类:物品 品质:绿')}${deps.act('search-run', '未完成目标', 'chip', '种类:目标 状态:未完成')}</div><p class="small muted"><span id="saved-search-capacity"></span> · ${deps.act('search-manage', '管理已保存搜索', 'text-btn')}</p><div id="global-filter-help"></div></details><div id="global-filter-suggestions" class="search-filter-suggestions"></div><div id="global-results" class="search-results"></div><div class="search-foot">搜索效果、任务、地点与本周目记录 · Esc 关闭</div></section>`,
    );
    deps.rememberDrawer({
      type: 'search',
      query: value,
      personalAll: !!context?.personalAll,
      showSaved: !!context?.showSaved,
      selection: context?.selection,
    });
    const input = doc.querySelector('#global-search');
    input.value = value;
    showSearchResults(value);
    if (context) {
      doc.querySelector('#global-results').scrollTop = context.scroll || 0;
      const selected = [...overlay.querySelectorAll('.search-result')].find(
        (result) =>
          result.dataset.action === context.selection?.action && result.dataset.id === context.selection?.id,
      );
      (selected || input).focus();
    } else {
      input.focus();
      input.select();
    }
    loadSearchReference(runtime.currentDrawer);
  }

  async function loadSearchReference(search) {
    const name = runtime.referenceSaveName ?? deps.defaultReference();
    if (!name || runtime.referenceSave?.name === name) return;
    const request = runtime.handbookRequest;
    const profileId = deps.profile().id;
    let saved = null;
    try {
      saved = await deps.call('saveDetails', name);
    } catch {
      // Search remains available when this progress cannot be read.
    }
    if (
      runtime.currentDrawer !== search ||
      request !== runtime.handbookRequest ||
      deps.profile().id !== profileId
    )
      return;
    if ((runtime.referenceSaveName ?? deps.defaultReference()) !== name) return;
    runtime.referenceSaveName = name;
    runtime.referenceSave = saved;
    showSearchResults(search.query);
  }

  function searchQuestStatuses() {
    const name = runtime.referenceSaveName ?? deps.defaultReference();
    const saved =
      name &&
      (runtime.referenceSave?.name === name
        ? runtime.referenceSave
        : runtime.environment.saves.files.find((f) => f.name === name));
    const live = deps.followsLiveWorld() ? deps.currentFlow()?.liveReference : null;
    const labels = ['未开始', '进行中', '已失败', '未接取', '已完成'];
    return new Map(
      ((live || saved)?.metadata?.quests || []).map((task) => [
        task.id,
        task.status || labels[task.step] || '待核对',
      ]),
    );
  }

  function showSearchResults(value) {
    const results = overlay.querySelector('#global-results');
    if (!results) return;
    const capacity = overlay.querySelector('#saved-search-capacity');
    if (capacity) capacity.textContent = `已保存 ${deps.profile().savedSearches?.length || 0}/20 个搜索`;
    const search = runtime.currentDrawer?.type === 'search' ? runtime.currentDrawer : null;
    const changed = search && search.query !== value;
    const oldScroll = changed ? 0 : results.scrollTop;
    const focused = results.contains(doc.activeElement) ? doc.activeElement.dataset : null;
    if (changed) {
      search.personalAll = false;
      search.showSaved = false;
      delete search.selection;
    }
    runtime.lastSearchQuery = value;
    if (search) search.query = value;
    const q = value.trim();
    const statuses = searchQuestStatuses();
    const docs = [
      ...runtime.catalog.entries.map((e) => ({
        ...e,
        name: e.title,
        searchKind: e.kind,
        title: e.title,
        sub: e.location + ' · 精选线索',
        action: 'detail',
        glyph: kindIcon(e.kind),
        group: 'guides',
      })),
      ...codexEntries(runtime.gameIndex, statuses).map((e) => ({
        ...e,
        quality: deps.qualityText.quality(e),
        title: e.name,
        sub:
          deps.entityReferences.variantSummary(e.id) ||
          [e.kind, e.type === '人物资料' ? '' : e.type].filter(Boolean).join(' · '),
        action: e.kind === '任务' ? 'world-quest' : e.kind === '地点' ? 'world-place' : 'database-detail',
        glyph: { 物品: 'bag', 武学: 'sword', 人物: 'person', 配方: 'scroll', 任务: 'scroll', 地点: 'map' }[
          e.kind
        ],
        group: e.kind === '任务' ? 'quests' : e.kind === '地点' ? 'places' : 'database',
      })),
      ...deps.profile().goals.map((g) => {
        const status = deps.goalDone(g) ? '已完成' : '未完成',
          place =
            runtime.gameIndex.world.maps.filter((p) => p.id === g.placeId).length === 1
              ? runtime.gameIndex.world.maps.find((p) => p.id === g.placeId)
              : null,
          location = place ? placeChoiceLabel(place, runtime.gameIndex.world.maps) : '',
          context =
            g.source?.type === 'quest' && runtime.state.settings.spoiler === 'hints' && g.detail
              ? '任务备忘 · 可能涉及剧情'
              : g.detail,
          sub = ['我的目标', status, location].filter(Boolean).join(' · ');
        return {
          ...g,
          kind: '目标',
          name: g.title,
          status,
          location,
          context,
          sub,
          searchLabel: [g.title, sub, context].filter(Boolean).join(' · '),
          action: 'search-goal',
          glyph: 'bag',
          group: 'personal',
        };
      }),
      ...(deps.profile().craftPlans || []).map((p) => ({
        ...p,
        kind: '计划',
        title: p.name,
        description: deps.craftRecipeSummary(p.list),
        sub: '制作计划 · ' + deps.craftRecipeSummary(p.list),
        action: 'craft-plan-open',
        glyph: 'leaf',
        group: 'personal',
      })),
      ...(runtime.environment.journey?.profileId === deps.profile().id
        ? runtime.environment.journey.actions
            .filter((a) => !a.gameComplete && !a.userDone && !a.handled)
            .map((a) => ({
              id: a.id,
              kind: '行动',
              title: a.title,
              detail: a.detail,
              location: a.places.map((p) => p.name).join(' '),
              sub: '这一程做什么 · ' + (a.progress?.label || '待处理'),
              action: 'journey-focus',
              glyph: 'map',
              group: 'personal',
            }))
        : []),
      ...(deps.profile().journalEntries || [])
        .slice()
        .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
        .map((e) => ({
          ...e,
          kind: '记录',
          title: e.title,
          detail: [e.body, ...e.tags, ...e.links.map((link) => link.label)].join(' '),
          location: e.links
            .filter((link) => link.type === 'place')
            .map((link) => link.label)
            .join(' '),
          sub: when(e.occurredAt) + ' · ' + e.body.slice(0, 80),
          action: 'journal-entry-open',
          glyph: 'feather',
          group: 'records',
        })),
      ...(deps.profile().notes
        ? [
            {
              id: deps.profile().id,
              kind: '笔记',
              title: '江湖随手记',
              detail: deps.profile().notes,
              sub: '本周目的随手记',
              action: 'search-note',
              glyph: 'edit',
              group: 'personal',
            },
          ]
        : []),
    ];
    const values = Object.fromEntries(
      searchFilterFields.map((field) => [
        field.key,
        [
          ...new Set(
            [
              ...(field.key === 'quality' || field.key === 'status' || field.key === 'kind'
                ? field.examples
                : []),
              ...docs.flatMap((doc) =>
                field.key === 'kind'
                  ? doc.searchKind || doc.kind || []
                  : field.key === 'name'
                    ? doc.name || doc.title || []
                    : doc[field.key] || [],
              ),
            ].filter((value) => typeof value === 'string' && value.trim()),
          ),
        ],
      ]),
    );
    const input = overlay.querySelector('#global-search');
    const selectedSuggestion = !changed && runtime.searchSuggestions[runtime.searchSuggestionIndex]?.label;
    const focusedSuggestion =
      !changed && doc.activeElement.matches('[data-action="search-filter-suggestion"]')
        ? runtime.searchSuggestions[Number(doc.activeElement.dataset.id)]?.label
        : null;
    runtime.searchSuggestions = searchFilterSuggestions(value, input?.selectionStart ?? value.length, values);
    runtime.searchSuggestionIndex = runtime.searchSuggestions.length
      ? Math.max(
          0,
          runtime.searchSuggestions.findIndex((suggestion) => suggestion.label === selectedSuggestion),
        )
      : -1;
    renderSearchSuggestions();
    if (focusedSuggestion) {
      const index = runtime.searchSuggestions.findIndex(
        (suggestion) => suggestion.label === focusedSuggestion,
      );
      overlay
        .querySelector('[data-action="search-filter-suggestion"][data-id="' + index + '"]')
        ?.focus({ preventScroll: true });
    }
    const help = overlay.querySelector('#global-filter-help');
    if (help && !help.innerHTML) help.innerHTML = deps.searchHelpViews.help(values);
    let matches, compareTitles;
    try {
      matches = compileSearch(q);
      compareTitles = compareSearchTitles(q);
    } catch (e) {
      results.innerHTML = notice(e.message, true);
      runtime.searchResultMarkup.delete(results);
      results.scrollTop = 0;
      return;
    }
    const all = q
      ? docs.filter(matches)
      : docs.filter((d) => d.group === 'personal' || d.group === 'guides' || d.group === 'records');
    const quotas = { personal: 8, records: 8, database: 12, guides: 7, quests: 5, places: 4 };
    const matchedRecords = all.filter((d) => d.group === 'records').map((d) => d.id);
    if (q) runtime.journalView.globalMatchedIds = matchedRecords;
    const personal = all.filter((d) => d.group === 'personal').sort(compareTitles);
    const list = [];
    if (search?.personalAll) list.push(...personal);
    else
      for (const group of ['personal', 'records', 'database', 'guides', 'quests', 'places'])
        list.push(
          ...all
            .filter((d) => d.group === group)
            .sort(compareTitles)
            .slice(0, quotas[group]),
        );
    const more = search?.personalAll
      ? '<div class="row wrap">' +
        deps.act('search-personal-short', '返回快捷结果', 'text-btn', '', 'arrow') +
        '<span class="small muted">个人内容 ' +
        personal.length +
        ' 项 · 全部结果</span></div>'
      : '<div class="search-all-groups">' +
        (personal.length
          ? deps.act('search-personal-all', '个人内容 ' + personal.length + ' 项 · 查看全部', 'text-btn')
          : '') +
        [
          ['records', '江湖记录'],
          ['guides', '精选线索'],
          ['database', '全部图鉴'],
          ['quests', '任务'],
          ['places', '地点'],
        ]
          .filter(() => q)
          .map(([id, label]) => {
            const count = all.filter((d) =>
              id === 'database' ? ['database', 'quests', 'places'].includes(d.group) : d.group === id,
            ).length;
            return count
              ? '<button class="text-btn" data-action="search-all" data-id="' +
                  id +
                  '" data-query="' +
                  esc(q) +
                  '">' +
                  label +
                  ' ' +
                  count +
                  ' 项 · 查看全部</button>'
              : '';
          })
          .join('') +
        '</div>' +
        (q && !search?.showSaved ? '' : searchHistory());
    const markup =
      more +
      (list.length
        ? list
            .map(
              (e) =>
                (e.action === 'detail'
                  ? '<div role="button" tabindex="0" class="search-result" data-action="'
                  : '<button class="search-result" data-action="') +
                e.action +
                '" data-id="' +
                esc(e.id) +
                '"' +
                (e.searchLabel
                  ? ' aria-label="' + esc(e.searchLabel) + '" title="' + esc(e.searchLabel) + '"'
                  : '') +
                '><span class="result-icon">' +
                (e.action === 'database-detail' ? deps.picture(e.id, 'search') : icon(e.glyph || 'book')) +
                '</span><span class="spacer"><strong>' +
                (e.action === 'database-detail'
                  ? deps.qualityText.name(e.id, e.title)
                  : e.action === 'detail'
                    ? deps.entityReferences.text(e.title)
                    : esc(e.title)) +
                '</strong><small>' +
                esc(
                  e.sub + (e.action === 'database-detail' && e.quality ? ' · ' + e.quality + '色品质' : ''),
                ) +
                '</small>' +
                (e.context
                  ? '<small>' +
                    esc([...e.context].slice(0, 120).join('')) +
                    ([...e.context].length > 120 ? '…' : '') +
                    '</small>'
                  : '') +
                '</span>' +
                icon('chevron') +
                (e.action === 'detail' ? '</div>' : '</button>'),
            )
            .join('')
        : empty('暂时没有匹配内容', '可以搜索效果、材料、任务说明、个人目标，或使用下方筛选示例。'));
    if (runtime.searchResultMarkup.get(results) === markup) return;
    results.innerHTML = markup;
    runtime.searchResultMarkup.set(results, markup);
    if (!changed && focused)
      [...results.querySelectorAll('[data-action]')]
        .find((result) => result.dataset.action === focused.action && result.dataset.id === focused.id)
        ?.focus({ preventScroll: true });
    results.scrollTop = oldScroll;
  }

  function searchHistory() {
    return [
      ['savedSearches', '保存的搜索'],
      ['recentSearches', '最近使用'],
    ]
      .map(([key, title]) =>
        deps.profile()[key]?.length
          ? '<div class="search-history"><h3>' +
            title +
            '</h3>' +
            deps
              .profile()
              [key].map(
                (q) =>
                  '<div class="row"><button class="chip" data-action="search-run" data-id="' +
                  esc(q) +
                  '">' +
                  esc(q) +
                  '</button>' +
                  (key === 'savedSearches' ? iconButton('search-forget', 'trash', '移除保存的搜索', q) : '') +
                  '</div>',
              )
              .join('') +
            (key === 'recentSearches' ? deps.act('search-history-clear', '清空最近使用', 'text-btn') : '') +
            '</div>'
          : '',
      )
      .join('');
  }

  function renderSearchSuggestions() {
    const container = overlay.querySelector('#global-filter-suggestions'),
      input = overlay.querySelector('#global-search');
    if (!container || !input) return;
    container.innerHTML = deps.searchHelpViews.suggestions(
      runtime.searchSuggestions,
      runtime.searchSuggestionIndex,
    );
    input.setAttribute('aria-expanded', String(runtime.searchSuggestions.length > 0));
    if (runtime.searchSuggestions.length && runtime.searchSuggestionIndex >= 0)
      input.setAttribute('aria-activedescendant', 'search-filter-option-' + runtime.searchSuggestionIndex);
    else input.removeAttribute('aria-activedescendant');
  }

  function applySearchSuggestion(suggestion) {
    const input = overlay.querySelector('#global-search');
    if (!input) return;
    if (!suggestion) {
      notify('搜索内容最多 200 字，请先简化条件', true);
      return;
    }
    input.focus();
    input.setSelectionRange(0, input.value.length);
    // Preserve Chromium's edit history when accepting a filter completion.
    if (!doc.execCommand('insertText', false, suggestion.query)) {
      notify('未能补全，请直接输入筛选条件', true);
      return;
    }
    input.setSelectionRange(suggestion.caret, suggestion.caret);
    showSearchResults(input.value);
  }

  function changeReadingScale(direction) {
    const next = runtime.readingScaleQueue
      .catch(() => {})
      .then(async () => {
        const sizes = [100, 110, 125, 150],
          current = runtime.state.settings.readingScale || 100;
        const value =
          direction === 'reset'
            ? 100
            : direction === 'in'
              ? sizes.find((size) => size > current) || 150
              : sizes.findLast((size) => size < current) || 100;
        if (value !== current) await deps.mutation({ type: 'settings', value: { readingScale: value } });
      });
    runtime.readingScaleQueue = next;
    return next;
  }

  async function changeStage(id) {
    if (id === deps.profile().stage && deps.profile().stageConfirmed !== false) {
      closeOverlay();
      return;
    }
    const old = deps.profile().stage,
      earlier = deps.pending().filter((e) => e.checkpoint && e.stage < id);
    if (id > old && earlier.length) {
      presentModal(
        '推进前，再核对一下',
        `有 ${earlier.length} 条较早阶段的时机提醒还未标记。可以继续切换，稍后仍能在清单中找到它们。`,
        `<div class="small muted">${earlier
          .slice(0, 4)
          .map((e) => `<p>· ${esc(e.title)}</p>`)
          .join('')}</div>`,
        deps.act('stage-confirm', '仍然切换阶段', 'btn primary', String(id)),
      );
    } else {
      await deps.mutation({ type: 'stage', value: id });
      closeOverlay();
      notify('当前阶段已更新');
    }
  }

  function stageModal(selectCurrent = false) {
    presentModal(
      '流程阶段',
      '调整手札的提醒范围，现有标记保留。',
      `<div class="field"><label for="stage-select">当前阶段</label><select id="stage-select">${runtime.catalog.stages.map((s) => `<option value="${s.id}" ${s.id === deps.profile().stage ? 'selected' : ''}>${s.id + 1}. ${s.title} · ${s.sub}</option>`).join('')}</select></div>`,
      deps.act('stage-save', '保存进度', 'btn primary', selectCurrent ? 'current' : ''),
    );
  }

  function goalModal(id, savedDraft = null) {
    const g = id ? deps.profile().goals.find((x) => x.id === id) : null;
    const quantityField =
      deps.itemGoal(g) || Object.hasOwn(savedDraft?.values || {}, 'quantity')
        ? `<div class="field"><label for="goal-quantity">收集数量（件）</label><input id="goal-quantity" type="number" min="1" max="999" step="1" required value="${g?.source?.quantity || 1}"><p class="save-note">${g ? '按这件物品的数量核对行程与持有参照；默认 1 件，完成状态仍由你管理。' : '原物品目标已移除，草稿仍保留；请先恢复原目标再重新核对，正式保存会更新原目标。'}</p></div>`
        : '';
    runtime.journeyDraft =
      !quantityField && deps.personalGoal(g)
        ? {
            kind: 'goal',
            profileId: deps.profile().id,
            placePicker: {
              selectedId: savedDraft?.values.placeId ?? g?.placeId ?? '',
              query: savedDraft?.values.placeQuery || '',
              page: 1,
            },
          }
        : null;
    presentModal(
      g ? '编辑目标' : '添加目标',
      '',
      `<div class="field"><label for="goal-title">目标</label><input id="goal-title" maxlength="200" placeholder="例如：去青木舫找司马铃" value="${esc(g?.title || '')}"></div><div class="field"><label for="goal-detail">补充说明（可选）</label><textarea id="goal-detail" rows="3" maxlength="2000" placeholder="前置条件、所需物品">${esc(g?.detail || '')}</textarea></div>${runtime.journeyDraft ? deps.placePicker.field(runtime.gameIndex, runtime.journeyDraft.placePicker, '目标地点（可选）') + '<details class="small"><summary>地点与行程</summary><p>选定地点后，目标会加入该地点的行程。选择「地点未定」可移除地点。</p></details>' : ''}`,
      deps.act('goal-save', g ? '保存修改' : '放进行囊', 'btn primary', g?.id || ''),
    );
    if (quantityField)
      doc.querySelector('#goal-detail').closest('.field').insertAdjacentHTML('beforebegin', quantityField);
    doc.querySelector('#goal-title')?.focus();
    if (savedDraft) writeIntentValues('goal', savedDraft.values, overlay);
    deps.activateIntentEditor('goal', id || '', {}, savedDraft);
  }

  function profilesModal() {
    presentModal(
      '管理周目',
      '',
      `<div class="field"><label for="profile-select">切换周目</label><select id="profile-select">${runtime.state.profiles.map((p) => `<option value="${p.id}" ${p.id === deps.profile().id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div><div class="row mb">${deps.act('profile-switch', '切换', 'btn soft', '', '', '切换到此周目')}${deps.act('profile-rename', '重命名', 'text-btn', '', '', '重命名当前周目')}</div><div class="separator"></div><div class="field"><label for="profile-name">新周目名称</label><input id="profile-name" placeholder="例如：二周目 · 刀法之旅" maxlength="40"></div>`,
      deps.act('profile-create', '新建周目', 'btn primary'),
    );
  }

  function showNoteHistory(returnContext = null) {
    const rows = deps.profile().noteRevisions || [];
    presentModal(
      '随手记旧内容',
      '清空或改写前保留的文字按周目独立保存；最近 20 份可预览并放回随手记。',
      `<section data-note-history>${rows.map((row) => `<details class="detail-block" data-note-revision="${esc(row.id)}"><summary>${when(row.replacedAt)} · ${esc(row.body.slice(0, 80))}</summary><p class="preserve-text">${esc(row.body)}</p>${deps.act('note-restore-preview', '把这份旧内容放回随手记…', 'btn', row.id, 'refresh')}</details>`).join('') || empty('尚无旧内容', '编辑已有随手记或清空时，会自动保留之前的非空文字。')}</section>`,
      '',
    );
    if (returnContext) {
      for (const detail of overlay.querySelectorAll('[data-note-revision]'))
        detail.open = returnContext.opened.includes(detail.dataset.noteRevision);
      overlay
        .querySelector(
          `[data-note-revision="${CSS.escape(returnContext.id)}"] [data-action="note-restore-preview"]`,
        )
        ?.focus({ preventScroll: true });
      overlay.querySelector('.modal').scrollTop = returnContext.scroll;
    }
  }

  function handleKeyDown(event) {
    if (event.isComposing || runtime.composing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && ['=', '+', '-', '0'].includes(event.key)) {
      event.preventDefault();
      changeReadingScale(event.key === '0' ? 'reset' : event.key === '-' ? 'out' : 'in').catch((e) =>
        notify(e.message, true),
      );
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      searchModal();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (runtime.compact && !overlay.firstChild) {
        runtime.escapeCollapse = true;
        return;
      }
      dismissOverlay();
      return;
    }
    if (overlay.querySelector('#global-search')) {
      if (event.target.id === 'global-search' && runtime.searchSuggestions.length) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          runtime.searchSuggestionIndex =
            (runtime.searchSuggestionIndex +
              (event.key === 'ArrowDown' ? 1 : -1) +
              runtime.searchSuggestions.length) %
            runtime.searchSuggestions.length;
          renderSearchSuggestions();
          return;
        }
        if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
          event.preventDefault();
          applySearchSuggestion(runtime.searchSuggestions[Math.max(0, runtime.searchSuggestionIndex)]);
          return;
        }
      }
      const results = [...overlay.querySelectorAll('.search-result')];
      const index = results.indexOf(doc.activeElement);
      if (event.key === 'ArrowDown' && results.length) {
        event.preventDefault();
        results[Math.min(index + 1, results.length - 1)].focus();
        return;
      }
      if (event.key === 'ArrowUp' && index >= 0) {
        event.preventDefault();
        (results[index - 1] || overlay.querySelector('#global-search')).focus();
        return;
      }
      if (event.key === 'Enter' && event.target.id === 'global-search' && results.length) {
        event.preventDefault();
        results[0].click();
        return;
      }
    }
    if (event.key === 'Enter' && event.target.matches('input') && overlay.firstChild) {
      const submit = overlay.querySelector(
        '[data-action="goal-save"],[data-action="profile-rename-save"],[data-action="backup-confirm"],[data-action="backup-rename-save"]',
      );
      if (submit) {
        event.preventDefault();
        submit.click();
        return;
      }
    }
    if (
      (event.key === 'Enter' || event.key === ' ') &&
      event.target.matches('.entry-card, .search-result[role="button"]')
    ) {
      event.preventDefault();
      event.target.click();
      return;
    }
    if (event.key === 'Tab' && overlay.firstChild) {
      const focusable = [
        ...overlay.querySelectorAll('button,input,textarea,select,summary,[tabindex="0"]'),
      ].filter((e) => !e.disabled && e.getClientRects().length > 0);
      const first = focusable[0],
        last = focusable.at(-1);
      if (event.shiftKey && doc.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && doc.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  }

  function handleReadingWheel(event) {
    if (!event.ctrlKey || event.altKey || event.isComposing || runtime.composing || !event.deltaY) return;
    event.preventDefault();
    if (Date.now() - runtime.readingWheelAt < 180) return;
    runtime.readingWheelAt = Date.now();
    changeReadingScale(event.deltaY < 0 ? 'in' : 'out').catch((e) => notify(e.message, true));
  }

  function handleKeyUp(event) {
    if (
      event.target.id === 'global-search' &&
      ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) &&
      !event.isComposing &&
      !runtime.composing
    )
      showSearchResults(event.target.value);
    if (runtime.compact && event.key === 'Escape') {
      event.preventDefault();
      if (runtime.escapeCollapse) {
        runtime.escapeCollapse = false;
        deps.call('companionCollapse').catch((e) => notify(e.message, true));
      }
    }
  }

  return {
    showOverlay,
    dismissOverlay,
    closeOverlay,
    modal,
    toast,
    showComparison,
    readComparison,
    backupPreviewScope,
    backupPreviewCurrent,
    showBackupPreview,
    invalidateBackupPreview,
    inspectBackupPreview,
    restoreBackupPreview,
    searchModal,
    loadSearchReference,
    searchQuestStatuses,
    showSearchResults,
    searchHistory,
    renderSearchSuggestions,
    applySearchSuggestion,
    changeReadingScale,
    changeStage,
    stageModal,
    goalModal,
    profilesModal,
    showNoteHistory,
    handleKeyDown,
    handleReadingWheel,
    handleKeyUp,
  };
}
