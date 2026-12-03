import { renderNoteDifferences } from '../note-diff.js';
import { esc, when } from '../controllers/renderer-state.js';
import { insertSearchFilter } from '../search-query.js';

export function createJournalActions(runtime, deps = {}) {
  const {
    doc,
    root,
    overlay,
    CSS,
    FormData = globalThis.FormData,
    crypto = globalThis.crypto,
    structuredClone = globalThis.structuredClone,
  } = deps;

  function showJournalRevisions({ action, id }) {
    const historical = action.startsWith('historical-'),
      view = historical ? runtime.historyJournalView : runtime.journalView;
    const selected = historical ? deps.historyJournalProfile() : deps.profile();
    if (!selected) throw Error('周目已变化，请重新打开旧版本');
    view.revisions = !action.endsWith('-close');
    view.trash = false;
    view.revisionEntryId = action.endsWith('-entry') ? id : '';
    view.revisionPage = 1;
    view.revisionQuery = '';
    deps.closeOverlay();
    deps.render();
  }

  function setJournalRevisionsPage({ action, id }) {
    const view = action.startsWith('historical-') ? runtime.historyJournalView : runtime.journalView;
    view.revisionPage = Math.max(1, Number(id) || 1);
    deps.render(true);
  }

  function showJournalRevision({ action, id }) {
    const historical = action.startsWith('historical-');
    const selected = historical ? deps.historyJournalProfile() : deps.profile();
    if (!selected?.journalRevisions?.some((row) => row.id === id)) throw Error('旧版本已变化，请重新打开');
    deps.showOverlay(deps.eventJournalViews.revisionDetail(selected, id, historical), true);
  }

  function previewJournalRevisionAction({ action, id }) {
    const row = deps.profile().journalRevisions?.find((row) => row.id === id);
    if (!row) throw Error('旧版本已变化，请重新打开');
    const purge = action === 'journal-revision-purge-preview';
    runtime.journalRevisionConfirmation = {
      profileId: deps.profile().id,
      row: structuredClone(row),
      entry: structuredClone(
        deps.profile().journalEntries?.find((entry) => entry.id === row.entry.id) || null,
      ),
      type: purge ? 'journal-revision-purge' : 'journal-revision-restore',
    };
    deps.modal(
      purge ? '永久清除这个旧版本？' : '将旧版本另存为新记录？',
      purge
        ? '只清除下面这个旧版本，无法再从旧版本列表恢复。原记录、其他旧版本、草稿与已导出备份保留。'
        : '将下面的完整旧内容保存为一条独立新记录。原记录、后来新增内容、目标、行程与游戏存档保留。',
      deps.eventJournalViews.revisionContent(row),
      deps.act(
        'journal-revision-confirm',
        purge ? '永久清除这个旧版本' : '另存为新记录',
        purge ? 'btn danger' : 'btn primary',
        id,
      ),
    );
  }

  function toggleJournalTrash({ action }) {
    const historical = action.startsWith('historical-'),
      view = historical ? runtime.historyJournalView : runtime.journalView;
    if (historical && !deps.historyJournalProfile()) throw Error('历史周目已变化，请重新打开');
    view.trash = action.endsWith('-open');
    view.revisions = false;
    view.trashPage = 1;
    deps.closeOverlay();
    deps.render();
  }

  function setJournalTrashPage({ action, id }) {
    const view = action.startsWith('historical-') ? runtime.historyJournalView : runtime.journalView;
    view.trashPage = Math.max(1, Number(id) || 1);
    deps.render(true);
  }

  function showJournalTrashDetail({ action, id }) {
    const historical = action.startsWith('historical-'),
      selected = historical ? deps.historyJournalProfile() : deps.profile();
    if (!selected?.journalTrash?.some((row) => row.entry.id === id))
      throw Error('这条已删除记录已变化，请重新核对');
    deps.showOverlay(
      deps.eventJournalViews.detail(selected, id, { readOnly: true, trash: true, historical }),
      true,
    );
  }

  function previewJournalTrashAction({ action, id }) {
    const row = deps.profile().journalTrash?.find((row) => row.entry.id === id);
    if (!row) throw Error('这条已删除记录已变化，请重新核对');
    const purge = action === 'journal-trash-purge-preview';
    runtime.journalTrashConfirmation = {
      profileId: deps.profile().id,
      row: structuredClone(row),
      type: purge ? 'journal-trash-purge' : 'journal-trash-restore',
    };
    deps.modal(
      purge ? '永久清除这条记录？' : '恢复这条记录？',
      purge
        ? '清除后无法从已删除记录中恢复。已导出的备份仍保留；其他记录、草稿和目标保持。'
        : '找回这一条记录，保留后来写的内容；目标完成、行程与游戏存档保持。',
      `<p>${esc(row.entry.title)}</p><p class="preserve-text">${esc(row.entry.body)}</p>`,
      deps.act(
        'journal-trash-confirm',
        purge ? '永久清除这条记录' : '恢复这条记录',
        purge ? 'btn danger' : 'btn primary',
        id,
      ),
    );
  }

  function editJournalReferences({ action, id }) {
    const input = doc.querySelector('#journal-links');
    if (!input) return;
    const links = input.value
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (action === 'journal-reference-add' && !links.includes(id)) links.push(id);
    else if (action === 'journal-reference-remove' && links.includes(id)) links.splice(links.indexOf(id), 1);
    if (links.length > 8) throw Error('每条记录最多关联 8 项');
    input.value = links.join('\n');
    const form = doc.querySelector('#journal-entry-form'),
      entry = deps.profile().journalEntries?.find((e) => e.id === form?.dataset.entryId);
    doc.querySelector('#journal-selected-references').innerHTML = deps.eventJournalViews.selectedReferences(
      deps.profile(),
      deps.journalIndex(),
      links,
      entry,
    );
    deps.captureJournalDraft();
  }

  function filterJournal({ action }) {
    const historical = action.startsWith('historical-'),
      view = historical ? runtime.historyJournalView : runtime.journalView;
    if (historical && !deps.historyJournalProfile()) throw Error('历史周目已变化，请重新打开');
    const form = doc.querySelector(historical ? '#historical-journal-filter-form' : '#journal-filter-form');
    if (!form) return;
    const values = new FormData(form);
    for (const key of ['query', 'from', 'to', 'kind', 'tag'])
      view[key] = String(values.get('journal-' + key) || '');
    view.page = 1;
    deps.render(true);
  }

  return [
    [
      'note-history',
      async () => {
        await deps.saveNote();
        deps.showNoteHistory();
      },
    ],
    [
      'note-restore-preview',
      async ({ id }) => {
        await deps.saveNote();
        const row = deps.profile().noteRevisions?.find((row) => row.id === id);
        if (!row) throw Error('旧内容已变化，请重新打开随手记旧内容');
        runtime.noteRestoreConfirmation = {
          profileId: deps.profile().id,
          id,
          expectedValue: deps.profile().notes,
          returnContext: {
            id,
            scroll: overlay.querySelector('.modal')?.scrollTop || 0,
            opened: [...overlay.querySelectorAll('[data-note-revision][open]')].map(
              (row) => row.dataset.noteRevision,
            ),
          },
        };
        deps.modal(
          '将旧内容放回随手记？',
          '确认后替换当前随手记；当前非空文字会先保留为一份旧内容。目标、逐条记录和游戏进度继续沿用。',
          `<section data-note-restore-preview>${renderNoteDifferences(deps.profile().notes, row.body, esc)}<h3>将找回的完整文字</h3><p class="preserve-text">${esc(row.body)}</p><details><summary>当前随手记 · ${deps.profile().notes.length} 字</summary><p class="preserve-text">${esc(deps.profile().notes) || '当前为空'}</p></details></section>`,
          deps.act('note-restore-confirm', '确认放回随手记', 'btn primary', id, 'refresh'),
        );
      },
    ],
    [
      'note-restore-confirm',
      async ({ id }) => {
        const confirmation = runtime.noteRestoreConfirmation;
        if (!confirmation || confirmation.profileId !== deps.profile().id || confirmation.id !== id)
          throw Error('周目或旧内容已变化，请重新预览');
        await deps.mutation({
          type: 'note-restore',
          profileId: confirmation.profileId,
          id: confirmation.id,
          expectedValue: confirmation.expectedValue,
        });
        runtime.noteRestoreConfirmation = null;
        deps.closeOverlay();
        deps.render(true);
        deps.toast('旧内容已放回随手记；替换前的非空文字仍可找回');
      },
    ],
    ['journal-revisions-open', showJournalRevisions],
    ['historical-journal-revisions-open', showJournalRevisions],
    ['journal-revisions-entry', showJournalRevisions],
    ['historical-journal-revisions-entry', showJournalRevisions],
    ['journal-revisions-close', showJournalRevisions],
    ['historical-journal-revisions-close', showJournalRevisions],
    ['journal-revisions-page', setJournalRevisionsPage],
    ['historical-journal-revisions-page', setJournalRevisionsPage],
    ['journal-revision-detail', showJournalRevision],
    ['historical-journal-revision-detail', showJournalRevision],
    ['journal-revision-restore-preview', previewJournalRevisionAction],
    ['journal-revision-purge-preview', previewJournalRevisionAction],
    [
      'journal-revision-confirm',
      async ({ id }) => {
        const confirmation = runtime.journalRevisionConfirmation;
        if (!confirmation || confirmation.profileId !== deps.profile().id || confirmation.row.id !== id)
          throw Error('旧版本或周目已变化，请重新核对');
        await deps.mutation({
          type: confirmation.type,
          id,
          profileId: confirmation.profileId,
          expectedRevision: confirmation.row,
          expectedEntry: confirmation.entry,
        });
        runtime.journalRevisionConfirmation = null;
        deps.closeOverlay();
        deps.render(true);
        deps.toast(
          confirmation.type === 'journal-revision-restore'
            ? '旧版本已另存为新记录，原记录与后来内容保留'
            : '这个旧版本已永久清除',
        );
      },
    ],
    ['journal-trash-open', toggleJournalTrash],
    ['historical-journal-trash-open', toggleJournalTrash],
    ['journal-trash-close', toggleJournalTrash],
    ['historical-journal-trash-close', toggleJournalTrash],
    ['journal-trash-page', setJournalTrashPage],
    ['historical-journal-trash-page', setJournalTrashPage],
    ['journal-trash-detail', showJournalTrashDetail],
    ['historical-journal-trash-detail', showJournalTrashDetail],
    ['journal-trash-restore-preview', previewJournalTrashAction],
    ['journal-trash-purge-preview', previewJournalTrashAction],
    [
      'journal-trash-confirm',
      async ({ id }) => {
        const draft = runtime.journalTrashConfirmation;
        if (!draft || draft.profileId !== deps.profile().id || draft.row.entry.id !== id)
          throw Error('记录或周目已变化，请重新核对');
        await deps.mutation({
          type: draft.type,
          profileId: draft.profileId,
          ids: [id],
          expectedEntries: [draft.row],
        });
        runtime.journalTrashConfirmation = null;
        deps.closeOverlay();
        deps.render(true);
        deps.toast(
          draft.type === 'journal-trash-restore' ? '这条记录已恢复，后来写的内容保留' : '这条记录已永久清除',
        );
      },
    ],
    [
      'search-filter-suggestion',
      ({ id }) => {
        deps.applySearchSuggestion(runtime.searchSuggestions[Number(id)]);
      },
    ],
    [
      'search-filter-insert',
      ({ id }) => {
        const input = overlay.querySelector('#global-search');
        if (input)
          deps.applySearchSuggestion(
            insertSearchFilter(input.value, input.selectionStart ?? input.value.length, id),
          );
      },
    ],
    [
      'journal-drafts',
      () => {
        deps.closeOverlay();
        runtime.route = 'journal';
        deps.render();
      },
    ],
    [
      'journal-draft-resume',
      ({ id }) => {
        const draft = deps.availableJournalDrafts().find((row) => row.id === id);
        if (!draft) throw Error('草稿已不存在，请刷新后核对');
        const entry = deps.profile().journalEntries?.find((row) => row.id === draft.entryId);
        deps.openJournalEditor(entry || null, draft);
      },
    ],
    [
      'journal-draft-discard',
      ({ id }) => {
        deps.captureJournalDraft();
        const draftId = id || doc.querySelector('#journal-entry-form')?.dataset.draftId;
        const draft = deps.availableJournalDrafts().find((row) => row.id === draftId);
        if (!draft) {
          deps.closeOverlay();
          return;
        }
        deps.modal(
          '放弃这份记录草稿？',
          '只移除这份未完成的编辑，原来的正式记录仍保留。',
          '<p>' + esc(draft.title || '未命名草稿') + '</p>',
          deps.act('journal-draft-discard-confirm', '放弃这份草稿', 'btn danger', draftId),
        );
      },
    ],
    [
      'journal-draft-discard-confirm',
      async ({ id }) => {
        await runtime.journalDraftQueue.catch(() => {});
        const pending = runtime.pendingJournalDrafts.get(id);
        const existing = deps.profile().journalDrafts?.find((draft) => draft.id === id);
        if (existing)
          await deps.mutation({
            type: 'journal-draft-remove',
            id,
            revision: runtime.journalDraftVersions.get(id) ?? existing.revision,
          });
        if (runtime.pendingJournalDrafts.get(id) === pending) runtime.pendingJournalDrafts.delete(id);
        runtime.journalDraftVersions.delete(id);
        runtime.journalDraftSaved.delete(id);
        deps.closeOverlay();
        deps.render();
        deps.toast('所选草稿已放弃');
      },
    ],
    [
      'journal-draft-copy',
      async () => {
        deps.captureJournalDraft();
        await runtime.journalDraftQueue.catch(() => {});
        const form = doc.querySelector('#journal-entry-form');
        if (!form) throw Error('请先打开要另存的草稿');
        const original = deps.eventJournalViews.readDraft(form),
          newId = crypto.randomUUID();
        const copy = {
          ...original,
          id: newId,
          revision: 0,
          snapshotMode: original.snapshotMode === 'keep' ? 'none' : original.snapshotMode,
        };
        delete copy.entryId;
        delete copy.entryUpdatedAt;
        delete copy.entrySnapshot;
        if (deps.profile().journalDrafts?.some((draft) => draft.id === original.id))
          copy.sourceId = original.id;
        await deps.mutation(copy);
        runtime.pendingJournalDrafts.delete(original.id);
        form.dataset.committed = 'true';
        const draft = deps.profile().journalDrafts.find((row) => row.id === newId);
        deps.openJournalEditor(null, draft);
        deps.toast('已另存新草稿，原记录和原草稿保留');
      },
    ],
    [
      'journal-entry-new',
      async () => {
        await deps.saveNote();
        deps.openJournalEditor();
      },
    ],
    [
      'journal-entry-open',
      ({ id }) => {
        deps.closeOverlay();
        runtime.route = 'journal';
        deps.render();
        deps.showOverlay(deps.eventJournalViews.detail(deps.profile(), id), true);
        runtime.lastFocus =
          root.querySelector('[data-action="journal-entry-open"][data-id="' + CSS.escape(id) + '"]') ||
          root.querySelector('.nav-btn.active, .compact-tab.active');
      },
    ],
    [
      'journal-entry-edit',
      ({ id }) => {
        const entry = deps.profile().journalEntries?.find((e) => e.id === id);
        if (!entry || entry.kind !== 'manual') throw Error('这条手写记录已不存在');
        deps.openJournalEditor(entry);
      },
    ],
    [
      'journal-entry-save',
      async () => {
        const form = doc.querySelector('#journal-entry-form');
        if (!form) throw Error('请重新打开记录编辑');
        if (!form.reportValidity()) return;
        const intent = deps.eventJournalViews.readForm(form);
        deps.captureJournalDraft(true);
        form.dataset.submitting = 'true';
        const controls = [...overlay.querySelectorAll('input,select,textarea,button')].map((control) => [
          control,
          control.disabled,
        ]);
        for (const [control] of controls) control.disabled = true;
        try {
          await deps.flushJournalDrafts();
          await deps.mutation({
            type: 'journal-draft-commit',
            id: form.dataset.draftId,
            revision:
              runtime.journalDraftVersions.get(form.dataset.draftId) ?? Number(form.dataset.draftRevision),
            occurredAt: intent.occurredAt,
            profileId: form.dataset.profileId,
          });
          form.dataset.committed = 'true';
        } finally {
          delete form.dataset.submitting;
          for (const [control, disabled] of controls) control.disabled = disabled;
        }
        runtime.journalDraftSaved.delete(form.dataset.draftId);
        runtime.journalDraftVersions.delete(form.dataset.draftId);
        deps.closeOverlay();
        runtime.route = 'journal';
        deps.render();
        deps.toast('江湖记录已保存');
      },
    ],
    [
      'journal-entry-remove',
      ({ id }) => {
        const entry = deps.profile().journalEntries?.find((e) => e.id === id);
        if (!entry) throw Error('这条记录已不存在');
        const reading = overlay.querySelector('.drawer-body[data-journal-id]');
        runtime.journalRemoveDraft = {
          mode: 'single',
          profileId: deps.profile().id,
          id,
          entry: structuredClone(entry),
          returnToRecord: reading?.dataset.journalId === id,
          scroll: reading?.scrollTop || 0,
        };
        deps.modal(
          '删除这条记录？',
          '移入已删除记录，可逐条恢复；目标、行程和游戏存档保持。',
          '<p>' + esc(entry.title) + '</p>',
          deps.act('journal-entry-remove-confirm', '删除这条记录', 'btn danger', id),
        );
      },
    ],
    [
      'journal-entry-remove-confirm',
      async ({ id }) => {
        const draft = runtime.journalRemoveDraft;
        if (!draft || draft.mode !== 'single' || draft.id !== id || draft.profileId !== deps.profile().id)
          throw Error('记录或周目已变化，请关闭确认并重新核对');
        await deps.mutation({
          type: 'journal-entry-remove',
          id: draft.id,
          expectedEntry: draft.entry,
          profileId: draft.profileId,
        });
        runtime.journalRemoveDraft = null;
        deps.closeOverlay();
        deps.render();
      },
    ],
    [
      'journal-export',
      async () => {
        await deps.handle('export');
      },
    ],
    [
      'journal-remove-filtered',
      () => {
        const ids = deps.eventJournalViews.query(
          deps.profile(),
          runtime.journalView,
          deps.journalIndex(),
        ).matchedIds;
        if (!ids.length) return;
        const entries = deps.profile().journalEntries.filter((e) => ids.includes(e.id));
        runtime.journalRemoveDraft = {
          mode: 'batch',
          profileId: deps.profile().id,
          ids,
          entries: structuredClone(entries),
          updated: entries.map((e) => [e.id, e.updatedAt]),
        };
        deps.modal(
          '删除筛选出的 ' + ids.length + ' 条记录？',
          '下面所选记录会移入已删除记录，可逐条恢复；目标和行程状态保持。',
          '<ul>' +
            entries
              .slice(0, 20)
              .map((e) => '<li>' + esc(e.title) + ' · ' + when(e.occurredAt) + '</li>')
              .join('') +
            '</ul>' +
            (entries.length > 20 ? '<p>另有 ' + (entries.length - 20) + ' 条，范围为当前筛选结果。</p>' : ''),
          deps.act('journal-remove-filtered-confirm', '删除这 ' + ids.length + ' 条记录', 'btn danger'),
        );
      },
    ],
    [
      'journal-remove-filtered-confirm',
      async () => {
        const draft = runtime.journalRemoveDraft;
        if (
          !draft ||
          draft.mode !== 'batch' ||
          draft.profileId !== deps.profile().id ||
          draft.updated.some(
            ([id, time]) => deps.profile().journalEntries?.find((e) => e.id === id)?.updatedAt !== time,
          )
        )
          throw Error('所选记录或周目已变化，请重新核对筛选结果');
        await deps.mutation({
          type: 'journal-entries-remove',
          ids: draft.ids,
          expectedEntries: draft.entries,
          profileId: draft.profileId,
        });
        runtime.journalRemoveDraft = null;
        deps.closeOverlay();
        deps.render();
        deps.toast('所选记录已移入已删除记录，可以逐条恢复');
      },
    ],
    [
      'journal-reference-page',
      ({ id }) => {
        const input = doc.querySelector('#journal-reference-query');
        const results = doc.querySelector('#journal-reference-results');
        if (!input || !results) return;
        results.innerHTML = deps.eventJournalViews.referenceResults(
          deps.profile(),
          deps.journalIndex(),
          input.value,
          Number(id),
        );
        results.querySelector('[data-reference-page-heading]')?.focus({ preventScroll: true });
      },
    ],
    ['journal-reference-remove', editJournalReferences],
    ['journal-reference-add', editJournalReferences],
    ['historical-journal-filter', filterJournal],
    ['journal-filter', filterJournal],
    [
      'historical-journal-filter-clear',
      () => {
        runtime.historyJournalView = { query: '', from: '', to: '', kind: '', tag: '', page: 1 };
        deps.render();
      },
    ],
    [
      'historical-journal-tag-filter',
      ({ id }) => {
        runtime.historyJournalView = { query: '', from: '', to: '', kind: '', tag: id, page: 1 };
        deps.render();
      },
    ],
    [
      'historical-journal-page',
      ({ id }) => {
        runtime.historyJournalView.page = Math.max(1, Number(id) || 1);
        deps.render(true);
      },
    ],
    [
      'protection-journal-profile',
      ({ id }) => {
        if (!runtime.protectionView.history?.journal.profiles.some((p) => p.id === id))
          throw Error('历史周目已不存在');
        runtime.protectionView.journalProfileId = id;
        runtime.historyJournalView = { query: '', from: '', to: '', kind: '', tag: '', page: 1 };
        deps.render();
      },
    ],
    [
      'historical-journal-entry-open',
      ({ id }) => {
        const p = deps.historyJournalProfile();
        if (!p) throw Error('请重新选择历史周目');
        deps.showOverlay(deps.eventJournalViews.detail(p, id, { readOnly: true }), true);
      },
    ],
    [
      'journal-filter-clear',
      () => {
        runtime.journalView = { query: '', from: '', to: '', kind: '', tag: '', page: 1 };
        deps.render();
      },
    ],
    [
      'journal-tag-filter',
      ({ id }) => {
        runtime.journalView = { query: '', from: '', to: '', kind: '', tag: id, page: 1 };
        deps.render();
      },
    ],
    [
      'journal-page',
      ({ id }) => {
        runtime.journalView.page = Math.max(1, Number(id) || 1);
        deps.render(true);
      },
    ],
    [
      'journal-link',
      async ({ id }) => {
        const at = id.indexOf(':'),
          type = id.slice(0, at),
          entity = id.slice(at + 1);
        const entry = deps
          .profile()
          .journalEntries?.flatMap((e) => e.links)
          .find((link) => link.type === type && link.id === entity && !link.detached);
        if (!entry) throw Error('原关联已移除或不属于当前周目');
        if (type === 'database') await deps.showDatabaseDetail(entity);
        else if (type === 'quest' || type === 'place') await deps.showWorldDetail(entity, type);
        else if (type === 'guide') await deps.handle('detail', entity);
        else {
          deps.closeOverlay();
          runtime.route = type === 'goal' ? 'goals' : type === 'craft-plan' ? 'materials' : 'journey';
          deps.render();
        }
      },
    ],
    [
      'export',
      async () => {
        deps.captureJournalDraft();
        deps.captureIntentDrafts();
        await deps.flushJournalDrafts();
        await deps.flushIntentDrafts();
        await Promise.all([...runtime.drafts.keys()].map(deps.saveNote));
        const r = await deps.call('exportJournal');
        if (!r.cancelled) deps.toast('全部周目已导出');
      },
    ],
    [
      'import',
      async () => {
        deps.captureJournalDraft();
        deps.captureIntentDrafts();
        await deps.flushJournalDrafts();
        await deps.flushIntentDrafts();
        await Promise.all([...runtime.drafts.keys()].map(deps.saveNote));
        const r = await deps.call('importJournal');
        if (!r.cancelled) {
          runtime.state = r.state;
          deps.render();
          deps.toast(
            r.resetReferences
              ? `手札已导入，原记录副本已保留；${r.resetReferences} 个周目已改为跟随最新进度，可在设置中更改`
              : '手札已导入，原记录副本已保留',
          );
        }
      },
    ],
  ];
}
