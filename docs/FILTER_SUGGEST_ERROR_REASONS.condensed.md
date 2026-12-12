# Filter suggester says what went wrong — Condensed design (#1280)

**Issue:** [EnterpriseBT/portal-ai#1280](https://github.com/EnterpriseBT/portal-ai/issues/1280) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc). Child of epic #1175; branches from and merges into `epic/ai-model-control`.

**Why.** A view's **Suggest** (SQL filter) answered every model failure with "the suggestion service didn't respond". On an install's own Ollama model the model *did* answer, in the wrong shape, so an operator looked for an unreachable service. The same collapse hid the epic's own failures: an organization's own provider account refusing the call (#1181) lost its pointer to Settings → AI models. Only `apps/api` changes.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Suggest route → service | `apps/api/src/services/curated-view-filter-sql.service.ts` (`ask`) | mapped any `FilterSqlSuggestError` to the one "didn't respond" sentence |
| Suggester | `apps/api/src/services/curated-view-filter-suggest.ai.ts` | wraps the model call's `AiCallError` as `cause` (timeout, invalid output, provider error, the org account's refusals); its own schema check throws with no cause |
| Fixed copy | `apps/api/src/services/ai.service.ts` `AI_CALL_ERROR_MESSAGES`, `AiCallError.message` | user-safe sentences, the provider's text never in them (#1172) |
| Precedent | `apps/api/src/routes/connector-instance.router.ts` (JSONata suggest) | already returns `error.cause.message`, else `invalid_output`, with `details.reason` |
| Help | `packages/core/src/content/troubleshooting.util.ts` | already has entries for each of those sentences, incl. "suggest filter failed" |

## Decision — the message

Options: a sentence per `FilterSqlSuggestError.reason` written in the service, or the AI service's own fixed copy. The fixed copy is chosen: it is what every other AI feature shows, Help already explains each sentence, and it carries the org-account messages (#1181) that a three-way reason can't. The 502 keeps its code and gains `details.reason`, like the JSONata suggester: "Couldn't suggest a filter. ‹fixed copy› You can still write the filter by hand." A refused revision keeps its validation message.

## Plan — 1 slice

**Files:** `curated-view-filter-sql.service.ts` (the mapping); `release-notes/unreleased/1280-filter-suggest-error-reasons.md` (`kind: fix`). No help change: `troubleshooting.util.ts` already matches each sentence.

**Tests:** `apps/api/src/__tests__/__integration__/routes/curated-view.router.integration.test.ts`: a wrong-shaped answer shows `invalid_output`'s copy and no "didn't respond"; a timeout shows `timeout`'s; a provider failure shows `provider_error`'s and none of the provider's text.

## Smoke (manual, against your dev stack)

1. On an org whose plan has SQL view filters, set the view filter suggester to a model that answers in the wrong shape (the #1223 Ollama setup with `structuredOutput: json`) — manual.
2. Views → a view's editor → SQL → **Suggest** with "people over thirty". The alert reads "Couldn't suggest a filter. The AI model returned a response that couldn't be used. Try again. You can still write the filter by hand. (CURATED_VIEW_FILTER_SUGGEST_FAILED)", never "didn't respond".
3. With a working model, **Suggest** still fills in a filter.

## Out of scope

- Making the Ollama model answer in the right shape (`structuredOutput: native` already does, #1223).
