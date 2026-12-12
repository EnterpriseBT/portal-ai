# No remote profile pictures — Condensed design (#1282)

**Issue:** [EnterpriseBT/portal-ai#1282](https://github.com/EnterpriseBT/portal-ai/issues/1282) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc). Off `main`: it doesn't depend on epic #1175.

**Why.** The web app draws the signed-in user's picture from the URL their identity provider supplies. For an Auth0 email sign-up that URL is Gravatar's (`s.gravatar.com/avatar/<email hash>`, redirecting through `i2.wp.com` to `cdn.auth0.com`), and for a Google sign-in it's `lh3.googleusercontent.com`. So every signed-in browser sends a hash of the user's email, their IP address and user agent to Gravatar and WordPress.com (Automattic), or to Google, on every page. None of these is in `SUBPROCESSORS` or the security review's browser rows, and the existing egress guard can't see it, because the host comes from the identity token rather than the app's source. The fix: the app never loads a profile picture; it draws the user's initials. Package: web only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Header avatar | `apps/web/src/components/HeaderMenu.component.tsx:76,116` | `<Avatar src={user?.picture}>`, Person icon when absent; the Auth0 SDK's `user.picture` |
| Settings profile | `apps/web/src/views/Settings.view.tsx:254-266` | `<Avatar src={profile.picture}>` from `GET /api/profile` |
| Stored copy | `apps/api/src/db/schema/users.table.ts:23`, `metadata.middleware.ts:81,122` | `users.picture`, synced from the IdP profile; the API never fetches it |
| Browser egress record | `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1 browser rows, baseline "Network egress" | Auth0, Google Picker, basemaps; no picture host, correctly once this ships |

## Decision — what the avatar shows

- **Keep pictures, proxy them through the API.** The API would fetch and cache each picture, so only the server contacts Gravatar or Google. Still a call per user to a host no one listed, plus storage, cache invalidation and an SSRF-shaped fetch of an IdP-supplied URL. Too much for an avatar.
- **Keep pictures for some providers.** A per-host allow-list (Google's, not Gravatar's) keeps the leak for the allowed ones, and a residency install's IdP could point anywhere.
- **Initials, never a picture (chosen).** The same for every identity provider, so the avatar looks consistent however someone signed in. It draws the initials of the user's name (first and last word: "Ada Lovelace" → "AL"), falling back to the email's first letter, then the existing Person icon. No request leaves for it in any install. It's what most users see already: Auth0's default "picture" is a rendered image of their initials. The user-visible change: someone who signed in with Google stops seeing their Google photo.

`users.picture` and the profile's `picture` stay (identity data the API already holds; dropping them is a separate expand/contract with no privacy gain). A guard stops a picture URL coming back: web source may not read `.picture` outside the Auth0 user type.

## Plan — 1 slice

**Files**
- `apps/web/src/utils/user-initials.util.ts` (new): `userInitials(name?, email?)` → up to two uppercase letters, or `null`.
- `apps/web/src/components/UserAvatar.component.tsx` (new, pure UI): `UserAvatarUI({ name, email, size })`, initials or the Person icon, never a `src`; decorative where the name sits beside it.
- `HeaderMenu.component.tsx`: `image` prop → `name`/`email`, renders `UserAvatarUI`. `Settings.view.tsx`: the profile avatar renders `UserAvatarUI`.
- `packages/core/src/ui/ThemeProvider.tsx` (`a11yComponents`): an avatar without a picture takes `primary.main` with `primary.contrastText` (7.2:1 in light), since MUI's default grey read at about 2:1, under the 4.5:1 its initials need (found in the smoke walk); `theme-contrast.test.ts` holds it in both themes.
- `apps/web/src/__tests__/profile-picture.guard.test.ts` (new): fails on `.picture` in `apps/web/src` outside `Auth.provider.tsx`'s type.
- `release-notes/unreleased/1282-profile-initials.md` (`kind: fix`).

**Tests** (`npm run test:unit` with `--testPathPattern`): `user-initials.util.test.ts` (one word, many words, extra spaces, non-Latin, email fallback, nothing → null), `UserAvatar.test.tsx` (initials, icon fallback, no `img`, axe), `HeaderMenu.test.tsx` updated, the new guard, `subprocessor-browser-egress.guard.test.ts` still green.

## Smoke (manual, against your dev stack)

1. Sign in (Auth0 email user). The header avatar shows your initials.
2. Settings → Profile shows the same initials at the larger size.
3. Network panel on both pages: no request to `gravatar.com`, `wp.com`, `cdn.auth0.com/avatars` or `googleusercontent.com`.
4. A user with no name shows the email's first letter. — manual (needs a nameless account)

## Out of scope

- Dropping `users.picture` from the API and database.
- A picture the user uploads in Settings → Profile, stored and served by the app (decided 2026-12-12 as the way pictures come back): initials stay the default for everyone, whatever their identity provider, and an uploaded picture would replace them. Its own ticket.
