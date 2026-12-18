# PIN_RUNS_AS — Adversarial Review

Adversarial probes for [#1248](https://github.com/EnterpriseBT/portal-ai/issues/1248): a pin's data runs with its creator's, a group's or each viewer's access, chosen through `PUT /api/portal-results/:id/definer` (with a preview), each viewer's source choice (`/viewer-sources`), and the share dialog's exposure count (`/exposure`). **Branch under test:** `feat/1248-pin-runs-as` (PR [#1396](https://github.com/EnterpriseBT/portal-ai/pull/1396)).

The change moves *whose access reads the data* off the reader, so most probes try to read more than the reader can (a group they're not in, a view they can't read, another reader's result) or to leave a pin in a state that leaks or wedges. Untagged probes are browser-drivable; `— backend` probes are API or DB calls (run them in-page with the session's token, relative `/api/...` URLs); `— manual` needs a human.

## Preflight

### Environment

- [ ] `git checkout feat/1248-pin-runs-as && git pull --ff-only && npm install && npm run build --workspace @portalai/core`
- [ ] `cd apps/api && npm run db:migrate && cd ../..` (0156, 0157), then `npm run dev` (web :3000, API :3001)
- [ ] `npm run --workspace @portalai/e2e e2e:auth:all` (owner, admin, member)
- [ ] Locally, groups need custom RBAC on the org's tier: `update tiers set custom_rbac = true where slug = 'standard'` (turn it back off at the end)

### Fixtures

The smoke doc's fixtures (`docs/PIN_RUNS_AS.smoke.md` → Fixtures), labelled `smoke-1248`: the **Customers** CSV (400 rows), the **West** and **All** views on the Playground station, **West reps** (owner; read on the All view), **All readers** (member; read on the All view), the member's direct read on West, and the owner's **Region pin** over the All view shared Read with the member. Also:

- **Big pin**: as the owner, pin a result over 100 rows ("SELECT c_region, c_segment FROM smoke_1248_all") so its data rides a query handle; share it Read with the member.
- A **second org** the owner belongs to (or any other org's ids from `db:studio`): one of its pins, groups and views, for §5.

### Reset between runs

- [ ] Set every pin back to **Mine**; recreate any group or grant a probe deleted.
- [ ] Clean-up at the end: delete the `smoke-1248` pins, groups, policies, views and connector; turn custom RBAC back off.

## §1 — Boundary & limit inputs

- [ ] As the member on **Big pin** (each viewer), `PUT /api/portal-results/<id>/viewer-sources/not_a_source` with `{"curatedViewId":"<West view id>"}`: refused (`404`/`422`), no `pin_viewer_sources` row written — backend
- [ ] The same PUT on the real key with `{"curatedViewId":""}`, and with a view id of an entity the pin doesn't read: `400 PORTAL_RESULT_VIEWER_SOURCE_INVALID_PAYLOAD` / `422 PORTAL_RESULT_SOURCE_INVALID`; the previous choice stands — backend
- [ ] A pin whose SQL also reads the session catalogue (pin a result of `SELECT table_name FROM _meta_tables` joined or unioned with a view), switched to **Each viewer**: the switch succeeds, `pin_viewer_sources` records no `_meta_` key, and the viewer-sources list shows only the real views — backend
- [ ] `GET /api/portal-results/<Region pin>/exposure` past the per-org widget-refresh window (≈120 calls a minute), and `POST …/definer/preview` likewise: `429 VIZ_REFRESH_RATE_LIMITED`, and other pages' widgets still refresh after the window — backend

## §2 — Malformed & injection input

- [ ] `PUT …/definer` with `{"type":"user","userId":"<member's id>"}` (trying to run the pin as someone else): `400 PORTAL_RESULT_DEFINER_INVALID_PAYLOAD` naming the unknown key; the definer is unchanged and no `pin.definer.change` audit row is written — backend
- [ ] `PUT …/definer` with `{"type":"group"}` (no id), `{"type":"group","groupId":""}`, `{"type":"admin"}`, and a form-encoded body: `400` / `415`, never a 500, nothing written — backend
- [ ] `PUT …/definer` with `{"type":"group","groupId":"<id>' OR '1'='1"}`: treated as an unknown group (`404 GROUP_NOT_FOUND` or `403 …NOT_GROUP_MEMBER`), no SQL error surfaces — backend
- [ ] Name a group `"); DROP TABLE x; --` / `<img src=x onerror=alert(1)>` and publish a pin as it: the chip, the card, the review step and the Share line render the name as text; nothing executes

## §3 — Concurrency & races

- [ ] Open the Data access dialog in two tabs as the owner. In tab A publish as **West reps**; in tab B (still showing "Current: Yours") choose **Each viewer → Review → Confirm**: the last write wins cleanly, the page shows that access after a refresh, and the audit log holds both changes with consistent `from`/`to` — manual
- [ ] Publish **Region pin** as a group while that group is being deleted (fire `PUT …/definer` and `DELETE /api/groups/<id>` together, ten times): every run ends with either the change refused (`404`) or the pin showing "A deleted group (no data)"; never a pin running as a live-looking but deleted group, never a 500 — backend
- [ ] Double-click **Confirm** in the review step: one `PUT …/definer`, one audit row

## §4 — Auth & permission boundaries

- [ ] As the member (Read share on **Region pin**), call `PUT …/definer` for each type and `POST …/definer/preview`: `403 PERMISSION_DENIED` naming "change whose access this pinned result runs with"; the preview reveals no rows from another access — backend
- [ ] As the member, `GET /api/portal-results/<Region pin>/exposure`: refused (`403`, it needs `share`); no counts leak — backend
- [ ] As the owner, publish **Region pin** as **All readers** (not a member): `403 PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER` — backend
- [ ] As the member, publish their own West pin as a group that reads the **All** view (add a group the member is in with read on All, and pin over a view both read): if the group reads any view the member can't, `403 PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER` names it, so a deny on the publisher can't be bypassed by publishing as their group — backend
- [ ] `GET /api/groups/mine?search=smoke` as the member: only groups they belong to *and* can read; attach a deny `read group` policy to the member for one of them and it drops out — backend
- [ ] Grant the member **write** on **Big pin** (no `publish`): they can switch it to **Each viewer** but `PUT …/definer {"type":"user"}` and `{"type":"group",…}` are refused (`403`), so write alone can't make the pin run as them — backend
- [ ] A share never grants `publish`: share a pin with **Read-write**, then confirm the grantee's pin payload has `capabilities.publish: false` and no Data access choice beyond Each viewer
- [ ] Owner's **Big pin** query handle (each viewer), requested with the member's session (`GET /api/portal-sql/handle/<owner's handle>`): `422 PORTAL_RESULT_DATA_UNAVAILABLE`, no rows — backend

## §5 — Multi-tenant isolation

- [ ] `PUT …/definer {"type":"group","groupId":"<a group in another org>"}` on **Region pin**: `404 GROUP_NOT_FOUND` (or not-a-member), never a pin running with another org's grants — backend
- [ ] `PUT /api/portal-results/<Region pin>/viewer-sources/<key>` with a `curatedViewId` from another org: `422 PORTAL_RESULT_SOURCE_INVALID`; no row written — backend
- [ ] `GET` / `PUT …/definer`, `…/viewer-sources`, `…/exposure` on **another org's** pin id: `404` on every one, nothing about the pin revealed — backend
- [ ] In `db:studio`, set a pin's `definer_principal_id` to a group of another org (simulating corruption): the pin answers the neutral unavailable state, never the other org's data — backend

## §6 — State & lifecycle abuse

- [ ] Publish **Region pin** as **West reps**, then remove the owner from the org (or deactivate them): the pin still runs as the group for its other readers, since a group pin doesn't depend on its publisher's membership; the deactivated owner can no longer reach it — backend
- [ ] A pin running as a person who leaves the org: every reader gets the neutral "This pin's data isn't available."; nobody sees data through the departed user — backend
- [ ] Delete **West reps** while a reader has the pin open: on refetch they get the neutral notice (non-publishers) or the deleted-group notice with **Choose access** (publishers); a cached result from before the delete isn't served again
- [ ] Each viewer: the member chooses the **West** view, then their West share is revoked: the pin falls back to another readable view (All, through the group) or to "You can't read any source of this pin's data.", never the revoked view's rows
- [ ] Delete the **West** view while it's a reader's chosen source: their pin falls back (or shows no readable source); `pin_viewer_sources` doesn't keep pointing at a deleted view that still serves rows — backend
- [ ] Switch **Big pin** from Each viewer back to **Mine** and back again: the member's earlier choice is either kept or cleared consistently, and their handle from before the switch no longer pages (the execution key changed) — backend
- [ ] A text pin: `PUT …/definer` and `POST …/definer/preview` on it are refused with a 4xx (no query to run), never a 500, and no audit row is written — backend
- [ ] Org reset / org delete with viewer-source rows present: both complete, and no `pin_viewer_sources` rows survive for the org — backend

## §7 — Misuse sequences

- [ ] Publish a pin as a group, then grant that group read on more views (an admin widening the group for another reason): every reader of the pin now sees the wider data. Check the Share line and the review step said "as <group> sees it", so the widening is the group's documented behaviour, not a surprise — manual
- [ ] Share **Region pin** while it runs as **Mine**, then switch it to a group that reads more than the sharee could: the Share line, reopened, describes the group's exposure; the sharee sees the group's data. Confirm the review step's table showed exactly that before Confirm
- [ ] As the member, pick a source view in Each viewer that has fewer columns than the pin uses (create a view on Customers without `c_segment`): it isn't offered; forcing it through the PUT answers `422 PORTAL_RESULT_SOURCE_INVALID`
- [ ] Favourite a group pin on the dashboard, then delete the group: the dashboard tile shows the same notice as the pin page, and the dashboard keeps loading

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org / pin / group / view ids):
