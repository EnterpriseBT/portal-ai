# apps/web — Claude rules

Claude Code loads this file when it works on files under `apps/web/`. The root `CLAUDE.md` still applies: monorepo layout, naming, the Component File Policy, the Issue → PR workflow and the documentation-sync rule live there.

## Form & Dialog Pattern (apps/web)

Every data-submission dialog must follow this structure:

### Form Wrapping

- **Every dialog is a `Modal`** (`@portalai/core/ui`). Nothing in `apps/web` imports MUI's raw `Dialog`: a raw one was invisible to every check below (PinnedResultDetail's rename submitted on Enter while its Save was disabled).
- **A dialog that submits passes `onSubmit`, `submitDisabled` and `pending` to `Modal`** (#789). `onSubmit` makes the dialog's body a form (a `<form>` inside the dialog, since `role="dialog"` isn't allowed on a form, #793); `ModalProps` requires the other two alongside it, so tsc fails a form dialog that leaves either out. `submitDisabled` is the visible submit's `disabled` expression and `pending` is "its request is in flight". Wire the visible submit's `onClick` to the same handler as `onSubmit`. There is no other way to make a dialog a form: `slotProps.paper.component` is gone.
- Action buttons must use `type="button"` to prevent double-firing with form submission
- **Every dialog has a name and keeps focus (#793).** `ModalProps` requires a `title` or, with no visible title, an `aria-label`. A confirm dialog whose content is only its message passes `describeContent`, so the message is read with the title (`aria-describedby`); leave it off where the content holds fields or long lists. A dialog's action buttons render through `GatedButton` with `gate={pendingGate(pending)}`, never `disabled={pending}`: a natively disabled button drops focus to the page when the request starts, while the gated one stays focused and reads as unavailable with "Saving…". Keep any other condition (an invalid form) on `disabled`; the gate wins while pending
- **Enter submits exactly when the submit button could.** A form with no submit button and more than one text field doesn't submit on Enter (HTML implicit submission), and the `type="button"` rule leaves dialogs without one. A form `Modal` therefore renders a hidden `FormDefaultButton`, and its submit handler runs `onSubmit` only when neither `submitDisabled` nor `pending` holds, so Enter can't submit during a pending request or an incomplete form (a double Enter made duplicates). `submitDisabled` lands a render after `mutate()` (react-query notifies on a timeout), so it can't stop a second activation inside that lag; that's the request layer's job (see "API Calls & SDK Helpers": `useAuthMutation` sends one request per submit intent, #751). **A focused control that isn't a text field owns Enter:** on a button Enter clicks that button and never submits, and on a checkbox or radio (which browsers otherwise treat as implicit submission) `Modal` swallows it. Any other form passes `onKeyDown={preventToggleEnterSubmit}` (`@portalai/core/ui`) for the same rule. Never call `onSubmit` from a key handler instead
- **Nothing dismisses a dialog while `pending`.** Escape, the backdrop and the close button are blocked until the request settles, and `onClose` is never called meanwhile, so a dialog always shows how its save ended. History navigation isn't blocked (#970): a route change unmounts the dialog, and its call's `toast` and `invalidate` still run (see API Calls & SDK Helpers). An error shown only in the dialog's `FormAlert` is lost that way. That relies on **every write being bounded**: a non-`GET` through `useAuthMutation` times out after `WRITE_TIMEOUT_MS` (30s) with `REQUEST_TIMEOUT`, whose message says the write **may still finish** (a timed-out write isn't known to have failed). A known-slow endpoint (an AI interpret, a commit, a remote probe) declares `timeoutMs: LONG_WRITE_TIMEOUT_MS` (5 min) on its SDK definition. Both live in `utils/api.util.ts`.
- **Escape that a step already handled is its own.** `Modal` ignores an Escape whose event is `defaultPrevented`, so a step that uses Escape (RegionDrawingStep deselecting a region) listens in the **capture** phase and calls `preventDefault`. A spreadsheet wizard holding drawn regions asks before Escape or its close button discards them (`useConfirmDiscard` + `DiscardImportDialogUI` in `workflows/_shared/spreadsheet/`), and its steps never leave focus on the wizard itself, where one Escape would close it (`modules/RegionEditor/utils/focus-recovery.util.ts`).
- **Wizards: Enter runs the step's primary**, gated exactly like its button. Either the wizard's `Modal` is the form (RestApi: Next, or Commit on the last step), or the step is, where the step owns its primary (RegionEditor's Interpret and Commit plan, in EditLayoutPlan too). A step form's `onSubmit` goes through `handleOwnSubmit` (`@portalai/core/ui`): React bubbles a submit through portals, so a nested form (a popover, an embedded `ApiEndpointForm`) would otherwise also fire its ancestors' actions. A wizard that commits passes `pending` while it does, even with no `onSubmit`, so closing can't drop a running commit.
- **`dialog-contract.guard.test.ts`** parses each `<Modal>` and fails CI on: **R1** a `Modal` rendering `<FormAlert>` (the marker for a dialog that triggers a mutation) without `onSubmit` (#758: Rename Portal had no form, so Enter did nothing), unless its file is in `EXEMPT` with a reason (only `EndpointTestDialog`, a result viewer); **R2** a `Modal` passing `slotProps` with a `component`; **R3** an import of MUI's raw `Dialog`; **R4** a mutation error shown in a dialog without that mutation's `reset()` (see Server Error Display); **R5** a test calling `fireEvent.submit` (see the Test Checklist). R5's one allowed file is `dialog-single-flight.integration.test.tsx`, which needs two activations in one tick to reproduce #751's race; **R6** a component rendering a `Modal` without a test file of its own (`<Name>.test.tsx`) that runs `expectNoAxeViolations` on the open dialog (#793); **R7** a `Button`/`IconButton` in a dialog's file whose `disabled` reads its `Modal`'s `pending` flag (#793). R6 and R7 have empty allowlists
- The first interactive field must receive auto-focus via `useDialogAutoFocus(open)` from `utils/use-dialog-autofocus.util.ts` (or `autoFocus` prop for simple text fields outside Modal)

### Server Error Display

Every dialog that triggers a mutation must:

- Accept a `serverError?: ServerError | null` prop (type from `utils/api.util.ts`)
- Render `<FormAlert serverError={serverError} />` (from `components/FormAlert.component.tsx`) inside the dialog content
- The parent view must pass `toServerError(mutation.error)` from `utils/api.util.ts`
- **The parent resets the mutation where the dialog opens or closes** (`mutation.reset()`, #789), in its `onClose` when the container owns the dialog, or on the open callback when a UI component opens it. Otherwise a failed attempt's alert greets the next one after Cancel and reopen. R4 fails CI on a file that hands `toServerError(X.error)` (or a `…ServerError` prop) to a dialog and never calls `X.reset()`

### Zod Validation

Every form with user input must:

- Validate via `validateWithSchema(Schema, data)` from `utils/form-validation.util.ts` using the matching `@portalai/core/contracts` schema
- **User-authored text has a length limit (#801).** A name, label or title is at most 120 characters, a description 2000, a key 58 (it becomes a `c_<key>` column, and Postgres truncates identifiers past 63 bytes), an email 254 (RFC 5321, #1101). A schema composes `nameField` / `descriptionField` / `keyField` / `emailField` from `@portalai/core/contracts` rather than spelling `.max()` or "Name is required" inline, so the API's 400 and the inline error read the same. The limit shows as a field error after blur or submit; never set a `maxLength` attribute, which silently truncates a paste. The limits live on request contracts only, never on models or `LayoutPlanSchema` (stored rows and replayed plans stay readable). `name-length.guard.test.ts` (core) fails CI on a request-body name, label, description, key or email without a max
- **Label + key (#1481).** A create form that takes a label (or name) and a key for a platform object puts the label first and gets the key from `useLabelKey` (`utils/use-label-key.util.ts`). Typing the label fills the key live through core's `labelToKey`. Once the user edits the key, label changes leave it alone, and clearing the key lets it follow again. Reopening the form starts fresh. An existing object's key never follows. Don't write a per-form slug function; a per-object rule (reserved keys) is a `derive` wrapper. `label-key-form.guard.test.ts` fails a form that shows a key field without the hook or with the key first, and any web source that hand-rolls a key (`.replace(/[^a-z0-9]+/g`); an exemption names its reason
- Maintain `touched` and `errors` state (`FormErrors` type from `form-validation.util.ts`); show errors only after blur or submit
- **A blur toward the dialog's own controls isn't a blur.** Wrap a field's `onBlur` in `blurUnlessDialogControl(…)` (or check `isDialogControlBlur(event)`), from `utils/dialog-blur.util.ts`. It skips marking the field touched when focus moves to an action button or a header control (`Modal` marks those regions `data-dialog-controls`), so clicking Cancel on an empty required field closes the dialog without flashing "Name is required". Save still validates, because submit marks every field touched
- **Recorded exception:** `CreateEntityRecordDialog` and `EditEntityRecordDialog` validate with `validateRequiredFields`, not `validateWithSchema`, because their schema is built at runtime from the entity's column definitions. They still keep touched/errors, `aria-invalid` and `focusFirstInvalidField`
- Block submission when validation fails (never call `onSubmit` with invalid data)
- Call `focusFirstInvalidField()` from `utils/form-validation.util.ts` after setting errors — this finds the first `[aria-invalid="true"]` element, scrolls it into view, and focuses it

### Utility Reference

| Utility | Path | Purpose |
|---------|------|---------|
| `ServerError` | `utils/api.util.ts` | Structured error type with `message` and `code` |
| `toServerError()` | `utils/api.util.ts` | Converts `ApiError \| null` to `ServerError \| null` |
| `FormAlert` | `components/FormAlert.component.tsx` | Renders `<Alert>` with error message and code |
| `validateWithSchema()` | `utils/form-validation.util.ts` | Zod `safeParse` wrapper returning `FormErrors` |
| `focusFirstInvalidField()` | `utils/form-validation.util.ts` | Focuses and scrolls to first invalid field |
| `FormErrors` | `utils/form-validation.util.ts` | `Record<string, string>` type for field-level errors |
| `useDialogAutoFocus()` | `utils/use-dialog-autofocus.util.ts` | Returns a ref that auto-focuses after dialog open |
| `useLabelKey()` | `utils/use-label-key.util.ts` | Keeps a create form's key following its label until the user edits the key |
| `labelToKey()` | `@portalai/core/utils` | Derives a key from a label (accents folded, `f_` before a leading digit, clipped to 58) |

## Toast Pattern (apps/web)

Feedback that has **no form to attach to** raises a toast. This is the counterpart to the Form & Dialog Pattern above, and the split is the rule:

- **Inside a dialog** — render `<FormAlert serverError={…} />`. The dialog stays open so the user can retry (#285).
- **Anywhere else** — `const toast = useToast()` from `utils/toast.context.tsx`, then `toast.error(msg, { action })` / `toast.success(msg)` / `.info` / `.warning`. No component holds its own `Snackbar` or open/close state.

The provider (`providers/Toast.provider.tsx`) is mounted once in `Application.provider.tsx`, inside `ThemeProvider` and outside the router, so toasts are themed and survive navigation. Policy, all deliberate:

| Rule | Behavior |
|---|---|
| Timing | `error`, `info` and `warning` **persist until dismissed**; only `success` hides itself, after 4s (#1021, WCAG 2.2.1: a success confirms what the page already shows, the others carry something the user must read). Each visible toast runs its own timer, and no success timer runs while the pointer or keyboard focus is in the stack: when that hold ends, each restarts in full. A notice whose relevance has a known end passes `autoHideMs` (the API rate-limit warning stays up for the wait it names, #747), which the hold doesn't extend; an `error` ignores it. |
| Stacking | Up to 3 visible, bottom-right. Beyond that a `+N more` row appears carrying **Dismiss all**. While keyboard focus would sit under the stack, the stack moves to the top right, so it never hides focus (#1024, WCAG 2.4.11; `utils/use-toast-stack-edge.util.ts`). |
| Dedupe | A raise matching a **currently visible** `(message, severity)` is dropped. |
| Never | The **system** never auto-dismisses an error to make room. Only the user may discard an unread one. |
| No provider | `useToast()` returns no-ops rather than throwing — a missing notification must never break the feature that raised it. |

**Polling and progress are not toast surfaces.** A toast reports the outcome of an action the user just took. `UpdateBanner.component.tsx` (the app's version changed: a polled "new version available", or #1128's once-per-user "Version X has new release notes"; no action behind either) and `ConnectorInstanceSyncFeedback.component.tsx` (progress through phases) keep their own `Snackbar` and say so in-file. They are **recorded exceptions, not precedents** — a new local `Snackbar` is a bug, not a style choice.

## Accessibility Requirements (apps/web)

- All `<TextField>` with validation must include `error={touched[field] && !!errors[field]}` and `helperText={touched[field] && errors[field]}` — MUI auto-links `aria-describedby` when `helperText` is set
- All validated `<TextField>` must include `slotProps={{ htmlInput: { "aria-invalid": touched[field] && !!errors[field] } }}`
- All icon-only `<IconButton>` components must have a descriptive `aria-label`
- `<FormAlert>` uses MUI `<Alert>` which provides `role="alert"` automatically — do not add custom alert roles
- Searchable select components (`AsyncSearchableSelect`, `SearchableSelect`, etc.) accept `inputRef` for focus management
- **The shell owns landmarks, titles and focus (#797).** Every layout renders a skip link, the "Primary" `nav` (signed in) and `main#main-content`, and calls `useRouteAnnouncer()` (`utils/route-announcer.util.ts`). That hook titles the tab from the page's first `h1` (`"<h1> · Portals AI"`, never the org name) and moves focus to that `h1` after a client-side navigation. So **every page renders exactly one `h1`**, through `PageHeader`. A detail page whose header waits on data passes `pageTitle` to `DataResult`, which keeps a hidden `h1` while loading or failing. Nothing above a page's `h1` is a heading
- **Navigation is a link, an action is a button.** Anything that changes the route renders a router `Link` (sidebar items do, with `aria-current="page"`), never an `onClick` calling `navigate`
- **Tables, grids and card lists (#794).**
  - **Tables are named.** A `DataTable` takes a `label` (a hidden caption) or `aria-labelledby`, and tsc fails a table with neither. The sorted column's header reports `aria-sort`.
  - **Navigation goes through links.** A row that opens something passes `rowHref`. A card that does passes `href` to `DetailCard`. Both take `linkComponent={RouterLink}` (`components/RouterLink.component.tsx`), because core can't import the router. A click elsewhere on the row or card follows that link.
  - **Grids only for interactive cells.** A table whose cells hold several controls or inline edits uses `variant="grid"`, the APG grid (core's `useGridNavigation`). Read-only tables stay native tables.
  - **A virtualized grid keeps its tab stop rendered (#795).** The RegionEditor's sheet (`modules/RegionEditor/utils/use-sheet-keyboard.util.ts`) is the reference: the virtualizer's `rangeExtractor` always includes the active cell's row, a key press focuses the cell on the first render that has it, and the grid element holds only rows (overlays sit beside it, since a button can't be a grid's child). Anything a pointer gesture does there has a keyboard path: a typed range or Shift-selection plus Enter creates a region.
  - **Card lists render through `CardList`.** Each card is named by its title, a heading at the page's level (`headingLevel={2}` directly under the page's `h1`).
  - **Row actions name their row.** An icon-only row action's `aria-label` names its row ("Delete {name}"), never one name repeated down the table.
  - **The toolbar announces list state.** `PaginationToolbar` announces a list's results after a search, filter, sort or page change. Its `loading` defaults to React Query's fetching count, so a list adds nothing.
- **Charts and maps are figures with their data one click away (#796).**
  - **Named and described.** Every chart and map renders through `VisualFigure` (`components/VisualFigure.component.tsx`): a figure named by its title and described by a visible summary. The summary is `deriveVisualSummary`'s (`@portalai/core/utils`), from the data the widget draws: its title, row or feature count, and fields or layers. The agent writes none (#1355): a caption it wrote before its query ran could state figures the data didn't hold, so a block's stored `summary` is never read. Never describe a chart by its colours.
  - **"Show data" reads what the widget draws.** It opens `VisualDataTable` over the same rows or query handle the widget renders. A handle pages through `useHandlePages` and `DataTableBlock`'s `paging` mode, like the table widget: by offset, then by cursor past the saved rows, and searched and sorted over the whole result on the server (#1305). It's offered in every state, a failed render included.
  - **A map has a keyboard route.** MapLibre's focusable canvas is named through its `locale` and described by a visible key hint, and "Features in view" (`MapFeatureList`) lists what the map draws. The list starts collapsed behind a "Show list" disclosure button (`aria-expanded`), with the count in its heading, so a long list is one tab stop (#1320). Picking an item opens its details and highlights it through feature state.
  - **The chart iframe is out of axe's reach.** Its `title` names the chart, and everything around it carries the contract.
  - **Data colours come from the theme (#1022).** `palette.dataViz` (eight categorical colours and `other`) is held at 3:1 against both surfaces and the CARTO basemaps by `theme-contrast.test.ts`. A chart program reads it as `api.theme.categorical`, with `dashes` and `symbols` for a second cue, and may not write colours of its own: `validateProgram` rejects them and the codegen retries. Unfilled chart text takes `api.theme.text` from the frame. A categorical or step map stores only `colorBy.categories`; the web colours them from the viewer's theme, values past the eighth share `other`, a gradient (`scale: "interpolate"`) spreads `dataViz.sequential` across its value range, and a layer without `colorBy` takes the palette colour at its index. No author-supplied map colour (`palette`, stop colours, `color`, `outlineColor`) is drawn. `visualize_map` refuses a layer style's `color` and `outlineColor`, and the renderer ignores them on older blocks.
- **Markdown renders only through core's `Markdown`** (#1138): CommonMark + GFM through themed MUI elements, raw HTML off. Its headings start at `h2` (pass `headingBase` where it sits under a section heading), external links open in a new tab and say so, images are links (nothing loads), tables and code blocks scroll in named focusable regions, and footnote ids are unique per instance. Web registers syntax highlighting with `registerMarkdownCodeRenderer` (`utils/markdown-code-renderer.util.tsx`). Its styling is the theme's `[data-markdown]` rules (both JSONs, plus `markdownRules` in `a11yComponents()`), never an `sx`. `markdown-renderer.guard.test.ts` fails CI on a `react-markdown` import in web source
- **Dates and times follow one display rule (#1407).** An instant shows as "21 Dec 2026, 14:30 EST" in the **viewer's** zone (`useViewerTimeZone()`), or the **organization's** where the meaning is the org's (calendars, periods, "today": `useOrgTimeZone()`, null while it loads). A calendar date (`date` type, a period boundary) is never converted or zone-labelled. Every instant names its zone: inline (`DateTimeText`), in its column header by the zone's name, never EST/EDT, which a column's rows can span (`columnZoneLabel`; `timeColumn` in `utils/time-column.util.tsx`), or in the focusable tooltip of a `relative` / `absolute-bare` `DateTimeText`. Pure UI takes a `zone: DisplayZone` prop; its container calls the hook. A `<time>` with a tooltip is a tab stop, so it can't sit inside a link: a link row shows `formatRelative` as plain text. `DateTimeField` takes `timeZone` and emits ISO 8601 with that zone's offset. A `datetime` field's zoneless value reads as UTC (`datetimeFieldInstant`), as the API reads it; a zoneless value from anywhere else is a wall time and shows as it came. `date-format.guard.test.ts` (web and core) fails CI on a locale formatter (`toLocaleDateString`, `Intl.DateTimeFormat`, …), a hand-cut `toISOString().slice(`, a raw `getHours()` or a date-fns `format` import outside its `ALLOWED` list, each entry with a reason
- **Numbers follow one display rule (#1349).** A stored number is an exact decimal string; it shows through core's `formatNumber` (`number-display.util.ts`), `NumberText` (which also names a currency to screen readers) or `Formatter.number`, with its column's `NumberDisplay` (`{ scale, unit }`): the viewer's separators, the column's decimal places rounded half to even, and its unit (a currency, a named unit's suffix, or a currency per named unit). Never through a JS float: `Number(value)` rounds past ~15 digits. A value with no unit or scale (a computed SQL column, a count) shows as it came, never as a guessed unit. A chart program formats through `api.format(column, value)`, the sandbox's re-statement of `formatNumber` held to it by `sandbox-format.test.ts`. `number-format.guard.test.ts` (web and core) fails CI on `toLocaleString(`, `Intl.NumberFormat` or `toFixed(` outside its `ALLOWED` list, where counts and sizes sit with a reason each
- **Status goes through `StatusMessage` or a toast, never a local live region.** `StatusMessage` is `role="alert"` for an error and `role="status"` otherwise. Toasts and the update notice portal into the one Notifications region (`utils/notifications-root.util.ts`), which the skip links offer while it holds something. A notice never takes focus
- **The theme owns the focus ring and contrast.** Every `ButtonBase` and `Link` gets a 2px `primary.main` ring from `a11yComponents` (`packages/core/src/ui/ThemeProvider.tsx`), so don't remove `outline` in a component. `theme-contrast.test.ts` holds the palettes at AA, so a palette edit that fails it is a contrast regression. Every `CircularProgress` is named "Loading" by default; pass `aria-label` for something more specific. The same layer styles any `aria-disabled` `Button`, `IconButton` or `MenuItem` (#793), so a gated or pending control never carries its own disabled `sx`. **Styling lives in the theme:** literal values in both theme JSONs, palette-derived rules in `a11yComponents()` (object-form, so they merge with the JSON's own `root`); never an ad hoc `sx` in `apps/web`. `subtitle1`/`subtitle2` render as `p`, not `h6`; a real section heading passes `component="hN"`
- **WCAG 2.2 AA is the target (epic #791), and two checks gate it (#799):**
  - **`lint`** carries jsx-a11y's strict rules in web, core and site, under the zero-warning rule. Web and core allow a `tabIndex` on `role="region"`, since a scrollable region needs a tab stop.
  - **`component-axe.guard.test.ts`** (web and core, in Unit Tests) fails on a component whose own test doesn't call `expectNoAxeViolations` (web `test-utils`, core `__tests__/axe.util`). Its `AXE_EXEMPT` is empty. So **every new component's test asserts axe** on its primary state, and on an open menu, popover or dialog via `document.body` / the dialog, since they portal.

  There is no browser-based axe run: the Storybook sweep and the Playwright route walks were removed as too slow and flaky for what they caught. jsdom can't measure colour contrast or landmarks (both rules are off there), so `theme-contrast.test.ts` holds the palettes at AA and the shell's landmark contract is held by its own tests. `docs/A11Y_AUDIT.md` keeps the hand-walked keyboard, screen-reader and resize/reflow passes, and `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (#800) is the WCAG 2.2 conformance report buyers receive, built from them (see the root `CLAUDE.md` → "Keeping Documentation in Sync")

## API Calls & SDK Helpers (apps/web)

All API calls route through the SDK. No component — view, workflow, module, or primitive — may call `fetch`, `useAuthFetch`, or `fetchWithAuth` directly. The SDK is the only path.

- **Where**: `apps/web/src/api/<domain>.api.ts` defines the endpoints; `apps/web/src/api/sdk.ts` exposes them as `sdk.<domain>.<action>()`. Every network call originates here.
- **What to use**: SDK endpoints are built on the helpers in `utils/api.util.ts`:
  - `useAuthMutation` — write calls AND imperative reads. For GET endpoints that must fire per-invocation (e.g. viewport-driven fetches), use `method: "GET"`, `body: () => undefined`, and build the URL from variables via `url: (vars) => string`. Consumers get `mutateAsync` for imperative use.
  - **One request per submit intent (#751).** `useAuthMutation` drops a call whose request (method, resolved URL, serialized body) is already in flight from the same hook: `mutate` is a no-op and `mutateAsync` returns the in-flight promise. It's checked synchronously, so a double-click, a double Enter, click then Enter, or a twice-pressed Confirm sends once, before `isPending` has rendered. Different URLs or bodies still run in parallel, `FormData`/`Blob` bodies aren't deduped, and `dedupeInFlight: false` opts out. A workflow action that chains several requests wraps itself in `useSingleFlight` (`utils/use-single-flight.util.ts`) so a duplicate run can't repeat the steps the hook can't see. Never guard a submit with UI timers or click throttles instead: #747's hold and the first #751 swallow both blocked legitimate input and missed paths.
  - **A call's toast and cache refresh go in its `toast` / `invalidate` options (#970).** React Query runs a per-call `onSuccess` / `onError` / `onSettled` only while the caller is mounted, so a toast raised there is lost when the user navigates away mid-request (browser Back during an invite). `mutate(vars, { toast: { success, error, successSeverity }, invalidate: [keys] })` runs both from the request's promise, above the page; `error` is a `serverErrorMessage` fallback or a function. Keep page-local work (closing a dialog, `navigate`, local state) in `onSuccess`, which never runs on a page the user has left. A deduped duplicate reports nothing. `mutation-toast.guard.test.ts` fails CI on a `toast.*` call inside a per-call callback, and `mutation-invalidate.guard.test.ts` on an `invalidateQueries` (#985); a toast or refresh after `await mutateAsync(…)` is fine.
  - **A mutation fired from an effect reads its promise (#783).** Call `mutateAsync` and act on what it resolves to; don't call `mutate` with per-call callbacks, and don't render from the hook's `isPending`/`data`/`error`. In development StrictMode runs the effect twice, the second call joins the first's promise, and React Query's observer has dropped that mutation, so the hook's state never settles. It's dev-only, and `useAuthMutation` deliberately isn't patched for it. `effect-mutation.guard.test.ts` fails CI on `.mutate(`, on a call through a name destructured from `mutate`, and on `mutateAsync` with per-call options, inside any `useEffect`/`useLayoutEffect`.
  - `useAuthQuery` — declarative reads keyed by a stable `queryKeys.*` entry. React Query handles caching + invalidation.
  - `usePublicMutation` — the only way to call an anonymous `/api/public` route, for a caller who may be signed out (#916: the sign-in page's SSO lookup, `sdk.auth.ssoDiscovery`). It is `useAuthMutation` with no token and no `handleAuthError`, sharing its unwrapping, `ApiError` mapping, write timeout and in-flight dedupe. Never use it for a route behind `jwtCheck`.
- **What to avoid**: hand-rolled `useAuthFetch` + `useCallback` wrappers are the exception, not the rule — reserved for search hooks that populate a bespoke label-map cache. Every other endpoint uses the helpers above so auth-error handling, response unwrapping, and react-query integration stay uniform.
- **Consumption pattern**: containers destructure the imperative handle (`const { mutateAsync: fooMutate } = sdk.foo.bar()`) and hand a narrow callback down as a prop. Pure UI components in `modules/` and `components/` stay context-agnostic — they accept callbacks, they never import `sdk`.

## Mutation Cache Invalidation (apps/web)

- Every mutation invalidates at minimum its own entity's `.root` query key, **through the call's `invalidate` option** (`mutate(vars, { invalidate: [queryKeys.<entity>.root] })`, or a function of the response and variables), which still runs after the caller unmounts (#970). Never call `invalidateQueries` in a per-call `onSuccess`/`onError`/`onSettled`: React Query runs those only while the caller is mounted, so the refresh is lost when the user leaves mid-request (#985: browser Back during a rename left the dashboard on the old name). `mutation-invalidate.guard.test.ts` fails CI on one (or a `refetchQueries`/`resetQueries`), including through a same-file function the callback passes or calls by name; its only allowance is EntityDetail's clear-records job follow-up, which tracks the job over the page's own SSE connection. It can't follow a prop or an imported function, so a dialog that saves refreshes through its own call, and the parent's `onSaved` only closes. A save that chains writes runs them on `mutateAsync` promises, not from a per-call `onSuccess` (GroupEditorDialog). An invalidation after `await mutateAsync(…)` is fine
- Delete operations that cascade on the backend must also invalidate downstream entity query keys on the frontend:
  - Station delete → `stations.root`, `portals.root`, `portalResults.root`, `connectorInstances.root` (it unlinks the station's connectors). Both station delete calls pass `invalidate: stationDeleteKeys()`
  - Connector instance delete → `connectorInstances.root`, `connectorEntities.root`, `stations.root`, `fieldMappings.root`, `curatedViews.root` (its entities' views are deleted and detached from their stations, #802)
  - Entity delete → `connectorEntities.root`, `entityRecords.root`, `fieldMappings.root`, `entityGroups.root`, `stations.root`, `curatedViews.root` (#802)
  - Both entity-level deletes pass `invalidate: connectorInstanceDeleteKeys()` / `connectorEntityDeleteKeys()` from `utils/delete-invalidation.util.ts`, so the four views that run them can't drift apart
  - Portal delete → `portals.root`, `portalResults.root`, and the station lists (`[...stations.root, "list"]`, whose `include=lastPortal` rows read the caller's latest portal, #1080). Every portal delete passes `invalidate: portalDeleteKeys()`
- Never manually remove or update cache entries — always use `invalidateQueries`
- Query keys are defined in `api/keys.ts` and re-exported from `api/sdk.ts`
- A mutation on a per-object resource declares `onPermissionDenied: { invalidate: (vars) => [queryKeys.<entity>.root] }` on its `useAuthMutation` (#688). A 403 means the caller's capabilities changed under them, and a 404 that the object is gone for them (#713: an unreadable object answers 404 on every verb), so on either the payloads refetch and the affordances re-render. It only invalidates: feedback stays the caller's (`FormAlert` in a dialog, a toast elsewhere), and the caller's `onError` still runs. `permission-denied-invalidation.guard.test.ts` fails CI on a mutation in a per-object SDK file whose URL targets an existing object but declares no `onPermissionDenied` (#711: the #688 sweep had missed every station, pin and toolpack mutation, so a refused Edit stayed on screen). Creates (a fixed collection URL) are exempt; its `EXEMPT` list is empty and only shrinks.

## Action Affordances & Permissions (apps/web)

The server is the boundary (#685/#692); the UI's job is to **be honest about it**. A button that 403s, or a dead button with no reason, is a bug (#684). Every action affordance is decided **per object** and rendered through an `ActionGate` (#688):

- **Decide from the object's `capabilities`.** Every list and GET row of the 10 per-object types (station, pin, curated view, portal, connector instance, entity, column definition, tag, group, toolpack) carries the caller's `capabilities: { read, write, delete }`, plus `share` on station, pin and curated view. Records and field mappings carry their entity's (#829: they're parts of it), with `delete` = `write`; an entity's `delete` also needs write on its connector. They're computed server-side by `ObjectCapabilitiesService` with the same `PermissionSet.can` the mutation routes check, and an agreement integration test holds the two together. It never comes from the class-level `resourcePermissions`: those `read`/`write`/`delete` are **any-grant** signals (`canPerformAny`), true for a member who may write *their own* rows, which is how Edit once showed on rows shared Read with them.
- **A create reads `canOnResource(type, "create")`** (#708), where there's no object yet. The server computes `create` per type from a `CREATE_RULES` table with each create route's own check (`class`: an unconditional grant; `owned`: the caller's own; `none`: system-created), and `create-capability.agreement.integration.test.ts` drives every real create route to hold them together. An index page's Create uses `useCreateGate(type, grantHint)`. **Never gate on `canOnResource(type, "write" | "delete")`**: an owned-only, `created_by_system`-only or instance-only grant makes them true while the route refuses (every member once saw an enabled Create View that 403'd). The guard enforces it.
- **An org-level action reads the caller's capability map** (`can("org.write")`, `can("member.invite")`): each entry is a policy verb, computed server-side by `PermissionService.capabilityMap` with the same `set.can` its route runs. Record create, import, revalidate and clear follow the entity's own `capabilities.write` (#829).
- **`decideActionGate` / `useActionGate`** (`utils/action-gate.util.ts`, `utils/use-action-gate.util.ts`) turn that into an `ActionGate` (`allow | hide | disable{reason} | upsell{reason, onUpgrade}`), with precedence **permission → tier → state**, so the caller hears the most durable reason:
  - not permitted → **`hide`**, except a page's primary action the caller could plausibly be granted (Create on an index page they can read), which is **`disable`** with the grant hint. The hint says what access is needed ("Ask for access to create views"), never who by role (#711);
  - the plan excludes it → **`upsell`**, which `useActionGate` sends to Settings → Billing (`entitled(key)` fails closed);
  - transient state blocks it (a running job, a pending save) → **`disable`**, naming the state.
- **A read-only caller gets a read-only view.** No Edit/Share/Delete on what they can't change, and an editor dialog never opens without `write`.
- **Render through the gated core components**: `GatedButton`, `GatedIconButton`, and the `gate` on `ActionMenuItem` / `ActionSuiteItem` (`DetailCard`, `PageHeader`, `PageSection`). `disable` renders `aria-disabled` and stays focusable, with its reason as the control's permanent description (`aria-describedby` to a hidden element) and its tooltip (#793); there's no `disabled` on menu or suite items. Every visible gate renders the same tree, so a gate change (a Save turning `disable` while it saves) keeps focus on the button.
- **A raw `disabled={!canX}` on a `Button`/`IconButton` is a bug.** `action-gate.guard.test.ts` fails CI on a `disabled` expression that reads a permission (`can(`, `canOnResource`, `capabilities.`, a `can<Name>` or `…Entitled` flag). Its `KNOWN_VIOLATIONS` list is empty since #691 and only shrinks, so there are no exceptions: fix the button. The same guard fails CI on any `canOnResource(…, "write" | "delete")` in web code (#708).
- **Mutations declare `onPermissionDenied`** (see Mutation Cache Invalidation).
- **Show a server error through `serverErrorMessage(error, fallback)`** (`utils/permission-denied.util.ts`), in a toast and in `FormAlert` alike, so a refusal reads the same everywhere (#711). A raw `.message` in `toast.error` fails `toast-error-message.guard.test.ts`.

The Views list and page (`CuratedViews.view.tsx`, `CuratedViewDetail.view.tsx`) are the reference adoption.

## Async Job State & Data Locking (apps/web)

The lock model, the backend rules and the checklist for adding a long-running job are in `apps/api/CLAUDE.md` → "Async Job State & Data Locking". This is the UI half.

### Frontend rules (apps/web)

- Every entity-detail view that has running-job exposure must surface the lock state inline. The connector-instance view is the canonical example: render an MUI `<Alert severity="info">` (or a `<Chip>` in tight headers) listing each running job's type + a "started X ago" timestamp, with copy that names the blocked actions ("Sync, edit fields, and delete are paused until the import finishes."). A job held back by its organization's job limit (`waitingReason = 'org_limit'`) reads as waiting, never running or stuck (#1459): its line says "waiting to start (queued X ago)" with no stuck hint, and the title and `jobLockReason` say "is waiting to start" when every listed job is held back, the words the API's 409 uses. A job no worker has picked up isn't known to start by itself: its line says "not started yet (queued X ago)" and, past `STALE_JOB_HINT_MS`, gets the stuck hint with the link to cancel. Core's `jobWaitState` / `isJobWaitingToStart` decide it for both, and the Jobs pages show `jobWaitLine` under a pending job's badge ("may be stuck" past the same age).
- Mutations that target a locked entity must be disabled at the UI layer — the action stays visible (so the affordance doesn't disappear) with a **`disable` gate whose reason points at the running job** (see Action Affordances & Permissions). The gate is driven from the same `useAuthQuery` that powers the alert, not from the mutation's own state. The reason comes from `jobLockReason(runningJobs, here)` (`utils/running-job-label.util.ts`), which names the job by core's `JOB_TYPE_LABELS` and says where it runs: this entity, this connector, one of its entities, or an entity using the column definition. The running-jobs endpoints exist for connectors, entities and column definitions; a view whose rows belong to different entities gates each row by the jobs on its own entity (`ColumnDefinitionDetail`'s field mappings).
- The alert auto-dismisses on the SSE terminal event for the job (or via an automatic refetch when the entity's `.root` query invalidates after job completion). Don't poll; the existing `/api/sse/jobs/:id/events` channel is the source of truth.
- Workflows that enqueue a long-running job (commit, sync, parse) own the user's expectations *before* the job starts: the action button should already say "Importing…" / "Syncing…" while the SSE stream is open, and the post-202 navigation should land on a view that shows the lock alert so the user immediately understands what they can't do yet. **The exception is a job that creates its own target** (a file upload's commit creates its connector instance, and a failed job's rollback deletes it). That workflow waits for the job before navigating, and on failure keeps the user in the dialog with the job's error and their input intact (#887). A post-202 navigation would land on a page that no longer exists.

## Workflow Module Pattern (apps/web)

Multi-step user workflows (e.g., file upload, data import wizards) live in `apps/web/src/workflows/<WorkflowName>/`. Each workflow is a self-contained module with a strict internal structure:

```
workflows/
  <WorkflowName>/
    index.ts                            # Barrel exports
    <WorkflowName>.component.tsx        # Container (hooks + state) and pure UI component
    <StepName>Step.component.tsx         # Per-step presentational components
    utils/
      <feature>.util.ts                 # Hooks, state machines, helpers
    __tests__/
      <WorkflowName>.test.tsx           # Unit tests for the workflow
      <StepName>Step.test.tsx           # Unit tests for individual step components
    stories/
      <WorkflowName>.stories.tsx        # Storybook stories for the workflow UI
```

### Rules

- **Components** (`*.component.tsx`) go in the workflow root — these are the UI pieces (container, step panels)
- **Hooks and helpers** (`*.util.ts`) go in the `utils/` subfolder — these are the data-fetching, state management, and business logic pieces
- **Tests** (`*.test.tsx`) go in the `__tests__/` subfolder — co-located with the workflow, not in the top-level `src/__tests__/`
- **Stories** (`*.stories.tsx`) go in the `stories/` subfolder — co-located with the workflow, not in the top-level `src/stories/`
- **Container vs. UI**: Each workflow exports both a container component (wires hooks) and a pure `*UI` component (props-only, no hooks) for Storybook and testing. Naming and file-shape follow the [Component File Policy](../../CLAUDE.md#component-file-policy-application-wide): the pair lives in one file, UI is suffixed `UI`, implementation is unsuffixed.
- **Barrel export** (`index.ts`) re-exports only what something outside the folder imports, usually just the container. Tests and stories import from the component files. An unused re-export fails `lint:unused` (#1451)

### Stepper Validation

- Each step that collects user input must define a Zod schema in `utils/<feature>.util.ts`
- The container must call the step's validation function before advancing to the next step (`onNext`)
- If validation fails, the step must display per-field errors and block navigation
- Reference implementation: `workflows/RestApiConnector/utils/rest-api-validation.util.ts`

### Reference Implementation

`workflows/RestApiConnector/` — the REST API connector's multi-step wizard

## Module Pattern (apps/web)

Large-scale reusable building blocks live in `apps/web/src/modules/<ModuleName>/`. A module is **structurally identical to a workflow** but is **context-agnostic**: it is intended for reuse across multiple components and/or workflows rather than owning a single end-to-end user flow. Apply all the rules above from the Workflow Module Pattern — same folder layout, same container + pure-UI split, same test and story co-location, same barrel `index.ts` — substituting "module" for "workflow".

```
modules/
  <ModuleName>/
    index.ts                            # Barrel exports: only what consumers import
    <ModuleName>.component.tsx          # Container + pure UI component
    <StepName>Step.component.tsx         # Sub-panels (if multi-step)
    utils/
      <feature>.util.ts                 # Hooks, state machines, helpers
    __tests__/
      <ModuleName>.test.tsx
      <StepName>Step.test.tsx
    stories/
      <ModuleName>.stories.tsx
      <StepName>Step.stories.tsx
```

### When to use a module vs. a workflow vs. a component

- **`components/`** — small, general-purpose UI primitives (button variant, form alert, chip).
- **`modules/`** — large, self-contained, reusable building blocks. Context-agnostic: no knowledge of connectors, routes, or specific features. Consumers seed them with inputs and read back emitted state. May be multi-step internally but do not own a user journey.
- **`workflows/`** — end-to-end, context-specific user flows (e.g., `FileUploadConnector`). Own routing, entry/exit, commit actions. May embed one or more modules.

**Promote to a module when**: the block is shared by two or more consumers (workflows, views, or other modules), or is planned to be; it has no single "owning" user flow; it knows nothing connector- or feature-specific.

### Reference Implementation

`modules/RegionEditor/` — spreadsheet region-drawing editor embedded by file-upload and cloud-spreadsheet connector workflows.

## Routing (apps/web)

TanStack Router with file-based routing in `apps/web/src/routes/`. Route tree auto-generates on save. Create routes with `createFileRoute`, protect them by nesting under `_authorized`. **The route id is a string literal** (`createFileRoute("/views")`, never an `ApplicationRoute` member or a constant): the generator rejects anything else. The dev server only logs that rejection and the tree silently stops updating, so web's `build` regenerates the tree first through `scripts/generate-routes.mjs`, which fails on it (#899). **Commit `routeTree.gen.ts`** with the route change: Static Checks fails when the build changed the tree. **A route file exports only its `Route`** (type-only exports aside): the router plugin can't move an exported component into the route's lazy chunk, including one the route component only renders, so it ships in the main bundle with its views (#1109). Private components split fine. A test that needs the component renders `Route.options.component`, or registers the route under a root when it reads `Route.useSearch()` (`AcceptInvitationPage.test.tsx`), and `route-exports.guard.test.ts` fails CI on any other export.

### Addressable sections (`?tab=` / `?category=` / `#…-entry-<slug>`)

A view whose sections are linked to **from elsewhere** makes those sections addressable rather than holding them in component state. Two shapes exist, and the difference is deliberate:

| | Settings (#284) | Help (#365) |
|---|---|---|
| Direction | **Read-once** — seeds the tab at mount; clicking a tab does not rewrite the URL | **Two-way** — the URL *is* the state; clicks rewrite it, the back button works |
| Why | Inbound links only: `UpgradeLink` → billing, and each AI result's model label → `AI_MODELS_SETTINGS_HREF` (`?tab=organization#ai-models`, #1180), whose section scrolls into view once loaded. A bare `#ai-models` also opens the Organization tab (`settingsTabIndexFromLocation`). Nothing links *out of* a Settings tab | Help is linked to from the app, and #367's assistant cites specific entries |

For a new addressable view, follow the Help shape (`utils/routes.util.ts` → `HelpTab` + `HELP_TAB_INDEX` + `normalizeHelpSearch`):

- **One sanitizer owns the rules.** `validateSearch` on the route calls it, and the view calls it again on what it reads. Cross-field rules (a category that belongs to the *other* tab) live there, so there is one answer to "is this a valid address".
- **Fail open, never throw.** An unknown tab, an unknown category, a mismatched pair, or an anchor naming a deleted entry degrades to the working default page. Stale links and content churn are normal, not exceptional.
- **Read the location, not the match.** The container reads `useRouterState({select: s => s.location.search})`. `useSearch({from: …})` and `useSearch({strict: false})` both require a route match, so the view crashes anywhere it renders off-route — including the shared test router, which registers no file routes.
- **`to` is a string literal, never the `ApplicationRoute` enum**, wherever a typed `search` is passed — the enum member type defeats TanStack's search-param inference. Pair a router `Link` with `MuiLink component="span"`; `component={Link}` erases the generic. Both recorded in `UpgradeLink.component.tsx`.
- **History intent:** a tab/destination change **pushes**; an exploratory filter (category chip) **replaces**, so toggling doesn't bury the previous view behind repeated back presses.
- **Entry anchors** are `#<surface>-entry-<slug>`, slugged by `contentEntrySlug` from `@portalai/core/content` — the same function the API uses to build Help links, because a slug in a URL is a contract, not a display detail. Help → Version history (#1128) anchors a release as `#version-history-entry-<slug>`, slugged by `releaseVersionSlug` (`1.4.0` → `1-4-0`); the update banner's See what's new links there. An anchor is the most specific address there is: it outranks both the tab param and any category filter that would hide its entry.
- Sections reached by anchor must be **controlled** (`expanded` + `onToggle`), not `defaultExpanded` — an already-mounted accordion ignores a later expansion request, which reads as a link that scrolls to a closed entry.

The Help **search box** is deliberately *not* in the URL: user-typed text brings debounce and history-spam decisions, and no user text, entity id, or org id belongs in a shareable address.

## Dialog & Form Test Checklist (apps/web)

Every new dialog must have tests covering:

- Renders title and content when `open={true}`
- Does not render when `open={false}`
- Calls `onSubmit`/`onConfirm` on button click
- Supports Enter key submission: a real key press (`user.type(field, "x{Enter}")`, or `pressEnter(element)` from `test-utils`), never `fireEvent.submit`, which dispatches the submit directly and passes even when Enter does nothing (R5 fails CI on it). Press Enter where a user can: in an enabled field, or on the focused confirm button of a dialog with no text field. In a dialog that auto-focuses, wait for that focus to land first, or it takes focus back mid-test
- Can't be closed while `isPending={true}` (Escape, Cancel and the close button do nothing)
- Has no axe violations when open, and with a `serverError` showing: `await expectNoAxeViolations(await screen.findByRole("dialog"))` (the dialog portals out of `container`; R6, and `component-axe.guard.test.ts` for every component)
- Leaving an empty required field for Cancel doesn't show its error; Cancel still closes
- Calls `onClose` on Cancel click
- Shows loading state when `isPending={true}`
- Renders `<FormAlert>` when `serverError` is provided
- Does not render `<FormAlert>` when `serverError` is null
- Displays field-level validation errors on invalid submit
- `aria-invalid="true"` is set on invalid fields
- `required` attribute is present on required fields
- A label + key create form: the key follows the label, stops after a key edit, follows again after clearing, and resets on reopen

Tests use ESM dynamic imports with `jest.unstable_mockModule` for SDK mocks. The test render utility (`__tests__/test-utils.tsx`) accepts an optional `queryClient` for verifying cache invalidation via `jest.spyOn(queryClient, "invalidateQueries")`.

## Release notes notice

The update banner tells each signed-in user, once per release, that a version has new notes (Help → Version history). The release procedure is in the root `CLAUDE.md` → "Pull requests" and the `/release` skill.

- **Bundled, not served:** the records ship in the web bundle and the API image from one commit, so a residency install shows notes up to its own version and calls nothing. The notice reads only `LATEST_RELEASE_NOTE` (the newest version and date); the notes' text loads with Help, and the bundle check's `releaseNotes` signature fails a build that pulls it into the entry chunk (#1502).
- **Seen once:** `users.release_notes_seen_version` only rises (`UsersRepository.raiseReleaseNotesSeen`). The notice reads it through `GET /api/profile/release-notes`, a DB-only read, never `GET /api/profile`, which calls Auth0's rate-limited `/userinfo` on every request. With no mark, the user's `created` date stands in, so a new user isn't shown releases from before they joined. The banner's arrival lives in the root route, which never remounts.
- **Not before the app (#1296):** a route without the app's chrome (every `PublicLayout` route: sign-in, not-invited, invitation accept) sets `staticData: { hideUpdateNotice: true }`, and `Authorized` does the same while its PublicLayout loading/error screen shows. The root route and `Authorized` each hold the notice through `useRegisterUpdateNoticeHidden` (counted, so one releasing doesn't reveal the other's), and `UpdateNoticeProvider` holds back both notices, and the "Skip to notifications" link with them, without acknowledging anything. `public-layout-hides-update-notice.guard.test.ts` fails CI on a `PublicLayout` route without it.
