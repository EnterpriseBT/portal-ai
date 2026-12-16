# share-with-groups-and-roles — Smoke Suite

Manual smoke test for [#845](https://github.com/EnterpriseBT/portal-ai/issues/845): stations, pins and curated views can be shared with a group or a role, from the Share dialog and through the assistant. It covers the grantee search, the share list's group and role rows, the access that follows membership, delete cascades, hiding a group or role with a deny, and the stream that ends once access is lost.

**Branch under test:** `feat/845-share-with-groups-and-roles` (PR [#1366](https://github.com/EnterpriseBT/portal-ai/pull/1366)).

Run **§Preflight** once. After it, each section stands on its own unless it names an earlier one. Steps tagged `— manual` need a human; `— backend` steps check the database or the API directly; every other step can be walked by `/smoke-walk` in a browser.

Filing bugs: open an issue against `EnterpriseBT/portal-ai` with type `Bug`, linking this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/845-share-with-groups-and-roles && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`: core gained the `group`/`role` resource types, the grantee contracts and the select-option caption, and the dev servers don't rebuild core.
- [ ] `cd apps/api && npm run db:migrate && cd ../..`: applies `0154_backfill-member-group-role-read.sql` (data only; `npm run dev` seeds but doesn't migrate).
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`).
- [ ] Redis is reachable (the portal-events stream subscribes to it).

### Identities

The `e2e-fixture` org (`npm run e2e:seed --workspace @portalai/e2e`) has three identities: **owner**, **admin** and **member**. Refresh their sessions with `npm run e2e:auth:all --workspace @portalai/e2e`. The org's plan has custom RBAC on, which group and custom-role authoring needs.

- [ ] Signed in as **owner**, Settings → Access shows the Groups and Roles tabs.
- [ ] Signed in as **member**, the app loads on the dashboard.

### Fixtures (as owner)

- [ ] Settings → Access → Groups: create **"Smoke 845 Readers"** with the **member** identity in it.
- [ ] Settings → Access → Roles: create a custom role **"Smoke 845 Lead"** with no policies. In Settings → Members, give the **member** identity that role as well as `member`.
- [ ] Create a station **"Smoke 845 Station"** and attach one curated view to it (any entity; note the view's name). Pin one result from a portal on it as **"Smoke 845 Pin"**.
- [ ] Confirm the **member** identity can't open the station yet: as member, `/stations` doesn't list "Smoke 845 Station".

### Reset between runs

- [ ] As owner, open Share on the station, view and pin and revoke every share these steps added. Delete "Smoke 845 Readers", "Smoke 845 Hiders" and "Smoke 845 Lead" in Settings → Access, along with the "Smoke 845 Hide" policy from §6. Re-create them from Fixtures for a fresh run.

---

## §1 — The grantee search (Share dialog)

- [ ] As owner, open "Smoke 845 Station" → Share. The **Share with** field shows a **The team** chip and the placeholder "Search people, groups and roles".
- [ ] Type **"smoke 845"**. The list shows **Smoke 845 Readers** captioned **Group** and **Smoke 845 Lead** captioned **Role**.
- [ ] Clear the text and type part of the **member** identity's email. The member is listed, captioned **Member**.
- [ ] Type **"team"**. **The team**, captioned **Everyone**, is first.
- [ ] Type **"zzzz-no-match"**. The list says **No one matches**.
- [ ] Remove the chip (its ✕, or Backspace on it). **Share** reads as unavailable and its tooltip says **"Choose who to share with"**; clicking it shares nothing.

## §2 — Share with a group

- [ ] Still on the station's Share dialog: pick **Smoke 845 Readers**, Access **Read**. The **Also share attached views** list shows the attached view, checked. Click **Share**.
- [ ] A **Shared with 1 view** toast appears, and **Shared with** lists **Smoke 845 Readers** captioned **Group**, with a `read` chip.
- [ ] Open the attached view's Share dialog (Views → the view → Share). **Smoke 845 Readers** is listed there too at `read`.
- [ ] As **member**: `/stations` now lists "Smoke 845 Station", and the attached view opens from `/views`.
- [ ] As **member**, on the station page: there's no **Edit** or **Delete** action (read only, no more than the share gave).
- [ ] `— backend` In `db:studio` → `permission_grants`: rows with `principal_type = group`, `principal_id` = the group's id, `resource_id` = the station, and the same for the view, each with `verb = read`.

## §3 — Share with a role, at read-write

- [ ] As owner, open **Smoke 845 Pin** → Share. Pick **Smoke 845 Lead**, Access **Read & write**, then **Share**.
- [ ] **Shared with** lists **Smoke 845 Lead** captioned **Role**, with a `read-write` chip.
- [ ] As **member**: the pin opens from its page, and it offers **Rename** (write) but not **Delete** (read-write never conveys delete).

## §4 — Access follows membership

- [ ] As owner, Settings → Access → Groups → **Smoke 845 Readers** → remove the **member** identity and save.
- [ ] As **member**, reload `/stations`: "Smoke 845 Station" is gone. Opening its URL directly shows the not-found page.
- [ ] As owner, add the **member** back to the group. As **member**, reload: the station is listed again.
- [ ] As owner, Settings → Members: remove **Smoke 845 Lead** from the member's roles. As **member**, reloading the pin's URL shows not-found.
- [ ] As owner, give the role back so §5 can use it.
- [ ] As **member**, with the station page open (any open portal on it keeps its events stream), have owner remove the member from the group again. Within about 100 seconds (every 4th 25-second heartbeat), the stream ends: in DevTools → Network, the `/api/sse/portals/<id>/events` request shows an `access-revoked` event and closes, and it doesn't reconnect. `— manual` (needs DevTools and a timed wait). Add the member back afterwards.

## §5 — Revoke and delete

- [ ] As owner, on the station's Share dialog, click **Revoke share for Smoke 845 Readers**. A **Share revoked** toast appears and the row is gone. As **member**, the station is no longer listed (the view share from §2 stays until revoked on the view).
- [ ] As owner, share the station with **Smoke 845 Readers** again. Then Settings → Access → Groups → delete **Smoke 845 Readers**.
- [ ] Reopen the station's Share dialog: no **Smoke 845 Readers** row and no **Removed group** row. The view's Share dialog has no row for it either.
- [ ] `— backend` In `db:studio` → `permission_grants`: no row has the deleted group's id as `principal_id`. In `audit_log`, the `group.delete` entry's `metadata` has `grantsRemoved` ≥ 2.
- [ ] Re-create **Smoke 845 Readers** with the member in it (Fixtures) before §6.

## §6 — Hiding a group or role with a deny

- [ ] As owner, Settings → Access → Policies: create a policy **"Smoke 845 Hide"** with one statement: **Deny**, **read**, **group**, object **Smoke 845 Readers** (the object picker finds it by name). System roles can't take policies, so in Settings → Access → Groups create a group **"Smoke 845 Hiders"** with the **member** and **admin** identities in it and attach **Smoke 845 Hide** to it.
- [ ] As **member**, create a station of your own and open its Share dialog. Typing **"smoke 845"** lists **Smoke 845 Lead** but not **Smoke 845 Readers**.
- [ ] As **member**, Settings → Members: the member row's groups no longer show **Smoke 845 Readers**.
- [ ] As owner, share "Smoke 845 Station" with **Smoke 845 Readers**. As **admin** (who can share anything, but is now denied reading the group), open the station's Share dialog: the row reads **Hidden group**, captioned **Group**, and **Revoke share for Hidden group** removes it.
- [ ] As **admin**, Settings → Access → Groups doesn't list **Smoke 845 Readers**, and its URL `/api/groups/<id>` answers 404. `— backend` for the API half.
- [ ] `— backend` As **member**, `POST /api/grants` on your own station with `{ "grantee": { "type": "group", "groupId": "<Smoke 845 Readers id>" }, "access": "read", "resourceType": "station", "resourceId": "<your station>" }` answers **404 `RBAC_GRANTEE_NOT_FOUND`**, the same as for a made-up group id. (Walk in-page with the auth0spajs token.)
- [ ] As owner, delete the **Smoke 845 Hiders** group, then the **Smoke 845 Hide** policy. As **member**, the Share dialog finds **Smoke 845 Readers** again.

## §7 — The assistant

- [ ] As owner, on a station with the **view_management** toolpack, open a portal and prompt: **"Share the view <attached view name> with the Smoke 845 Readers group, read only."**
- [ ] The tool steps show **share_grantee_search** then **curated_view_share**, and the change card reads **Shared curated view <name> with group Smoke 845 Readers** (not "member").
- [ ] Prompt: **"Now share it with the team."** The card reads **… with the team**.
- [ ] Prompt: **"Share Smoke 845 Station with the Smoke 845 Lead role, read and write."** (needs **rbac_management**). The card names **role Smoke 845 Lead**.

## §8 — Upgrade backfill

- [ ] `— backend` For an org that existed before this branch, `permission_statements` holds `sysstmt:<org>:MemberAccess:allow:read:group:none` and `…:role:none` rows (`effect = allow`, `verb = read`) after `db:migrate`. Running `db:migrate` again adds nothing.

## §9 — Error and edge cases

- [ ] As owner, open Share with the API stopped (`Ctrl-C` the API only) and type in **Share with**. The field shows **"Couldn't search people, groups and roles. Try again."** Restart the API. `— manual`
- [ ] As **member**, try to share a station they can only read: there's no **Share** action on it (sharing never exceeds the sharer's own `share` capability).
- [ ] As owner, give the member a group share at **read** on a station, and a direct share at **read-write**. The member can edit; revoking the direct share leaves them read only.

---

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / group / role / station / grant ids):
