import { intentTarget, readIntentValues } from '../intent-draft-views.js';
import { esc } from '../controllers/renderer-state.js';
import { itineraryPlaceLabel } from '../journey-views.js';

export function createJourneyActions(runtime, deps = {}) {
  const {
    doc,
    overlay,
    CSS,
    TextEncoder = globalThis.TextEncoder,
    crypto = globalThis.crypto,
    structuredClone = globalThis.structuredClone,
  } = deps;

  function toggleJourneyTrash({ action }) {
    runtime.journeyTrashView.open = action.endsWith('-open');
    runtime.journeyTrashView.page = 1;
    deps.closeOverlay();
    runtime.route = 'journey';
    deps.render();
  }

  function showJourneyTrashDetail({ action, id }) {
    const [profileId, trashId] = action.startsWith('historical-') ? id.split('|') : [deps.profile().id, id];
    const p = action.startsWith('historical-')
      ? runtime.protectionView.history?.journal.profiles.find((p) => p.id === profileId)
      : deps.profile();
    const row = p?.journeyTrash?.find((row) => row.id === trashId);
    if (!row) throw Error('这项已移除安排已变化，请重新核对');
    deps.modal(
      action.startsWith('historical-') ? '历史已移除安排 · 只读' : '已移除安排的完整内容',
      p.name,
      deps.journeyTrashViews.detail(row, deps.journalIndex()),
      '',
    );
  }

  function previewJourneyTrashAction({ action, id }) {
    const row = deps.profile().journeyTrash?.find((row) => row.id === id);
    if (!row) throw Error('这项已移除安排已变化，请重新核对');
    const purge = action === 'journey-trash-purge-preview';
    const copyGoal = action === 'journey-trash-copy-goal-preview';
    const itinerary = !purge && row.kind === 'itinerary';
    if (copyGoal && row.kind !== 'goal') throw Error('请选择要另存的已移除行囊目标');
    runtime.journeyTrashConfirmation = {
      profileId: deps.profile().id,
      row: structuredClone(row),
      type: purge ? 'journey-trash-purge' : copyGoal ? 'journey-trash-copy-goal' : 'journey-trash-restore',
      ...(itinerary ? { expectedItinerary: structuredClone(deps.profile().journey?.itinerary ?? null) } : {}),
    };
    deps.modal(
      purge
        ? '永久清除这项个人安排？'
        : copyGoal
          ? '按原文字另存为独立目标？'
          : itinerary
            ? '找回这一程？'
            : '找回这项个人安排？',
      purge
        ? '清除后无法从这里找回。已有导出副本仍保留；其他安排和后续内容保持。'
        : copyGoal
          ? '另存全文、原完成状态与置顶设置，作为新的手动目标；不再关联原资料或自动跟踪。原完整副本仍保留，当前其他目标保持。'
          : itinerary
            ? '确认后仅替换本次行程选择。当前行程先保留为可找回副本；个人已处理按当前状态保留，后来的独立安排与手记继续保留。'
            : '只找回原完整内容。当前库存用途会重新核对，后来的记录与游戏存档保留。',
      deps.journeyTrashViews.detail(row, deps.journalIndex()) +
        (itinerary
          ? deps.journeyTrashViews.itineraryDetail(
              runtime.journeyTrashConfirmation.expectedItinerary,
              deps.journalIndex(),
              {
                heading: '当前待替换行程 · 将先保留完整副本',
              },
            )
          : ''),
      deps.act(
        'journey-trash-confirm',
        purge
          ? '永久清除这项安排'
          : copyGoal
            ? '另存为独立目标并保留原副本'
            : itinerary
              ? '保留当前副本并找回这一程'
              : '找回这项安排',
        purge ? 'btn danger' : 'btn primary',
        id,
      ),
    );
  }

  async function addItineraryPlace({ action, id, target }) {
    deps.syncItineraryIntentEditors();
    const fieldId = 'itinerary-' + (action === 'journey-itinerary-add' ? 'add' : 'change') + '-' + id;
    let editor = runtime.itineraryIntentEditors.get(deps.intentEditorKey(fieldId));
    if (!editor) {
      const mode = action === 'journey-itinerary-add' ? 'add' : 'place';
      const scope = target.closest('[data-itinerary-choice]');
      editor = deps.intentEditor(
        'itinerary-choice',
        id,
        { mode, actionId: id, ...(mode === 'place' ? { ownerId: id } : {}) },
        null,
        scope,
      );
    }
    await deps.commitIntentEditor(editor);
    deps.clearItineraryDraft(
      'itinerary-' + (action === 'journey-itinerary-add' ? 'add' : 'change') + '-' + id,
    );
    await deps.refresh();
    deps.toast(action === 'journey-itinerary-add' ? '已加入本次行程' : '本次场景已保存');
  }

  function openJourneyTodo({ id }) {
    deps.journeyDialog('todo', id);
  }

  function openJourneyGift({ action, id }) {
    const completion = action === 'journey-gift-complete';
    deps.journeyDialog('gift', id);
    if (completion) {
      const done = overlay.querySelector('#journey-done');
      if (done) {
        done.closest('details').open = true;
        done.checked = true;
        done.focus();
        deps.captureIntentEditor(runtime.activeIntentEditor);
      }
    }
  }

  async function reviewCraft({ action }) {
    await runtime.mutationQueue;
    await deps.calculateMaterials();
    if (action === 'craft-review')
      doc.querySelector('.craft-result-card')?.scrollIntoView({ block: 'start' });
  }

  return [
    ['journey-trash-open', toggleJourneyTrash],
    ['journey-trash-close', toggleJourneyTrash],
    [
      'journey-trash-page',
      ({ id }) => {
        runtime.journeyTrashView.page = Math.max(1, Number(id) || 1);
        deps.render(true);
      },
    ],
    [
      'historical-journey-trash-page',
      ({ id }) => {
        const [profileId, page] = id.split('|'),
          view = runtime.historicalJourneyTrashViews.get(profileId) || {};
        runtime.historicalJourneyTrashViews.set(profileId, { ...view, page: Math.max(1, Number(page) || 1) });
        deps.render(true);
      },
    ],
    ['journey-trash-detail', showJourneyTrashDetail],
    ['historical-journey-trash-detail', showJourneyTrashDetail],
    ['journey-trash-restore-preview', previewJourneyTrashAction],
    ['journey-trash-copy-goal-preview', previewJourneyTrashAction],
    ['journey-trash-purge-preview', previewJourneyTrashAction],
    [
      'journey-trash-confirm',
      async ({ id }) => {
        const preview = runtime.journeyTrashConfirmation;
        if (
          !preview ||
          preview.profileId !== deps.profile().id ||
          !['journey-trash-restore', 'journey-trash-purge', 'journey-trash-copy-goal'].includes(
            preview.type,
          ) ||
          preview.row.id !== id
        )
          throw Error('安排或周目已变化，请重新核对');
        await deps.mutation({
          type: preview.type,
          profileId: preview.profileId,
          id,
          expectedTrash: preview.row,
          ...(preview.expectedItinerary !== undefined
            ? { expectedItinerary: preview.expectedItinerary }
            : {}),
        });
        runtime.journeyTrashConfirmation = null;
        deps.closeOverlay();
        await deps.refresh();
        deps.toast(
          preview.type === 'journey-trash-restore'
            ? preview.row.kind === 'itinerary'
              ? '这一程已找回，刚才的行程副本与后续内容保留；个人已处理沿用当前状态'
              : '所选安排已找回，后续内容保留；请核对当前物资用途'
            : preview.type === 'journey-trash-copy-goal'
              ? '已另存为独立目标，原完整副本与其他目标保留'
              : '所选安排已永久清除',
        );
      },
    ],
    [
      'intent-drafts',
      () => {
        deps.captureIntentDrafts();
        deps.modal(
          '继续未完成的安排',
          '这里的编辑还没有加入正式安排。',
          deps.intentDraftViews.panel(
            deps.availableIntentDrafts(),
            runtime.gameIndex,
            false,
            '',
            deps.profile(),
          ) || '<p>当前周目没有未完成安排。</p>',
          '',
        );
      },
    ],
    [
      'intent-draft-resume',
      async ({ id }) => {
        const row = deps.availableIntentDrafts().find((draft) => draft.id === id);
        if (!row) throw Error('草稿已变化，请重新核对');
        await deps.openIntentDraft(row);
      },
    ],
    [
      'historical-intent-draft-open',
      ({ id }) => {
        const [profileId, draftId] = id.split('|');
        const selected = runtime.protectionView.history?.journal.profiles.find((p) => p.id === profileId);
        const row = selected?.intentDrafts?.find((draft) => draft.id === draftId);
        if (!row) throw Error('历史草稿已变化，请重新打开档案');
        deps.modal(
          '历史未完成安排 · 只读',
          selected.name,
          deps.intentDraftViews.detail(
            row,
            runtime.gameIndex,
            intentTarget(selected, row.kind, row.targetId, row.context),
            '档案中的目标资料',
          ),
          '',
        );
      },
    ],
    [
      'intent-draft-copy',
      async ({ id }) => {
        const editor = runtime.activeIntentEditor;
        if (
          !editor ||
          editor.id !== id ||
          editor.profileId !== deps.profile().id ||
          !['goal', 'journey-todo', 'journey-gift', 'craft-plan'].includes(editor.kind)
        )
          throw Error('请打开能另存的个人草稿');
        deps.captureIntentEditor(editor, true);
        const pending = runtime.pendingIntentDrafts.get(id),
          values = readIntentValues(editor.kind, editor.scope),
          newId = crypto.randomUUID();
        const copiedTargetId =
          editor.kind === 'goal' &&
          (deps.itemGoal(editor.expectedTarget) || Object.hasOwn(values, 'quantity'))
            ? editor.targetId
            : '';
        const originalDraft = deps.profile().intentDrafts?.find((row) => row.id === id);
        if (copiedTargetId && !editor.expectedTarget)
          throw Error('原物品目标已变化或删除，请先恢复原目标；草稿仍保留');
        if (copiedTargetId && originalDraft) {
          // Reopening an old draft previews the current target. Preserve its original
          // Store fingerprint until the user explicitly rechecks that target.
          const ordered = (value) =>
            Array.isArray(value)
              ? value.map(ordered)
              : value && typeof value === 'object'
                ? Object.fromEntries(
                    Object.keys(value)
                      .sort()
                      .map((key) => [key, ordered(value[key])]),
                  )
                : value;
          const digest = await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(JSON.stringify(ordered(editor.expectedTarget))),
          );
          const fingerprint = [...new Uint8Array(digest)]
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join('');
          if (fingerprint !== originalDraft.targetFingerprint)
            throw Error('原物品目标已变化或删除，请先重新核对；草稿仍保留');
        }
        if (
          copiedTargetId &&
          JSON.stringify(intentTarget(deps.profile(), editor.kind, copiedTargetId, editor.context)) !==
            JSON.stringify(editor.expectedTarget)
        )
          throw Error('原物品目标已变化或删除，请先重新核对；草稿仍保留');
        runtime.pendingIntentDrafts.set(newId, {
          type: 'intent-draft-put',
          id: newId,
          kind: editor.kind,
          targetId: copiedTargetId,
          context: structuredClone(editor.context),
          values,
          expectedRevision: 0,
          expectedTarget: copiedTargetId ? structuredClone(editor.expectedTarget) : null,
          profileId: editor.profileId,
          signature: JSON.stringify(values),
          capturedAt: new Date().toISOString(),
        });
        await deps.flushIntentDrafts(newId);
        editor.committed = true;
        if (runtime.pendingIntentDrafts.get(id) === pending) runtime.pendingIntentDrafts.delete(id);
        const row = deps.profile().intentDrafts.find((draft) => draft.id === newId);
        await deps.openIntentDraft(row);
        deps.toast('这些编辑已另存为新草稿，原正式安排与磁盘草稿保留');
      },
    ],
    [
      'intent-draft-discard',
      async ({ id }) => {
        deps.captureIntentDrafts();
        await runtime.intentDraftQueue.catch(() => {});
        const pending = runtime.pendingIntentDrafts.get(id),
          stored = deps.profile().intentDrafts?.find((row) => row.id === id);
        if (!pending && !stored) {
          deps.closeOverlay();
          return;
        }
        const localOnly =
          !!pending && (!stored || stored.revision !== (runtime.intentDraftVersions.get(id) || 0));
        runtime.intentDraftConfirmation = {
          type: 'discard',
          id,
          profileId: deps.profile().id,
          pending,
          row: stored && structuredClone(stored),
          localOnly,
        };
        deps.modal(
          '放弃这份未完成编辑？',
          localOnly
            ? '仅放弃当前窗口未成功暂存的编辑，已有磁盘草稿与正式安排保留。'
            : '只移除这份草稿，原正式安排仍保留。',
          deps.intentDraftViews.detail(
            deps.availableIntentDrafts().find((row) => row.id === id),
            runtime.gameIndex,
          ),
          deps.act(
            'intent-draft-discard-confirm',
            localOnly ? '放弃本窗口编辑' : '放弃这份草稿',
            'btn danger',
            id,
          ),
        );
      },
    ],
    [
      'intent-draft-discard-confirm',
      async ({ id }) => {
        const preview = runtime.intentDraftConfirmation;
        if (
          !preview ||
          preview.type !== 'discard' ||
          preview.id !== id ||
          preview.profileId !== deps.profile().id
        )
          throw Error('草稿或周目已变化，请重新核对');
        await runtime.intentDraftQueue.catch(() => {});
        if (preview.row && !preview.localOnly)
          await deps.mutation({
            type: 'intent-draft-remove',
            id,
            expectedDraft: preview.row,
            profileId: preview.profileId,
          });
        if (runtime.pendingIntentDrafts.get(id) === preview.pending) runtime.pendingIntentDrafts.delete(id);
        for (const [key, editor] of runtime.itineraryIntentEditors)
          if (editor.id === id) {
            editor.committed = true;
            runtime.itineraryFormDrafts.delete(key);
            runtime.itineraryIntentEditors.delete(key);
          }
        runtime.intentDraftConfirmation = null;
        deps.closeOverlay();
        deps.render(true);
        deps.toast(preview.localOnly ? '本窗口编辑已放弃，磁盘草稿保留' : '所选草稿已放弃');
      },
    ],
    [
      'intent-draft-recheck',
      async ({ id }) => {
        deps.captureIntentDrafts();
        await deps.flushIntentDrafts(id);
        const row = deps.profile().intentDrafts?.find((draft) => draft.id === id);
        if (!row) throw Error('请先保留这份草稿');
        const current = structuredClone(intentTarget(deps.profile(), row.kind, row.targetId, row.context));
        runtime.intentDraftConfirmation = {
          type: 'rebase',
          id,
          profileId: deps.profile().id,
          row: structuredClone(row),
          current,
        };
        const currentName =
          current?.title ||
          current?.name ||
          current?.note ||
          current?.step?.title ||
          (current?.npcId ? '当前赠礼意图' : current ? '当前安排' : '原安排已不存在或尚未新建');
        deps.modal(
          '重新核对原安排',
          row.kind === 'goal' && Object.hasOwn(row.values, 'quantity')
            ? '确认后以现在的原物品目标为参照，保留数量与文字；仍需点击正式保存。原目标已移除时，请先从已移除的个人安排恢复原目标。'
            : '确认后以现在的原安排为参照，保留草稿文字；仍需点击正式保存。原安排已删除时，个人待办、赠礼、目标和制作计划可另存为新草稿。',
          `<h3>${esc(currentName)}</h3><p class="preserve-text">${esc(current?.detail || current?.note || '')}</p>${deps.intentDraftViews.detail(row, runtime.gameIndex, intentTarget(deps.profile(), row.kind, row.targetId, row.context))}`,
          deps.act('intent-draft-recheck-confirm', '以当前安排重新核对', 'btn primary', id),
        );
      },
    ],
    [
      'intent-draft-recheck-confirm',
      async ({ id }) => {
        const preview = runtime.intentDraftConfirmation;
        if (
          !preview ||
          preview.type !== 'rebase' ||
          preview.id !== id ||
          preview.profileId !== deps.profile().id
        )
          throw Error('核对内容已变化，请重新打开');
        await deps.mutation({
          type: 'intent-draft-rebase',
          id,
          expectedDraft: preview.row,
          expectedTarget: preview.current,
          profileId: preview.profileId,
        });
        runtime.intentDraftConfirmation = null;
        const row = deps.profile().intentDrafts.find((draft) => draft.id === id);
        if (deps.intentFieldId(row))
          runtime.itineraryIntentEditors.delete(deps.intentEditorKey(deps.intentFieldId(row)));
        await deps.openIntentDraft(row);
        deps.toast('已重新核对，草稿仍未正式提交');
      },
    ],
    [
      'journey-refresh',
      async () => {
        await deps.refresh();
      },
    ],
    [
      'recipe-discovery-open',
      async () => {
        deps.closeOverlay();
        runtime.route = 'recipe-discovery';
        deps.render();
        await deps.refreshRecipeDiscovery();
      },
    ],
    [
      'recipe-discovery-refresh',
      async () => {
        await deps.refreshRecipeDiscovery();
      },
    ],
    [
      'recipe-discovery-view',
      async ({ id }) => {
        await deps.refreshRecipeDiscovery({ view: id, page: 1 });
      },
    ],
    [
      'recipe-discovery-page',
      async ({ id }) => {
        await deps.refreshRecipeDiscovery({ page: Number(id) });
      },
    ],
    [
      'recipe-discovery-add',
      async ({ id, target }) => {
        const view = runtime.recipeDiscoveryView;
        if (view.busy) return;
        const input = target
          .closest('[data-recipe-discovery-id]')
          ?.querySelector('[data-recipe-discovery-quantity]');
        if (!input?.checkValidity()) {
          input?.reportValidity();
          throw Error('加入次数须为 1 至 999 的整数');
        }
        const quantity = Number(input.value);
        const discovery = { scopeToken: target.dataset.discoveryScope, recipeId: id, quantity };
        view.adding = true;
        view.busy = true;
        deps.render(true);
        try {
          if (view.targetPlanId) {
            const plan = deps.profile().craftPlans?.find((p) => p.id === view.targetPlanId);
            if (!plan) throw Error('所选制作计划已不存在，请重新选择');
            const editing = plan.id === deps.profile().activeCraftPlanId;
            const list = structuredClone(editing ? deps.profile().craftList || [] : plan.list);
            const old = list.find((line) => line.id === id);
            if (old) old.quantity += quantity;
            else list.push({ id, quantity });
            await deps.mutation({
              type: 'craft-plan-save',
              id: plan.id,
              name: plan.name,
              list,
              choices: editing ? deps.profile().craftChoices || {} : plan.choices || {},
              reserved: plan.reserved !== false,
              discovery,
            });
          } else {
            const old = deps.profile().craftList?.find((line) => line.id === id)?.quantity || 0;
            await deps.mutation({ type: 'craft-set', id, quantity: old + quantity, discovery });
          }
          await deps.refresh();
          await deps.refreshRecipeDiscovery();
          deps.toast('配方已加入计划，余料与全部用途已重新核对');
        } catch (e) {
          view.error = e.message;
          view.busy = false;
          // The old source remains labelled for inspection; a new successful
          // query is required before another addition can use its scope.
          if (view.result) view.result = { ...view.result, scopeToken: null };
          deps.render(true);
        } finally {
          view.adding = false;
          view.busy = !!view.reading;
          if (view === runtime.recipeDiscoveryView) deps.render(true);
        }
      },
    ],
    [
      'journey-place-filter',
      ({ id }) => {
        runtime.journeyView.place = id || '';
        deps.render();
      },
    ],
    [
      'journey-show-completed',
      () => {
        runtime.journeyView.completed = !runtime.journeyView.completed;
        deps.render(true);
      },
    ],
    [
      'journey-handle',
      async ({ id }) => {
        const action = runtime.environment.journey?.actions.find((a) => a.id === id);
        if (!action || runtime.environment.journey.profileId !== deps.profile().id)
          throw Error('行动已变化，请重新核对');
        await deps.mutation({ type: 'journey-action-handle', id, handled: !action.handled });
        await deps.refresh();
      },
    ],
    ['journey-itinerary-add', addItineraryPlace],
    ['journey-itinerary-place', addItineraryPlace],
    [
      'journey-itinerary-remove',
      async ({ action, id }) => {
        await deps.mutation({
          type: action,
          id,
          profileId: deps.profile().id,
          expectedItinerary: structuredClone(deps.profile().journey?.itinerary ?? null),
        });
        await deps.refresh();
        deps.toast(
          '已移出本次选择，原完整行程已保留',
          false,
          deps.act('journey-trash-open', '找回这一程…', 'btn soft'),
        );
      },
    ],
    [
      'journey-itinerary-move',
      async ({ action, id, target }) => {
        await deps.mutation({ type: action, id, direction: target.dataset.direction });
        await deps.refresh();
      },
    ],
    [
      'journey-itinerary-name',
      async () => {
        deps.syncItineraryIntentEditors();
        await deps.commitIntentEditor(
          runtime.itineraryIntentEditors.get(deps.intentEditorKey('journey-itinerary-name')),
        );
        deps.clearItineraryDraft('journey-itinerary-name');
        await deps.refresh();
      },
    ],
    [
      'journey-itinerary-status',
      async ({ action, id }) => {
        await deps.mutation({ type: action, status: id });
        await deps.refresh();
      },
    ],
    [
      'journey-itinerary-skip',
      async ({ action, id }) => {
        const trip = runtime.compact
          ? runtime.companionData?.itinerary
          : runtime.environment.journey?.itinerary;
        const step = trip?.steps.find((s) => s.actionId === id);
        if (!step) throw Error('本次选择已变化，请重新核对');
        await deps.mutation({ type: action, id, skipped: !step.skipped });
        await deps.refresh();
      },
    ],
    [
      'journey-itinerary-handle',
      async ({ id }) => {
        const trip = runtime.compact
          ? runtime.companionData?.itinerary
          : runtime.environment.journey?.itinerary;
        const step = trip?.steps.find((s) => s.actionId === id);
        if (!step) throw Error('本次选择已变化，请重新核对');
        const currentId = step.handledActionId || step.action?.id || id;
        await deps.mutation({ type: 'journey-action-handle', id: currentId, handled: !step.handled });
        await deps.refresh();
      },
    ],
    [
      'journey-itinerary-continue',
      async ({ id, target }) => {
        deps.syncItineraryIntentEditors();
        const fieldId = 'itinerary-continue-' + id + '-' + target.dataset.targetId;
        const editor =
          runtime.itineraryIntentEditors.get(deps.intentEditorKey(fieldId)) ||
          deps.intentEditor(
            'itinerary-choice',
            id,
            { mode: 'continue', actionId: target.dataset.targetId, ownerId: id },
            null,
            target.closest('[data-itinerary-continuation]'),
          );
        await deps.commitIntentEditor(editor);
        deps.clearItineraryDraft('itinerary-continue-' + id + '-' + target.dataset.targetId);
        await deps.refresh();
        deps.toast('已接续当前任务步骤，原行程顺序与事项仍保留');
      },
    ],
    [
      'journey-itinerary-clear',
      () => {
        runtime.itineraryClearConfirmation = {
          profileId: deps.profile().id,
          expectedItinerary: structuredClone(deps.profile().journey?.itinerary ?? null),
        };
        deps.modal(
          '清空本次行程选择？',
          '先保留下面这份完整行程，再清空本次选择。个人待办、目标和已处理记录会继续保留，之后可单独找回这一程。',
          deps.journeyTrashViews.itineraryDetail(
            runtime.itineraryClearConfirmation.expectedItinerary,
            deps.journalIndex(),
            {
              heading: '清空前的完整行程 · 将保留副本',
            },
          ),
          deps.act('journey-itinerary-clear-confirm', '保留副本并清空本次选择', 'btn danger'),
        );
      },
    ],
    [
      'journey-itinerary-clear-confirm',
      async () => {
        const preview = runtime.itineraryClearConfirmation;
        if (!preview || preview.profileId !== deps.profile().id) throw Error('行程或周目已变化，请重新核对');
        await deps.mutation({
          type: 'journey-itinerary-clear',
          profileId: preview.profileId,
          expectedItinerary: preview.expectedItinerary,
        });
        for (const key of runtime.itineraryFormDrafts.keys())
          if (key.startsWith(deps.profile().id + '\u0000')) runtime.itineraryFormDrafts.delete(key);
        deps.closeOverlay();
        await deps.refresh();
        deps.toast(
          '本次选择已清空，原完整行程已保留',
          false,
          deps.act('journey-trash-open', '找回这一程…', 'btn soft'),
        );
      },
    ],
    [
      'journey-itinerary-journal',
      () => {
        const trip = runtime.compact
          ? runtime.companionData?.itinerary
          : runtime.environment.journey?.itinerary;
        if (!trip?.steps.length) throw Error('本次行程尚无选择');
        const labels = {
          pending: '待处理',
          unavailable: '需要核对',
          skipped: '仅本次跳过',
          'game-complete': '游戏已完成',
          'user-done': '个人已完成',
          handled: '个人已处理',
          prepared: '材料已齐',
        };
        const body =
          `本次选择 ${trip.summary.total} 项，个人已处理 ${trip.summary.handled} 项，个人已完成 ${trip.summary['user-done']} 项，本次跳过 ${trip.summary.skipped} 项，仍待处理或核对 ${trip.summary.remaining} 项。\n\n` +
          trip.steps
            .slice(0, 20)
            .map(
              (step, i) =>
                `${i + 1}. ${step.title.slice(0, 100)} · ${itineraryPlaceLabel(step).slice(0, 120)} · ${labels[step.status]}`,
            )
            .join('\n') +
          (trip.steps.length > 20
            ? '\n另有 ' + (trip.steps.length - 20) + ' 项；完整选择仍在「这一程做什么」中保留。'
            : '');
        deps.openJournalEditor();
        doc.querySelector('#journal-title').value = (trip.name + ' · 行程回顾').slice(0, 160);
        doc.querySelector('#journal-body').value = body;
        deps.captureJournalDraft();
      },
    ],
    [
      'journey-place-dialog',
      ({ id }) => {
        deps.journeyDialog('place', id);
      },
    ],
    [
      'journey-open',
      ({ id }) => {
        if (!/^journey:[a-z-]+:[a-f0-9]{32}$/.test(id)) throw Error('行动编号无效');
        runtime.journeyView = { query: '', place: '', completed: false };
        runtime.route = 'journey';
        deps.closeOverlay();
        const resolvedId =
          (runtime.compact
            ? runtime.companionData?.itinerary
            : runtime.environment.journey?.itinerary
          )?.steps.find((s) => s.actionId === id)?.action?.id || id;
        deps.render();
        const entry =
          doc.querySelector(`[data-journey-id="${CSS.escape(resolvedId)}"]`) ||
          doc.querySelector(`[data-itinerary-step="${CSS.escape(id)}"]`);
        deps.revealJourneyEntry(entry);
      },
    ],
    ['journey-todo-dialog', openJourneyTodo],
    ['journey-todo', openJourneyTodo],
    ['journey-gift-dialog', openJourneyGift],
    ['journey-gift-complete', openJourneyGift],
    ['journey-gift-edit', openJourneyGift],
    [
      'journey-place-page',
      ({ id }) => {
        if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) throw Error('请选择有效的地点查询页');
        deps.refreshPlacePicker(Number(id));
      },
    ],
    [
      'journey-gift-select',
      ({ id }) => {
        const [kind, selectedId] = id.split(':');
        const selected = runtime.gameIndex.entries.find((row) => row.id === selectedId);
        if (
          !runtime.journeyDraft?.giftPicker?.[kind] ||
          !selected ||
          (kind === 'person'
            ? selected.kind !== '人物'
            : kind !== 'item' || selected.kind !== '物品' || !selected.giftable)
        )
          throw Error('请重新选择有效的赠礼人物或物品');
        const control = doc.querySelector(kind === 'person' ? '#journey-person' : '#journey-item');
        if (
          !control ||
          ![...control.options].some((option) => option.value === selectedId && !option.disabled)
        )
          throw Error('候选已变化，请重新查询');
        control.value = selectedId;
        runtime.journeyDraft.giftPicker[kind].selectedId = selectedId;
        deps.refreshGiftPicker(kind, runtime.journeyDraft.giftPicker[kind].page);
        if (kind === 'person') deps.refreshGiftPicker('item');
        doc.querySelector((kind === 'person' ? '#journey-person' : '#journey-item') + '-picker').open = false;
        deps.captureIntentEditor(runtime.activeIntentEditor);
        const missingKind = ['person', 'item'].find(
          (value) => !runtime.journeyDraft.giftPicker[value].selectedId,
        );
        if (missingKind) {
          const next = doc.querySelector(
            (missingKind === 'person' ? '#journey-person' : '#journey-item') + '-picker',
          );
          next.open = true;
          next.querySelector('input[type="search"]').focus();
        } else doc.querySelector('#journey-quantity').focus();
      },
    ],
    [
      'journey-gift-filter-clear',
      () => {
        if (!runtime.journeyDraft?.giftPicker?.item) throw Error('请先打开赠礼安排');
        doc.querySelector('#journey-item-quality').value = 'all';
        doc.querySelector('#journey-item-preferred').checked = false;
        doc.querySelector('#journey-item-stock').checked = false;
        deps.refreshGiftPicker('item');
        deps.captureIntentEditor(runtime.activeIntentEditor);
      },
    ],
    [
      'journey-gift-page',
      ({ id }) => {
        const [kind, page] = id.split(':');
        if (!['person', 'item'].includes(kind) || !Number.isSafeInteger(Number(page)) || Number(page) < 1)
          throw Error('请选择有效的赠礼查询页');
        deps.refreshGiftPicker(kind, Number(page));
      },
    ],
    [
      'journey-goal',
      ({ id }) => {
        deps.closeOverlay();
        runtime.route = 'goals';
        deps.render();
        doc
          .querySelector(`[data-action="goal-toggle"][data-id="${CSS.escape(id)}"]`)
          ?.scrollIntoView({ block: 'center' });
      },
    ],
    [
      'journey-focus',
      ({ id }) => {
        deps.closeOverlay();
        runtime.route = 'journey';
        runtime.journeyView = { query: '', place: '', completed: true };
        const resolvedId =
          (runtime.compact
            ? runtime.companionData?.itinerary
            : runtime.environment.journey?.itinerary
          )?.steps.find((s) => s.actionId === id)?.action?.id || id;
        deps.render();
        const entry =
          doc.querySelector(`[data-journey-id="${CSS.escape(resolvedId)}"]`) ||
          doc.querySelector(`[data-itinerary-step="${CSS.escape(id)}"]`);
        deps.revealJourneyEntry(entry);
      },
    ],
    [
      'journey-intent-save',
      async () => {
        const draft = runtime.journeyDraft;
        if (!draft || draft.profileId !== deps.profile().id) throw Error('周目已变化，请重新打开个人记录');
        if ([...overlay.querySelectorAll('input,select,textarea')].some((n) => !n.checkValidity()))
          throw Error('请填写完整名称、人物、物品与有效数量');
        const savedGiftId =
          draft.kind === 'gift'
            ? runtime.activeIntentEditor.targetId || 'draft-' + runtime.activeIntentEditor.id
            : '';
        await deps.commitIntentEditor(runtime.activeIntentEditor);
        runtime.journeyDraft = null;
        deps.closeOverlay();
        runtime.route = 'journey';
        if (savedGiftId) runtime.journeyView = { query: '', place: '', completed: true };
        await deps.refresh();
        if (savedGiftId && deps.profile().id === draft.profileId) {
          const action = runtime.environment.journey?.actions.find(
            (row) =>
              row.kind === 'gift' &&
              row.sources.some((source) => source.type === 'user' && source.id === savedGiftId),
          );
          if (action)
            deps.revealJourneyEntry(doc.querySelector('[data-journey-id="' + CSS.escape(action.id) + '"]'));
        }
        deps.toast(draft.kind === 'gift' ? '赠礼安排已保存' : '个人打算已加入当前周目的行程');
      },
    ],
    [
      'journey-intent-remove',
      () => {
        const draft = runtime.journeyDraft;
        if (!draft || !draft.record || draft.profileId !== deps.profile().id)
          throw Error('请重新打开要移除的个人记录');
        runtime.journeyTrashConfirmation = {
          type: 'remove',
          kind: draft.kind,
          profileId: draft.profileId,
          record: structuredClone(draft.record),
          returnContext: {
            content: overlay.firstChild,
            editor: runtime.activeIntentEditor,
            draft,
            scroll: overlay.querySelector('.journey-intent-body').scrollTop,
          },
        };
        deps.modal(
          '移除这项个人安排？',
          '完整内容会保留在「已移除的个人安排」，以后可单条找回。当前未提交的编辑仍保留为草稿。',
          deps.journeyTrashViews.detail({ kind: draft.kind, record: draft.record }, deps.journalIndex(), {
            preview: true,
          }),
          deps.act('journey-intent-remove-confirm', '移除并保留可找回内容', 'btn danger'),
        );
      },
    ],
    [
      'journey-intent-remove-confirm',
      async () => {
        const preview = runtime.journeyTrashConfirmation;
        if (!preview || preview.type !== 'remove' || preview.profileId !== deps.profile().id)
          throw Error('安排或周目已变化，请重新核对');
        await deps.mutation({
          type: 'journey-' + preview.kind + '-remove',
          profileId: preview.profileId,
          ...(preview.kind === 'place' ? { placeId: preview.record.placeId } : { id: preview.record.id }),
          expectedRecord: preview.record,
        });
        runtime.journeyTrashConfirmation = null;
        deps.closeOverlay();
        runtime.journeyDraft = null;
        await deps.refresh();
        deps.toast('所选安排已移除，可从行程中的已移除安排找回');
      },
    ],
    [
      'world-reserve-material',
      async ({ id }) => {
        const [questId, itemId] = id.split(':');
        const q = runtime.gameIndex.world.quests.find((q) => q.id === questId);
        const material = q?.materials?.find((m) => String(m.id) === itemId);
        if (!material) throw Error('任务用料资料不存在');
        await deps.mutation({
          type: 'task-reserve',
          questId,
          itemId,
        });
        await deps.showWorldDetail(questId, 'quest', true);
        deps.toast('已按任务分别预留；可在备料清单查看用途和调整数量');
      },
    ],
    [
      'craft-search-page',
      ({ id }) => {
        runtime.materialView.searchPage = Math.max(0, Number(id) || 0);
        deps.render(true);
      },
    ],
    [
      'resource-priority-open',
      async () => {
        await deps.refresh();
        if (!deps.materialBudgetContext().summary && (deps.profile().craftList || []).length)
          await deps.calculateMaterials();
        const context = deps.materialBudgetContext();
        const summary = context.summary;
        if (!summary?.priorityOwners?.length) throw Error('物资用途正在变化，请重新核对');
        const ids = summary.priorityOwners.map((row) => row.id);
        await deps.previewResourcePriority(ids, true, context);
      },
    ],
    [
      'resource-priority-move',
      async ({ id, target }) => {
        const draft = runtime.resourcePriorityDraft;
        if (!draft?.preview || draft.loading) return;
        const order = [...draft.preview.afterOrder],
          from = order.indexOf(id);
        const to = from + (target.dataset.direction === 'up' ? -1 : 1);
        if (from < 0 || to < 0 || to >= order.length) return;
        [order[from], order[to]] = [order[to], order[from]];
        await deps.previewResourcePriority(order);
      },
    ],
    [
      'resource-priority-reset',
      async () => {
        await deps.previewResourcePriority([]);
      },
    ],
    [
      'resource-priority-refresh',
      async () => {
        if (runtime.resourcePriorityDraft)
          await deps.previewResourcePriority(runtime.resourcePriorityDraft.order);
      },
    ],
    [
      'resource-priority-save',
      async () => {
        const draft = runtime.resourcePriorityDraft;
        if (!draft?.preview || draft.loading || draft.profileId !== deps.profile().id)
          throw Error('请重新核对物资顺序');
        draft.loading = true;
        deps.renderResourcePriorityDialog();
        try {
          await deps.mutation({
            type: 'resource-priority-set',
            profileId: draft.profileId,
            order: draft.preview.order,
            fingerprint: draft.preview.fingerprint,
            referenceName: draft.referenceName,
          });
          deps.closeOverlay();
          await deps.refresh();
          if (runtime.route === 'materials' && (deps.profile().craftList || []).length)
            await deps.calculateMaterials();
          deps.toast('物资用途顺序已保存');
        } catch (e) {
          draft.loading = false;
          draft.preview = null;
          draft.error = e.message;
          deps.renderResourcePriorityDialog();
        }
      },
    ],
    [
      'craft-add',
      async ({ id }) => {
        const recipe = deps.gameViews.byId(runtime.gameIndex, id);
        if (recipe?.kind !== '配方') throw Error('请选择一份配方');
        const amount =
          doc.querySelector('#recipe-quantity') && runtime.databaseId === id ? deps.recipeQuantity() : 1;
        const old = deps.profile().craftList?.find((line) => line.id === id)?.quantity || 0;
        await deps.mutation({ type: 'craft-set', id, quantity: old + amount });
        deps.invalidateMaterials();
        deps.toast(`已加入备料清单 · ${recipe.name} ${old + amount} 次`);
      },
    ],
    [
      'craft-open',
      async () => {
        deps.closeOverlay();
        runtime.route = 'materials';
        runtime.materialView.referenceName = deps.defaultReference();
        runtime.materialView.follow = deps.defaultFollow();
        deps.render();
        if ((deps.profile().craftList || []).length) await deps.calculateMaterials();
      },
    ],
    [
      'craft-remove',
      async ({ id }) => {
        await deps.mutation({ type: 'craft-remove', id });
        deps.invalidateMaterials();
        deps.render(true);
        deps.toast('已移出配方，原次数和清单已保留，可找回上一次编辑清单');
      },
    ],
    ['craft-review', reviewCraft],
    ['craft-calculate', reviewCraft],
    [
      'craft-missing',
      () => {
        runtime.materialView.onlyMissing = !runtime.materialView.onlyMissing;
        deps.render(true);
      },
    ],
    [
      'craft-goal',
      () => {
        if (
          !runtime.materialView.result ||
          JSON.stringify(runtime.materialView.resultList) !== JSON.stringify(deps.profile().craftList || [])
        )
          throw Error('请先重新核对备料清单');
        deps.craftPlanModal('', deps.profile().craftList, true);
      },
    ],
    [
      'craft-plan-dialog',
      ({ id }) => {
        deps.craftPlanModal(id);
      },
    ],
    [
      'craft-plan-complete',
      async ({ id }) => {
        const plan = deps.profile().craftPlans?.find((entry) => entry.id === id);
        if (!plan) throw Error('这份制作计划已不存在，请重新核对');
        if (plan.done) {
          await deps.mutation({
            type: 'craft-plan-complete',
            id,
            value: false,
            profileId: deps.profile().id,
            expectedPlan: plan,
          });
          await deps.refresh();
          deps.toast('计划已重新打开，按原先的预留与目标状态重新核对用料');
          return;
        }
        const list = plan.list
          .map((line) => {
            const recipe = runtime.gameIndex.entries.find((entry) => entry.id === line.id);
            return `<p>${esc(recipe?.name || '原配方（资料已变更）')} × ${line.quantity} 次</p>`;
          })
          .join('');
        deps.modal(
          '整份计划都已制作完成？',
          `将「${plan.name}」记为个人制作完成`,
          `<div class="journey-intent-body"><p class="save-note">确认后释放这整份计划的用料，关联行程会推进。配方、原预留偏好及独立勾选的目标会保留，可以重新打开。不会修改游戏库存，也不会把预计产物算成持有量。</p>${list}</div>`,
          deps.act('craft-plan-complete-confirm', '整份已制作，释放用料', 'btn primary', plan.id, 'check'),
        );
        overlay.querySelector('.modal')?.classList.add('journey-intent-modal');
        runtime.craftCompletionDraft = { profileId: deps.profile().id, plan: structuredClone(plan) };
      },
    ],
    [
      'craft-plan-complete-confirm',
      async ({ id }) => {
        const draft = runtime.craftCompletionDraft;
        if (!draft || draft.profileId !== deps.profile().id || draft.plan.id !== id)
          throw Error('计划预览或周目已变化，请重新查看后确认');
        await deps.mutation({
          type: 'craft-plan-complete',
          id,
          value: true,
          profileId: draft.profileId,
          expectedPlan: draft.plan,
        });
        deps.closeOverlay();
        await deps.refresh();
        deps.toast('计划已记为制作完成，用料已释放；可在备料页重新打开');
      },
    ],
    [
      'craft-plan-reserve',
      async ({ id }) => {
        const plan = deps.profile().craftPlans?.find((x) => x.id === id);
        if (plan) await deps.mutation({ type: 'craft-plan-reserve', id, value: plan.reserved === false });
      },
    ],
    [
      'craft-draft-reserve',
      async () => {
        await deps.mutation({
          type: 'craft-draft-reserve',
          value: deps.profile().reserveCraftDraft === false,
        });
      },
    ],
    [
      'allocation-edit',
      async ({ id }) => {
        const [questId, itemId] = id.split(':');
        const input = doc.getElementById('allocation-' + questId + '-' + itemId);
        if (!input?.checkValidity()) throw Error('请填写 0 至 999999 的整数');
        await deps.mutation({ type: 'task-reserve-edit', questId, itemId, count: Number(input.value) });
      },
    ],
    [
      'allocation-remove',
      async ({ id }) => {
        await deps.mutation({ type: 'task-reserve-remove', questId: id });
      },
    ],
    [
      'craft-plan-copy',
      ({ id }) => {
        const plan = deps.profile().craftPlans?.find((x) => x.id === id);
        if (plan) deps.craftPlanModal('', plan.list, false, plan.name + ' · 副本', plan.choices || {});
      },
    ],
    [
      'craft-plan-save',
      async () => {
        const draft = runtime.craftPlanDraft;
        if (!draft || draft.profileId !== deps.profile().id) throw Error('周目已变化，请重新打开计划');
        await deps.commitIntentEditor(runtime.activeIntentEditor);
        runtime.craftPlanDraft = null;
        deps.closeOverlay();
        deps.toast('制作计划已独立保存');
      },
    ],
    [
      'craft-plan-open',
      async ({ id }) => {
        await deps.mutation({ type: 'craft-plan-open', id });
        runtime.materialView.planId = id;
        runtime.route = 'materials';
        deps.closeOverlay();
        await deps.calculateMaterials();
      },
    ],
    [
      'craft-goals-merge',
      async () => {
        await deps.mutation({ type: 'craft-goals-merge' });
        await deps.calculateMaterials();
        deps.toast('已合并未完成的制作目标；相同配方不会与编辑清单重复累加');
      },
    ],
    [
      'craft-choice',
      async ({ id }) => {
        const [itemId, recipeId = ''] = id.split(':');
        await deps.mutation({ type: 'craft-choice', itemId, recipeId });
        await deps.calculateMaterials();
      },
    ],
    [
      'craft-draft-restore',
      async () => {
        await deps.mutation({ type: 'craft-draft-restore' });
        runtime.materialView.planId = null;
        await deps.calculateMaterials();
      },
    ],
    [
      'craft-plan-remove',
      ({ id }) => {
        const record = deps.profile().craftPlans?.find((plan) => plan.id === id);
        if (!record) throw Error('制作计划已变化，请重新核对');
        runtime.journeyTrashConfirmation = {
          type: 'remove-craft-plan',
          profileId: deps.profile().id,
          record: structuredClone(record),
        };
        deps.modal(
          '移除这份制作计划？',
          '完整计划会保留在「已移除的个人安排」，可单条找回；当前编辑清单保持。仍被行囊目标引用时会先阻止移除，请先处理对应目标。',
          deps.journeyTrashViews.detail({ kind: 'craft-plan', record }, deps.journalIndex(), {
            preview: true,
          }),
          deps.act('craft-plan-remove-confirm', '移除并保留可找回内容', 'btn danger', id),
        );
      },
    ],
    [
      'craft-plan-remove-confirm',
      async ({ id }) => {
        const preview = runtime.journeyTrashConfirmation;
        if (
          !preview ||
          preview.type !== 'remove-craft-plan' ||
          preview.profileId !== deps.profile().id ||
          preview.record.id !== id
        )
          throw Error('制作计划或周目已变化，请重新核对');
        await deps.mutation({
          type: 'craft-plan-remove',
          profileId: preview.profileId,
          id,
          expectedRecord: preview.record,
        });
        if (runtime.materialView.planId === id) runtime.materialView.planId = null;
        deps.closeOverlay();
        deps.toast('制作计划已移除，可单条找回；当前编辑清单保留');
      },
    ],
    [
      'recipe-goal',
      async ({ id }) => {
        const plan = await deps.call(
          'recipePlan',
          id,
          deps.recipeQuantity(),
          runtime.referenceSaveName || undefined,
        );
        await deps.mutation({
          type: 'goal-add',
          title: `制作${plan.targetName} ×${plan.quantity}`,
          source: { type: 'database', id, quantity: plan.quantity },
          detail: `材料：\n${plan.materials.map((m) => `${m.name} ×${m.count}${m.owned !== undefined ? `（已有 ${m.owned}，缺 ${m.missing}）` : ''}`).join('\n')}\n铜钱：${plan.money.toLocaleString()} 文`,
        });
        deps.toast('备料单已加入我的待办');
      },
    ],
    [
      'reserve-save',
      async () => {
        const input = doc.querySelector('#reserve-count');
        if (!input?.checkValidity()) throw Error('请填写 0 至 999999 的整数');
        await deps.mutation({
          type: 'reserve-set',
          id: String(deps.gameViews.byId(runtime.gameIndex, runtime.databaseId).gameId),
          count: Number(input.value),
        });
        await deps.showDatabaseDetail(runtime.databaseId);
        deps.toast('预留数量已保存，赠礼与备料会一起扣除');
      },
    ],
    [
      'gift-page',
      async ({ id }) => {
        await deps.showDatabaseDetail(runtime.databaseId, 1, Math.max(0, Number(id) || 0));
      },
    ],
  ];
}
