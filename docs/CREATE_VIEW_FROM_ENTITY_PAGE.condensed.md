# Create a view from an entity's page — Condensed design (#1368)

**Issue:** [EnterpriseBT/portal-ai#1368](https://github.com/EnterpriseBT/portal-ai/issues/1368) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Making a view means leaving the entity, opening Views, choosing Create and picking the entity again. Every metric in the modeling roadmap runs over a view, so a view of the entity you're looking at should be one click away. The create dialog already takes a preset entity and hides its picker; no entity page uses it. The work is web-only (`apps/web`), plus the help copy in `packages/core/src/content` and a release note.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Create dialog, preset entity | `components/CuratedViewEditorDialog.component.tsx:295–361` | `connectorEntityId` prop; `showEntitySelect = mode === "create" && !connectorEntityId` |
| Dialog's save callback | `CuratedViewEditorDialog.component.tsx:303, 494–497` | `onSaved: () => void`; create runs `createMut.mutate(body, { invalidate: [curatedViews.root], onSuccess: () => onSaved() })`, so the new view's id is dropped |
| Create response | `packages/core/src/contracts/curated-view.contract.ts:190` | `{ curatedView }` |
| Views page Create | `views/CuratedViews.view.tsx:208–211, 288–294` | `useCreateGate("curated_view", "Ask for access to create views")`; the dialog's `onSaved` only closes, and the user stays on the list |
| Create gate | `utils/use-create-gate.util.ts` | `canOnResource(type, "create")`; `disable` with the hint when the caller can read views, otherwise `hide` |
| Entity page header | `views/EntityDetail.view.tsx:344–372` | `PageHeader`: primary Edit (`gates.edit`), `secondaryActions: [Delete]` |
| Entity page container | `views/EntityDetail.view.tsx:718+, 960+` | owns the dialog state and mutations, and renders `EntityDetailViewUI` |
| Entity gates | `utils/entity-actions.util.ts` | per-object gates from `entity.capabilities` |
| View page route | `routes/views.$viewId.tsx` | `/views/$viewId` → `CuratedViewDetail` |
| Help copy | `packages/core/src/content/faq.util.ts:219`, `glossary.util.ts:259–262` | FAQ says "Views are created on the Views page"; the glossary's Curated View entry doesn't say where views are made |
| Tests | `__tests__/EntityDetailView.test.tsx`, `__tests__/CuratedViewEditorDialog.test.tsx` | UI-level; no entity-page story exists yet |

## Decision 1: where the action sits and how it's gated

Edit stays the page's primary action. **Create view** is a `secondaryActions` item before Delete, with `gate = useCreateGate("curated_view", "Ask for access to create views")`, the same gate the Views page uses. A caller who can read views but not create them sees it disabled with that hint (it names the access, never a role); a caller who can't read views doesn't see it. The read on the entity that the ticket asks for already holds: the page renders only for a reader, since an unreadable entity is a 404. So no extra term is needed, and the doc says so rather than adding a dead check. The gate isn't an entity-object gate (creating a view writes nothing to the entity, and job locks don't apply), so it stays out of `entityDetailActionGates`. The container computes it and passes `createViewGate` + `onOpenCreateView` to `EntityDetailViewUI`.

## Decision 2: landing on the new view

The dialog's `onSaved` throws away the response, so the page can't navigate to the new view. We considered two fixes:
- **A.** Widen the callback to `onSaved: (view?: CuratedView) => void`; create passes `data.curatedView`. Existing callers ignore the argument, and the dialog's behaviour doesn't change.
- **B.** Give the entity page its own create mutation. This duplicates the dialog's save path and its `invalidate`.

**Chosen: A.** The ticket's "no change to the dialog" is about what the dialog does, and its form, validation, modes and upsell all stay the same. The entity page's `onSaved` closes the dialog and calls `navigate({ to: "/views/$viewId", params: { viewId } })`. That's page-local work, so per-call `onSaved` is the right place for it (#970: the toast and invalidate stay on the call). The Views page's behaviour (close and stay) doesn't change.

The dialog is rendered by the **container** (it fetches entities and fields itself), with `connectorEntityId={entity.id}`, `mode="create"`, and `open` from container state. `EntityDetailViewUI` stays pure.

## Plan: 1 slice

**Files**
- Edit `apps/web/src/components/CuratedViewEditorDialog.component.tsx`: `onSaved: (view?: CuratedView) => void`; create's `onSuccess: (data) => onSaved(data.curatedView)`.
- Edit `apps/web/src/views/EntityDetail.view.tsx`: UI props `createViewGate?: ActionGate`, `onOpenCreateView?: () => void`; a `Create view` secondary action (view icon) shown when the prop is given and the gate isn't `hide`. Container: `useCreateGate`, `createViewOpen` state, `<CuratedViewEditorDialog … connectorEntityId={entity.id} onSaved={(v) => { close; if (v) navigate(...) }} />`.
- New `apps/web/src/components/EntityDetailHeader.component.tsx` (`EntityDetailHeaderUI`): the page's `PageHeader` (breadcrumbs, Edit, actions menu, metadata) moved out of `EntityDetailViewUI`. That view renders SDK-backed record tables, so a story of the whole view would need the API; the header alone is pure.
- New `apps/web/src/stories/EntityDetailHeader.component.stories.tsx`: Create view shown, disabled with its reason, hidden, and on a read-only entity.
- Edit `packages/core/src/content/faq.util.ts:219` ("…created on the Views page, or from an entity's page with Create view…") and the glossary's Curated View entry (one sentence).
- New `release-notes/unreleased/1368-create-view-from-entity-page.md`: `kind: feature`.

**Tests** (test first)
- `__tests__/EntityDetailView.test.tsx`: the page passes Create view through to its menu and opens it.
- New `__tests__/EntityDetailHeader.test.tsx`: header render + axe, Edit/Delete, and Create view: shown and calls `onOpenCreateView` when allowed; `aria-disabled` with "Ask for access to create views" as its description when disabled; absent when hidden or when the prop is omitted; axe on the header with the action shown.
- `__tests__/CuratedViewEditorDialog.test.tsx`: create success calls `onSaved` with the created view (SDK mock resolves `{ curatedView }`).
- Run: `npm run test:unit -- --testPathPattern 'EntityDetailView|CuratedViewEditorDialog'` (web), `test:unit` for core content (`help-findability`, glossary/FAQ pins), then `type-check`, `lint`, `lint:release-notes`.

## Smoke (manual, against your dev stack)

1. As an owner, open an entity's page. **Create view** is in the header's actions next to Delete.
2. Choose it. The create dialog opens with no entity picker, and its columns are this entity's fields.
3. Switch to SQL filter mode (or see its upsell on a plan without it), apply a suggested filter, and submit with an empty label. Each behaves as it does on the Views page, including the inline validation error.
4. Cancel. The dialog closes, the entity page is unchanged, and Views lists nothing new.
5. Fill in a label and key, then Save. You land on the new view's page, its entity is this one, and the view is listed on the Views page.
6. As a member who can read views but not create them, the entity page's Create view is disabled, and its tooltip says "Ask for access to create views". As a caller who can't read views, it isn't shown.
7. Help → FAQ "views" entry mentions creating a view from an entity's page.

## Out of scope

- Any change to the dialog's form, its modes or view permissions (the ticket's own deferral). Only the save callback's argument widens.
- The metric editor's "New view" (modeling roadmap metric tickets).
- A Create view action in the command palette scoped to the current entity. `?create=view` stays on the Views page.
