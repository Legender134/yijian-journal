import { intentTarget, readIntentValues, writeIntentValues } from '../intent-draft-views.js';

export function createDraftCoordinator(runtime, deps = {}) {
  const {
    doc,
    root,
    overlay,
    crypto = globalThis.crypto,
    structuredClone = globalThis.structuredClone,
    setTimeout = globalThis.setTimeout,
    clearTimeout = globalThis.clearTimeout,
  } = deps;

  function intentEditorKey(fieldId, profileId = deps.profile().id) {
    return profileId + '\u0000' + fieldId;
  }

  function availableIntentDrafts(p = deps.profile()) {
    const rows = new Map((p.intentDrafts || []).map((row) => [row.id, row]));
    for (const [id, value] of runtime.pendingIntentDrafts)
      if (value.profileId === p.id)
        rows.set(id, {
          ...rows.get(id),
          ...value,
          revision: runtime.intentDraftVersions.get(id) ?? value.expectedRevision,
          pending: true,
          updatedAt: value.capturedAt,
        });
    return [...rows.values()].sort((a, b) =>
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')),
    );
  }

  function intentEditor(kind, targetId, context = {}, row = null, scope = overlay) {
    const value = {
      id: row?.id || crypto.randomUUID(),
      kind,
      targetId,
      context: structuredClone(context),
      profileId: deps.profile().id,
      expectedTarget: structuredClone(intentTarget(deps.profile(), kind, targetId, context)),
      scope,
      initial: row?.pending ? null : JSON.stringify(readIntentValues(kind, scope)),
      persisted: !!row && !row.pending,
    };
    runtime.intentDraftVersions.set(value.id, row?.revision || row?.expectedRevision || 0);
    if (value.persisted) runtime.intentDraftSaved.set(value.id, value.initial);
    return value;
  }

  function activateIntentEditor(kind, targetId, context = {}, row = null) {
    runtime.activeIntentEditor = intentEditor(kind, targetId, context, row);
    const dialog = overlay.querySelector('.modal');
    dialog?.classList.add('personal-intent-editor');
    dialog
      ?.querySelector('.modal-footer')
      ?.insertAdjacentHTML(
        'beforebegin',
        '<p id="intent-draft-status" class="save-note" role="status">草稿自动暂存，保存后加入安排。</p>',
      );
    for (const button of dialog?.querySelectorAll('[data-action="close-overlay"]') || []) {
      if (button.closest('.modal-footer')) button.textContent = '暂存并关闭';
      button.setAttribute('aria-label', '暂存并关闭');
    }
    dialog
      ?.querySelector('.modal-footer')
      ?.insertAdjacentHTML(
        'beforeend',
        (['goal', 'journey-todo', 'journey-gift', 'craft-plan'].includes(kind)
          ? deps.act(
              'intent-draft-copy',
              kind === 'goal' &&
                (deps.itemGoal(runtime.activeIntentEditor.expectedTarget) ||
                  Object.hasOwn(row?.values || {}, 'quantity'))
                ? '另存此目标的编辑草稿'
                : '另存为新草稿',
              'text-btn',
              runtime.activeIntentEditor.id,
            )
          : '') +
          deps.act('intent-draft-recheck', '重新核对原安排…', 'text-btn', runtime.activeIntentEditor.id) +
          deps.act('intent-draft-discard', '放弃草稿…', 'text-btn', runtime.activeIntentEditor.id),
      );
    {
      const more = doc.createElement('details');
      more.className = 'gift-editor-actions';
      more.innerHTML = '<summary>更多操作</summary><div class="row wrap"></div>';
      for (const button of dialog.querySelectorAll(
        '.modal-footer [data-action="intent-draft-copy"],.modal-footer [data-action="intent-draft-recheck"],.modal-footer [data-action="intent-draft-discard"],.modal-footer [data-action="journey-intent-remove"]',
      ))
        more.lastElementChild.append(button);
      const body = dialog.querySelector('.journey-intent-body');
      if (body) body.append(more);
      else dialog.querySelector('.modal-footer').before(more);
      dialog.querySelector('#intent-draft-status').textContent = row
        ? '已恢复草稿，保存后加入安排。'
        : '草稿自动暂存，保存后加入安排。';
    }
  }

  function captureIntentEditor(editor, force = false) {
    if (!editor || !editor.scope?.isConnected || editor.submitting || editor.committed) return;
    const values = readIntentValues(editor.kind, editor.scope),
      signature = JSON.stringify(values);
    if (signature === runtime.pendingIntentDrafts.get(editor.id)?.signature) return;
    if (
      runtime.writingIntentDraftId !== editor.id &&
      (signature === runtime.intentDraftSaved.get(editor.id) ||
        (!force && !editor.persisted && signature === editor.initial))
    ) {
      if (runtime.pendingIntentDrafts.delete(editor.id) && editor === runtime.activeIntentEditor) {
        const status = overlay.querySelector('#intent-draft-status');
        if (status) status.textContent = '已撤销本次编辑。';
      }
      return;
    }
    runtime.pendingIntentDrafts.set(editor.id, {
      type: 'intent-draft-put',
      id: editor.id,
      kind: editor.kind,
      targetId: editor.targetId,
      context: editor.context,
      values,
      expectedRevision: runtime.intentDraftVersions.get(editor.id) || 0,
      expectedTarget: editor.expectedTarget,
      profileId: editor.profileId,
      signature,
      capturedAt: new Date().toISOString(),
    });
    if (editor === runtime.activeIntentEditor) {
      const status = overlay.querySelector('#intent-draft-status');
      if (status) status.textContent = editor.kind === 'journey-gift' ? '正在暂存…' : '正在暂存这些编辑…';
    }
    clearTimeout(runtime.intentDraftTimer);
    runtime.intentDraftTimer = setTimeout(
      () =>
        flushIntentDrafts().catch((error) => {
          const status = overlay.querySelector('#intent-draft-status');
          if (status) status.textContent = '暂存未完成，编辑仍保留：' + error.message;
          deps.toast('安排草稿未保存：' + error.message, true);
        }),
      300,
    );
  }

  function captureIntentDrafts(force = false) {
    captureIntentEditor(runtime.activeIntentEditor, force);
    for (const editor of runtime.itineraryIntentEditors.values())
      if (editor.profileId === deps.profile()?.id) captureIntentEditor(editor);
  }

  function flushIntentDrafts(onlyId = null) {
    clearTimeout(runtime.intentDraftTimer);
    const task = runtime.intentDraftQueue
      .catch(() => {})
      .then(async () => {
        const failures = [];
        for (const id of onlyId ? [onlyId] : [...runtime.pendingIntentDrafts.keys()]) {
          try {
            while (runtime.pendingIntentDrafts.has(id)) {
              const captured = runtime.pendingIntentDrafts.get(id);
              const { signature, capturedAt, expectedTarget, ...command } = captured;
              command.expectedRevision = runtime.intentDraftVersions.get(id) || 0;
              if (!command.expectedRevision) command.expectedTarget = expectedTarget;
              let next;
              try {
                next = await deps.mutation(command, () => {
                  if (runtime.pendingIntentDrafts.get(id) !== captured) return false;
                  runtime.writingIntentDraftId = id;
                  return true;
                });
              } finally {
                runtime.writingIntentDraftId = null;
              }
              if (!next) continue;
              const saved = next.profiles
                .find((row) => row.id === command.profileId)
                ?.intentDrafts?.find((row) => row.id === id);
              if (!saved) throw Error('安排草稿保存结果缺失，编辑仍保留');
              runtime.intentDraftVersions.set(id, saved.revision);
              runtime.intentDraftSaved.set(id, signature);
              if (runtime.pendingIntentDrafts.get(id) === captured) runtime.pendingIntentDrafts.delete(id);
              for (const editor of [runtime.activeIntentEditor, ...runtime.itineraryIntentEditors.values()])
                if (editor?.id === id) editor.persisted = true;
              deps.render(true);
              if (runtime.activeIntentEditor?.id === id) {
                const status = overlay.querySelector('#intent-draft-status');
                if (status && !runtime.pendingIntentDrafts.has(id))
                  status.textContent =
                    runtime.activeIntentEditor.kind === 'journey-gift'
                      ? '已暂存，可稍后继续。'
                      : '这些编辑已暂存在本机，关闭或重启后可继续。';
              }
            }
          } catch (error) {
            failures.push(error);
          }
        }
        if (failures.length) throw failures[0];
      });
    runtime.intentDraftQueue = task;
    return task;
  }

  async function commitIntentEditor(editor) {
    if (!editor || editor.profileId !== deps.profile().id) throw Error('请重新打开当前周目的安排');
    captureIntentEditor(editor, true);
    await flushIntentDrafts(editor.id);
    const current = runtime.state.profiles
      .find((p) => p.id === editor.profileId)
      ?.intentDrafts?.find((row) => row.id === editor.id);
    if (!current) throw Error('请先找回当前编辑的安排草稿');
    editor.submitting = true;
    try {
      await deps.mutation({
        type: 'intent-draft-commit',
        id: editor.id,
        expectedDraft: structuredClone(current),
        profileId: editor.profileId,
      });
      editor.committed = true;
      runtime.pendingIntentDrafts.delete(editor.id);
    } catch (error) {
      editor.submitting = false;
      throw error;
    }
  }

  function captureJournalDraft(force = false) {
    const form = doc.querySelector('#journal-entry-form');
    if (!form || form.dataset.committed === 'true' || form.dataset.submitting === 'true') return;
    const value = deps.eventJournalViews.readDraft(form);
    const signature = JSON.stringify(value);
    if (signature === runtime.pendingJournalDrafts.get(value.id)?.signature) return;
    if (
      runtime.writingJournalDraftId !== value.id &&
      (signature === runtime.journalDraftSaved.get(value.id) ||
        (!force && !form.dataset.draftPersisted && signature === form.dataset.initial))
    ) {
      if (runtime.pendingJournalDrafts.delete(value.id)) {
        const status = doc.querySelector('#journal-draft-status');
        if (status) status.textContent = '已撤销本次编辑。';
      }
      return;
    }
    runtime.pendingJournalDrafts.set(value.id, { ...value, signature });
    const status = doc.querySelector('#journal-draft-status');
    if (status) status.textContent = '正在暂存到本机…';
    clearTimeout(runtime.journalDraftTimer);
    runtime.journalDraftTimer = setTimeout(
      () => flushJournalDrafts().catch((error) => deps.toast('记录草稿未保存：' + error.message, true)),
      300,
    );
  }

  function flushJournalDrafts() {
    clearTimeout(runtime.journalDraftTimer);
    const task = runtime.journalDraftQueue
      .catch(() => {})
      .then(async () => {
        while (runtime.pendingJournalDrafts.size) {
          const id = runtime.pendingJournalDrafts.keys().next().value;
          const value = runtime.pendingJournalDrafts.get(id);
          const { signature, ...intent } = value;
          const revision = runtime.journalDraftVersions.get(id) ?? intent.revision;
          let next;
          try {
            next = await deps.mutation({ ...intent, revision }, () => {
              if (runtime.pendingJournalDrafts.get(id) !== value) return false;
              runtime.writingJournalDraftId = id;
              return true;
            });
          } finally {
            runtime.writingJournalDraftId = null;
          }
          if (!next) continue;
          const saved = next.profiles
            .find((p) => p.id === intent.profileId)
            ?.journalDrafts?.find((d) => d.id === id);
          if (!saved) throw Error('草稿保存结果缺失，编辑仍保留');
          runtime.journalDraftVersions.set(id, saved.revision);
          const form = doc.querySelector('#journal-entry-form');
          if (form?.dataset.draftId === id) {
            form.dataset.draftRevision = saved.revision;
            form.dataset.draftPersisted = 'true';
          }
          // Only acknowledge this exact captured value. Later keystrokes remain queued.
          if (runtime.pendingJournalDrafts.get(id) === value) runtime.pendingJournalDrafts.delete(id);
          runtime.journalDraftSaved.set(id, JSON.stringify({ ...intent, revision: saved.revision }));
          deps.render(true);
          const status = doc.querySelector('#journal-draft-status');
          if (form?.dataset.draftId === id && status && !runtime.pendingJournalDrafts.has(id))
            status.textContent = '草稿已保存在本机；关闭或查资料后可在江湖记录中继续写。';
        }
      });
    runtime.journalDraftQueue = task;
    return task;
  }

  function availableJournalDrafts(p = deps.profile()) {
    const rows = new Map((p.journalDrafts || []).map((draft) => [draft.id, draft]));
    for (const [id, pending] of runtime.pendingJournalDrafts)
      if (pending.profileId === p.id)
        rows.set(id, {
          ...rows.get(id),
          ...pending,
          links: pending.links.map(
            (link) =>
              rows.get(id)?.links?.find((old) => old.type === link.type && old.id === link.id) || link,
          ),
          revision: runtime.journalDraftVersions.get(id) ?? pending.revision,
          pending: true,
        });
    return [...rows.values()].sort((a, b) =>
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')),
    );
  }

  function openJournalEditor(entry = null, draft = null) {
    const p = deps.profile();
    deps.showOverlay(
      deps.eventJournalViews.editDialog(p, entry, deps.journalIndex(), {
        draft,
        draftId: draft?.id || crypto.randomUUID(),
      }),
      true,
    );
    const form = doc.querySelector('#journal-entry-form');
    if (form) {
      if (!draft?.pending) form.dataset.initial = JSON.stringify(deps.eventJournalViews.readDraft(form));
      if (draft && !draft.pending) runtime.journalDraftSaved.set(draft.id, form.dataset.initial);
      runtime.journalDraftVersions.set(form.dataset.draftId, Number(form.dataset.draftRevision));
    }
  }

  function removePendingNodeDraft(id) {
    runtime.pendingNodeDrafts.delete(id);
    runtime.pendingNodeDraftBases.delete(id);
    runtime.pendingNodeDraftOwners.delete(id);
  }

  function nodeControlsDisabled(id, disabled) {
    if (runtime.currentDrawer?.type !== 'timeline' || runtime.currentDrawer.data.record.id !== id) return;
    for (const control of overlay.querySelectorAll(
      '#timeline-label,#timeline-note,[data-action="timeline-edit-save"],[data-action="timeline-bookmark"],[data-action="timeline-draft-discard"]',
    ))
      control.disabled =
        disabled ||
        !!(
          runtime.currentDrawer.data.draftConflict &&
          control.matches(
            '#timeline-label,#timeline-note,[data-action="timeline-edit-save"],[data-action="timeline-draft-discard"]',
          )
        );
  }

  async function reloadTimelineDrawer(drawer = runtime.currentDrawer) {
    if (drawer?.type !== 'timeline') return;
    const id = drawer.data.record.id;
    runtime.refreshingTimelineNodes.add(id);
    nodeControlsDisabled(id, true);
    try {
      const result = await deps.call('timelineInspect', id);
      if (runtime.currentDrawer !== drawer) return;
      runtime.currentDrawer = null;
      deps.rememberDrawer({ type: 'timeline', data: result }, true);
      deps.showOverlay(deps.timelineViews.preview(result), true);
    } finally {
      runtime.refreshingTimelineNodes.delete(id);
      nodeControlsDisabled(id, false);
    }
  }

  function sameNodeDraft(left, right) {
    if (!left || !right) return !left && !right;
    return left.label === right.label && left.note === right.note && left.at === right.at;
  }

  function isNodeEditConflict(error) {
    return ['TIMELINE_NODE_CHANGED', 'TIMELINE_DRAFT_CHANGED'].includes(error.code);
  }

  async function flushNodeDrafts() {
    await runtime.nodeDraftQueue.catch(() => {});
    for (const [id, value] of runtime.pendingNodeDrafts) {
      const owner = runtime.pendingNodeDraftOwners.get(id);
      const activity = await deps.call(
        'nodeDraft',
        id,
        value,
        runtime.pendingNodeDraftBases.get(id),
        owner?.observedDraft,
      );
      runtime.environment.activity = activity;
      if (owner) owner.observedDraft = activity.drafts[id] || null;
      if (runtime.pendingNodeDrafts.get(id) === value) removePendingNodeDraft(id);
    }
  }

  function captureNodeDraft() {
    if (
      runtime.currentDrawer?.type !== 'timeline' ||
      (runtime.compact && runtime.handbookSuspended) ||
      runtime.refreshingTimelineNodes.has(runtime.currentDrawer.data.record.id) ||
      runtime.currentDrawer.data.draftConflict
    )
      return runtime.nodeDraftQueue;
    const label = doc.querySelector('#timeline-label'),
      note = doc.querySelector('#timeline-note');
    if (!label || !note) return runtime.nodeDraftQueue;
    const draftOwner = runtime.currentDrawer.data;
    const { record } = draftOwner;
    const expected = { label: record.label || '', note: record.note || '' };
    const value = { label: label.value, note: note.value };
    const existing =
      runtime.pendingNodeDrafts.get(record.id) || runtime.environment.activity?.drafts[record.id];
    if (existing?.label === value.label && existing?.note === value.note) return runtime.nodeDraftQueue;
    if (
      value.label === (record.label || '') &&
      value.note === (record.note || '') &&
      !runtime.currentDrawer.data.draft
    )
      return runtime.nodeDraftQueue;
    runtime.currentDrawer.data.draft = value;
    runtime.pendingNodeDrafts.set(record.id, value);
    runtime.pendingNodeDraftBases.set(record.id, expected);
    runtime.pendingNodeDraftOwners.set(record.id, draftOwner);
    runtime.nodeDraftQueue = runtime.nodeDraftQueue
      .catch(() => {})
      .then(() => deps.call('nodeDraft', record.id, value, expected, draftOwner.observedDraft))
      .then((data) => {
        runtime.environment.activity = data;
        draftOwner.observedDraft = data.drafts[record.id] || null;
        if (runtime.pendingNodeDrafts.get(record.id) === value) removePendingNodeDraft(record.id);
        const status = doc.querySelector('#node-draft-status');
        if (runtime.currentDrawer?.data?.record?.id === record.id && status)
          status.textContent = '草稿已保存在本机；正式保存后才会更新节点。';
      });
    runtime.nodeDraftQueue.catch((e) => {
      const status = doc.querySelector('#node-draft-status');
      if (isNodeEditConflict(e) && runtime.currentDrawer?.data?.record?.id === record.id && status)
        status.innerHTML =
          '另一窗口已更新。' +
          deps.act('timeline-reload', '核对并保留输入', 'text-btn', record.id, 'refresh');
      else deps.toast('节点草稿未保存：' + e.message, true);
    });
    return runtime.nodeDraftQueue;
  }

  function captureNote(field) {
    if (!field) return;
    const id = field.dataset.profileId;
    const owner = runtime.state.profiles.find((row) => row.id === id);
    if (!owner) return;
    const previous = runtime.drafts.get(id) ?? owner.notes;
    const value = field.value;
    if (previous === value) return;
    const cleared = previous.trim() && !value.trim();
    if (cleared)
      runtime.pendingNoteClears.set(
        id,
        [
          ...(runtime.pendingNoteClears.get(id) || []).filter((row) => row.body !== previous),
          { body: previous },
        ].slice(-20),
      );
    runtime.noteVersions.set(id, (runtime.noteVersions.get(id) || 0) + 1);
    runtime.drafts.set(id, value);
    const status = doc.querySelector('#note-status');
    if (status) status.textContent = '正在保存…';
    clearTimeout(runtime.noteTimer);
    if (cleared) saveNote(id).catch(() => {});
    else runtime.noteTimer = setTimeout(() => saveNote(id).catch(() => {}), 700);
  }

  function saveNote(id = deps.profile().id) {
    clearTimeout(runtime.noteTimer);
    if (runtime.noteSaves.has(id)) return runtime.noteSaves.get(id);
    if (!runtime.drafts.has(id)) return Promise.resolve();
    const task = Promise.resolve()
      .then(async () => {
        while (runtime.drafts.has(id)) {
          const value = runtime.drafts.get(id);
          const version = runtime.noteVersions.get(id);
          const cleared = runtime.pendingNoteClears.get(id) || [];
          let skipped = false;
          try {
            await deps.mutation(
              {
                type: 'note',
                value,
                clearedValues: cleared.map((row) => row.body),
                profileId: id,
              },
              () => {
                const current = runtime.noteVersions.get(id) === version && runtime.drafts.get(id) === value;
                if (!current) skipped = true;
                return current;
              },
            );
            if (skipped) continue;
          } catch (e) {
            const el = deps.profile().id === id && doc.querySelector('#note-status');
            if (el) el.textContent = '保存失败，内容仍在编辑区；清空前的文字会在重试时保留';
            deps.toast(e.message, true);
            throw e;
          }
          const remaining = (runtime.pendingNoteClears.get(id) || []).filter((row) => !cleared.includes(row));
          if (remaining.length) runtime.pendingNoteClears.set(id, remaining);
          else runtime.pendingNoteClears.delete(id);
          const current = runtime.noteVersions.get(id) === version && runtime.drafts.get(id) === value;
          if (current) runtime.drafts.delete(id);
          const el = deps.profile().id === id && doc.querySelector('#note-status');
          if (el && current) el.textContent = '已保存到本机';
        }
      })
      .finally(() => runtime.noteSaves.delete(id));
    runtime.noteSaves.set(id, task);
    return task;
  }

  function itineraryDraftKey(id) {
    return deps.profile().id + '\u0000' + id;
  }

  function itineraryDraftValue(id, fallback) {
    const draft = availableIntentDrafts().find((row) => intentFieldId(row) === id);
    return (
      runtime.itineraryFormDrafts.get(itineraryDraftKey(id)) ??
      (draft ? (draft.values.name ?? draft.values.placeId) : fallback)
    );
  }

  function clearItineraryDraft(id) {
    runtime.itineraryFormDrafts.delete(itineraryDraftKey(id));
    runtime.itineraryIntentEditors.delete(intentEditorKey(id));
  }

  function intentFieldId(row) {
    if (row.kind === 'itinerary-name') return 'journey-itinerary-name';
    if (row.kind !== 'itinerary-choice') return '';
    const context = row.context;
    return (
      'itinerary-' +
      (context.mode === 'place' ? 'change' : context.mode) +
      '-' +
      (context.mode === 'continue' ? context.ownerId + '-' : '') +
      context.actionId
    );
  }

  function syncItineraryIntentEditors() {
    for (const field of root.querySelectorAll('[data-itinerary-draft]')) {
      const key = intentEditorKey(field.id),
        old = runtime.itineraryIntentEditors.get(key);
      const scope =
        field.id === 'journey-itinerary-name'
          ? field.closest('details')
          : field.closest('[data-itinerary-choice]');
      if (old && !old.committed) {
        const untouched =
          !old.persisted &&
          !old.submitting &&
          !runtime.pendingIntentDrafts.has(old.id) &&
          old.scope &&
          JSON.stringify(readIntentValues(old.kind, old.scope)) === old.initial;
        old.scope = scope;
        if (untouched) {
          old.expectedTarget = structuredClone(
            intentTarget(deps.profile(), old.kind, old.targetId, old.context),
          );
          old.initial = JSON.stringify(readIntentValues(old.kind, scope));
        }
        continue;
      }
      const row = availableIntentDrafts().find((draft) => intentFieldId(draft) === field.id);
      if (row) {
        runtime.itineraryIntentEditors.set(
          key,
          intentEditor(row.kind, row.targetId, row.context, row, scope),
        );
        continue;
      }
      if (field.id === 'journey-itinerary-name')
        runtime.itineraryIntentEditors.set(key, intentEditor('itinerary-name', '', {}, null, scope));
      else {
        const button = scope?.querySelector('[data-action^="journey-itinerary-"]');
        if (!button) continue;
        const mode = button.dataset.action.slice('journey-itinerary-'.length),
          ownerId = button.dataset.id;
        const actionId = mode === 'continue' ? button.dataset.targetId : ownerId;
        const plan = runtime.compact ? runtime.companionData : runtime.environment.journey;
        const label =
          plan?.actions?.find((action) => action.id === actionId)?.title ||
          scope.querySelector('strong')?.textContent ||
          scope.closest('article')?.querySelector('h3,strong')?.textContent ||
          '行程场景选择';
        const context = {
          mode,
          actionId,
          ...(mode !== 'add' ? { ownerId } : {}),
          label: label.slice(0, 360),
        };
        runtime.itineraryIntentEditors.set(
          key,
          intentEditor('itinerary-choice', mode === 'add' ? actionId : ownerId, context, null, scope),
        );
      }
    }
  }

  async function openIntentDraft(row) {
    if (
      row.kind === 'journey-place' &&
      !runtime.gameIndex.world.maps.some((place) => place.id === row.targetId)
    ) {
      deps.modal(
        '原地点未在当前资料中收录',
        '完整草稿仍保留，待核对资料后再安排。',
        deps.intentDraftViews.detail(
          row,
          runtime.gameIndex,
          intentTarget(deps.profile(), row.kind, row.targetId, row.context),
        ),
        deps.act('intent-draft-discard', '放弃这份草稿…', 'text-btn', row.id),
      );
      return;
    }
    if (row.kind.startsWith('journey-')) {
      deps.journeyDialog(row.kind.slice(8), row.targetId, row);
      return;
    }
    if (row.kind === 'goal') {
      deps.goalModal(row.targetId, row);
      return;
    }
    if (row.kind === 'craft-plan') {
      deps.craftPlanModal(
        row.targetId,
        row.context.list,
        row.values.addGoal,
        row.values.name,
        row.context.choices,
        row,
      );
      return;
    }
    deps.closeOverlay();
    runtime.route = 'journey';
    runtime.journeyView = { query: '', place: '', completed: true };
    const fieldId = intentFieldId(row);
    runtime.itineraryFormDrafts.set(intentEditorKey(fieldId), row.values.name ?? row.values.placeId);
    runtime.itineraryIntentEditors.delete(intentEditorKey(fieldId));
    deps.render();
    const field = doc.getElementById(fieldId);
    if (!field) {
      deps.modal(
        '原行动需要重新核对',
        '这份选择仍保留。当前行动清单已变化，请核对来源后再安排。',
        deps.intentDraftViews.detail(
          row,
          runtime.gameIndex,
          intentTarget(deps.profile(), row.kind, row.targetId, row.context),
        ),
        deps.act('intent-draft-discard', '放弃这份草稿…', 'text-btn', row.id),
      );
      return;
    }
    const scope =
      row.kind === 'itinerary-name' ? field.closest('details') : field.closest('[data-itinerary-choice]');
    writeIntentValues(row.kind, row.values, scope);
    runtime.itineraryIntentEditors.set(
      intentEditorKey(fieldId),
      intentEditor(row.kind, row.targetId, row.context, row, scope),
    );
    for (const details of root.querySelectorAll('details')) if (details.contains(field)) details.open = true;
    field.scrollIntoView({ block: 'center' });
    field.focus();
  }

  const boundaryDrafts = {
    captureNote,
    captureNodeDraft,
    captureJournalDraft,
    captureIntentDrafts,
    flushNodeDrafts,
    flushJournalDrafts,
    flushIntentDrafts,
    saveNote,
    ...deps.boundaryDrafts,
  };

  async function prepareQuit() {
    await boundaryDrafts.captureNodeDraft().catch(() => {});
    boundaryDrafts.captureJournalDraft();
    boundaryDrafts.captureIntentDrafts();
    try {
      await boundaryDrafts.flushNodeDrafts();
      await boundaryDrafts.flushJournalDrafts();
      await boundaryDrafts.flushIntentDrafts();
      await Promise.all([...runtime.drafts.keys()].map(boundaryDrafts.saveNote));
      return true;
    } catch (error) {
      deps.modal(
        runtime.pendingIntentDrafts.size
          ? '仍有个人安排未暂存'
          : runtime.pendingJournalDrafts.size
            ? '仍有记录草稿未保存'
            : runtime.pendingNodeDrafts.size
              ? '仍有节点草稿未保存'
              : '仍有笔记未保存',
        error.message,
        '<p>请先保留并处理未保存的编辑。已有磁盘草稿会保留；只有明确放弃后才会退出。</p>',
        runtime.pendingNodeDrafts.size ||
          runtime.pendingJournalDrafts.size ||
          runtime.pendingIntentDrafts.size
          ? `${runtime.pendingIntentDrafts.size ? deps.act('intent-drafts', '保留并查看安排草稿', 'btn primary') : ''}${runtime.pendingJournalDrafts.size ? deps.act('journal-drafts', '保留并查看记录草稿', 'btn primary') : ''}${runtime.pendingNodeDrafts.size ? deps.act('node-pending-review', '查看未保存的节点输入', 'btn primary', runtime.pendingNodeDrafts.keys().next().value) : ''}<button class="btn danger" data-action="window-quit-discard"${runtime.quitIntent ? ' disabled' : ''}>放弃未保存的编辑并退出</button>`
          : '',
      );
      return false;
    }
  }

  function handleBeforeUnload(event) {
    boundaryDrafts.captureNodeDraft();
    boundaryDrafts.captureJournalDraft();
    boundaryDrafts.captureIntentDrafts();
    if (
      runtime.drafts.size ||
      runtime.pendingNodeDrafts.size ||
      runtime.pendingJournalDrafts.size ||
      runtime.pendingIntentDrafts.size
    ) {
      const quitting = runtime.quitIntent;
      event.preventDefault();
      event.returnValue = false;
      Promise.all([
        boundaryDrafts.flushNodeDrafts(),
        boundaryDrafts.flushJournalDrafts(),
        boundaryDrafts.flushIntentDrafts(),
        ...[...runtime.drafts.keys()].map((id) => boundaryDrafts.saveNote(id)),
      ])
        .then(() => deps.call('window', quitting ? 'quit' : 'close'))
        .catch((e) => {
          deps.toast('退出前草稿未保存：' + e.message, true);
          if (quitting) deps.handle('window-quit').catch((error) => deps.toast(error.message, true));
        });
    }
  }

  function handleQuitRequested({ cancelled }) {
    runtime.quitIntent = !cancelled;
    if (cancelled) {
      const discard = doc.querySelector('[data-action="window-quit-discard"]');
      if (discard) discard.disabled = false;
    }
    return cancelled ? false : prepareQuit();
  }

  async function flushAllDrafts() {
    boundaryDrafts.captureNote(doc.querySelector('#note'));
    boundaryDrafts.captureNodeDraft();
    boundaryDrafts.captureJournalDraft();
    boundaryDrafts.captureIntentDrafts();
    await boundaryDrafts.flushNodeDrafts();
    await boundaryDrafts.flushJournalDrafts();
    await boundaryDrafts.flushIntentDrafts();
    for (const id of [...runtime.drafts.keys()]) await boundaryDrafts.saveNote(id);
  }

  async function handleWindowHide() {
    try {
      await flushAllDrafts();
      deps.closeOverlay();
    } catch (error) {
      await deps.call('window', 'main');
      deps.toast('草稿未保存，编辑窗口已保留：' + error.message, true);
    }
  }

  return {
    intentEditorKey,
    availableIntentDrafts,
    intentEditor,
    activateIntentEditor,
    captureIntentEditor,
    captureIntentDrafts,
    flushIntentDrafts,
    commitIntentEditor,
    captureJournalDraft,
    flushJournalDrafts,
    availableJournalDrafts,
    openJournalEditor,
    removePendingNodeDraft,
    nodeControlsDisabled,
    reloadTimelineDrawer,
    sameNodeDraft,
    isNodeEditConflict,
    flushNodeDrafts,
    captureNodeDraft,
    captureNote,
    saveNote,
    itineraryDraftKey,
    itineraryDraftValue,
    clearItineraryDraft,
    intentFieldId,
    syncItineraryIntentEditors,
    openIntentDraft,
    prepareQuit,
    handleBeforeUnload,
    handleQuitRequested,
    flushAllDrafts,
    handleWindowHide,
  };
}
