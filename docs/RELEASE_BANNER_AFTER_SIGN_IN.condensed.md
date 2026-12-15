# Update banner only after sign-in — Condensed design (#1296)

**Issue:** [EnterpriseBT/portal-ai#1296](https://github.com/EnterpriseBT/portal-ai/issues/1296) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The update banner renders from the root route, so it shows on every route, `/login` included. A signed-in user who opens `/login` gets "Version X has new release notes", linking to Help, which is behind sign-in. A deploy during a visit puts "Version X is available. Reload to see what's new." on the sign-in form too. The banner belongs in the app, after sign-in. The fix is web-only (`apps/web`).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Banner + arrival mount | `apps/web/src/routes/__root.tsx:25-36` | `useRegisterReleaseArrival(useReleaseArrival())` + `<UpdateBanner />` on every route. Here because the root never remounts (no flicker) |
| Notice state | `apps/web/src/utils/update-notice.context.tsx:69-109` | `UpdateNoticeProvider`: update-available outranks arrival; else `CLOSED` |
| Provider mount | `apps/web/src/Application.tsx:17-21` | **outside** `RouterProvider`: the provider can't read the route, so the root route has to report it (as it already reports the arrival) |
| Arrival gate | `apps/web/src/utils/release-arrival.util.ts:60-64` | gates only on Auth0 `isAuthenticated` |
| Skip link | `apps/web/src/components/SkipLinks.component.tsx:81-88` | "Skip to notifications" follows `useUpdateNotice().open` |
| Chrome-less routes | `routes/login.tsx:9-15`; `routes/not-invited.tsx:20-24`; `routes/invitations.accept.tsx:36-40` | all render `PublicLayout`. The last two are inside `<Authorized>` but have no app chrome (#881) |

## Decision — where the banner is held back, and on which routes

- **A. Move `<UpdateBanner />` into `AuthorizedLayout`/`FullScreenLayout`.** Layouts remount on navigation, which is the flicker the root comment rules out, and the provider would still report `open` to the skip links on `/login`.
- **B. Check `location.pathname` against a list in the container.** A path list drifts away from the routes it describes, and it leaves the skip link wrong, because the provider still says `open`.
- **C. Routes declare it, the root reports it, the provider closes.** Each `PublicLayout` route sets `staticData: { hideUpdateNotice: true }`. The root route reads it from `useMatches()` and registers it, as it registers the arrival. While it's registered, `UpdateNoticeProvider` reports `CLOSED`. A layout can't do this itself: `PublicLayout` is pure UI under the Component File Policy.

**Decided: C, for both notice kinds, on all three `PublicLayout` routes.** The flag sits beside the layout choice, so a new chrome-less route opts in where it's defined. One switch closes the banner and "Skip to notifications" together. Holding back `update-available` on `/login` loses nothing: signing in goes through Auth0's redirect, which loads the newest build anyway. The invitation and not-invited pages are a user's first steps, before they're in an org, which is no place to announce a release. Nothing is acknowledged while the notice is held back, so the arrival still shows on the first app page.

**Added in code review:** `AuthorizedUI` renders `PublicLayout` with a spinner on *any* `<Authorized>` route while auth loads or fails (`apps/web/src/components/Authorized.component.tsx:24-39`), so `Authorized` holds the notice too. With two reporters a flag would let the last one win, so the provider counts holds.

## Plan — one slice

**Files**
- Edit: `apps/web/src/utils/update-notice.context.tsx`: a second registrar, `useRegisterUpdateNoticeHidden(hidden: boolean)`. The provider returns `{ ...CLOSED, openNotes }` while it's registered as hidden.
- Edit: `apps/web/src/routes/__root.tsx`: `useMatches({ select })` → whether any match has `staticData.hideUpdateNotice`, passed to the registrar.
- Edit: `routes/login.tsx`, `routes/not-invited.tsx`, `routes/invitations.accept.tsx`: add `staticData: { hideUpdateNotice: true }`.
- New or edit: a `StaticDataRouteOption` augmentation (`hideUpdateNotice?: boolean`) next to the router's type registration.
- New: `release-notes/unreleased/1296-release-banner-after-sign-in.md`, `kind: fix`.

**Tests** (`npm run test:unit -- --testPathPattern '<files>'` in `apps/web`)
- `__tests__/update-notice.context.test.tsx`: while hidden, neither an available update nor an arrival opens the notice. When the hidden flag clears, the notice it held back opens. Nothing is acknowledged while hidden.
- `__tests__/SkipLinks.test.tsx`: no "Skip to notifications" while hidden.
- New guard `__tests__/public-layout-hides-update-notice.guard.test.ts`: every `routes/*.tsx` that renders `PublicLayout` declares `hideUpdateNotice: true`.
- Then web `type-check` and `lint`.

## Smoke (manual, against your dev stack)

1. Signed in, with release notes you haven't seen (`UPDATE users SET release_notes_seen_version = '0.0.0' WHERE email = '<you>'`. Not NULL: with no mark, a recent sign-up date stands in and hides the notice): open `/` and confirm the "Version X has new release notes" banner appears. Then open `/login` directly: no banner, and Tab shows no "Skip to notifications".
2. Back on `/` without dismissing: the banner is still there, so viewing `/login` didn't mark the notes seen.
3. Signed out, on `/login`, simulate a new deploy with a DevTools Local Override of `/version.json` returning `{"version":"next","release":"9.9.9"}`, because locally a Vite middleware always serves `"dev"`. Wait for the poll: no banner. Sign in: no stale "Version X is available" banner in the app, because the Auth0 redirect loaded the newest build.
4. `/not-invited` (sign in as a user with no membership) and an invitation accept link: no banner.
5. Regression check: inside the app, a deploy still shows "Version X is available" with Reload, and See what's new still opens Help → Version history.

## Out of scope

- Redirecting an already signed-in user away from `/login`. `LoginView` behaviour is a separate question.
- The marketing site (`apps/site`), which has no update banner.
