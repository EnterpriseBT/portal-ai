# REST connector review shows the chosen auth mode — Condensed design (#1462)

**Issue:** [EnterpriseBT/portal-ai#1462](https://github.com/EnterpriseBT/portal-ai/issues/1462) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The REST API connector wizard's last step, Review, always reads "Auth: none (phase 1)", whatever the user picked on the first step. Someone committing an authenticated connector is told no auth is configured, and sees an internal phase label. Show the mode actually chosen, by the name the first step's dropdown gives it, and never a credential. `apps/web` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Hard-coded line | `apps/web/src/workflows/RestApiConnector/ReviewStep.component.tsx:36` | `Auth: none (phase 1)`; `ReviewStepUIProps` has no auth field |
| Review render site | `RestApiConnectorWorkflow.component.tsx:276–281` | passes `name`, `baseUrl`, `endpoints`, `serverError`; `authMode` is already a prop of `RestApiConnectorWorkflowUI` (`:83`) |
| Dropdown labels | `BasicsStep.component.tsx:116–129` | four literal `MenuItem`s: None / API key / Bearer token / Basic (username + password) |
| Mode type | `utils/rest-api-validation.util.ts:39` | `AuthMode = "none" \| "apiKey" \| "bearer" \| "basic"` |
| Credentials | `CredentialsDraft` (`rest-api-validation.util.ts:458`) | held in the container; only `buildAuthPayload` (`RestApiConnectorWorkflow.component.tsx:900`) reads it, at commit |

`StepPanel` (`packages/core/src/ui/Stepper.tsx:235`) mounts only the active step's children, so at step 3 nothing from the Basics step is in the DOM.

## Decisions

1. **One label source.** Add `AUTH_MODE_LABELS: Record<AuthMode, string>` beside `AuthMode` in `rest-api-validation.util.ts`. `BasicsStepUI` builds its `MenuItem`s from it and `ReviewStepUI` reads it, so the two can't drift (and #1343's new mode adds one entry, which the `Record` type forces). Rejected: a second copy of the strings in `ReviewStep`.
2. **Label only.** Review shows `Auth: <label>`. `ReviewStepUI` takes `authMode` and is never given `credentials`, so a secret can't reach it by construction. Non-secret details (API key name, placement) are left out: the issue asks for the mode, and the first step is one Back away.
3. **Drop "(phase 1)"** with the hard-coded line.

## Plan — one slice

**Files**
- `utils/rest-api-validation.util.ts`: export `AUTH_MODE_LABELS`.
- `BasicsStep.component.tsx`: render the dropdown options from `AUTH_MODE_LABELS` (same order, same text).
- `ReviewStep.component.tsx`: `ReviewStepUIProps.authMode: AuthMode`; render `Auth: {AUTH_MODE_LABELS[authMode]}`.
- `RestApiConnectorWorkflow.component.tsx`: pass `authMode={authMode}` to `ReviewStep`.

**Tests (written first, fail on the old code)**
- `__tests__/RestApiConnectorWorkflow.test.tsx`: drive `RestApiConnectorWorkflowUI` at step 3 once per mode (none, API key, Bearer, Basic) with every credential field filled with a distinctive secret; assert the `Auth: <label>` line, that no secret string appears anywhere in the document, and that "phase 1" is gone. This covers the pure UI and the pass-through in one props-driven render.
- Existing `__tests__/BasicsStep.test.tsx` already asserts the four dropdown option names, so it pins the shared labels on that side.

**Checks:** web `npm run test:unit -- --testPathPattern 'RestApiConnector/__tests__/(RestApiConnectorWorkflow|BasicsStep)'`, `type-check`, `lint`; root `lint:release-notes`, `lint:unused`.

**Docs:** release note `release-notes/unreleased/1462-rest-review-auth-mode.md` (`kind: fix`). No Help, glossary, FAQ or troubleshooting entry describes this line.

## Smoke (manual, against your dev stack)
1. Connectors → add a REST API connector. Leave Authentication as **None**, add an endpoint, continue to Review → it reads "Auth: None" and no "(phase 1)".
2. Back to the first step, choose **API key**, fill key name and value; continue to Review → "Auth: API key"; the key value appears nowhere on the step.
3. Repeat with **Bearer token** → "Auth: Bearer token"; the token is not shown.
4. Repeat with **Basic (username + password)** → "Auth: Basic (username + password)"; neither username nor password is shown.
5. Commit the Basic connector → it is created and syncs with the credentials entered (the review change didn't alter the commit payload).

## Out of scope
- Showing non-secret auth details (key name, placement) on Review.
- The new auth mode #1343 adds; it gets its label through `AUTH_MODE_LABELS`.
