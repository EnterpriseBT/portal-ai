# REPEATED_SOURCE_IDS — Smoke Suite

Manual smoke test for [#1308](https://github.com/EnterpriseBT/portal-ai/issues/1308). A REST API sync now counts the rows whose ID repeated within the run in their own `repeated` bucket, so the counts add up to the rows fetched. The sync summary and Job detail say how many rows were merged, name the endpoint's ID field and say how to fix it. The limit note says "fetched". What's stored doesn't change: one record per ID, with the last row's data.

**Branch under test:** `fix/1308-repeated-source-ids` (PR [#1331](https://github.com/EnterpriseBT/portal-ai/pull/1331)).

Run **§Preflight** once. Walk §1 → §4 **in order**: each sync's expected counts depend on what the one before it stored. §5 onward is independent. Steps tagged `— manual` need a human. The rest are `/smoke-walk`-eligible. Stub-mode switches are terminal or in-page `curl`/`fetch` calls.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, set the type to `Bug`, and link this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout fix/1308-repeated-source-ids && git pull --ff-only`
- [ ] `npm install && npm run build -w @portalai/core`. The result schema and Help content are new core code; there's no migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000). Then `touch apps/api/src/index.ts` so the API reloads onto the rebuilt core, and hard-reload the browser.
- [ ] The API log shows the jobs worker attached, with no Redis errors.

### The repeating stub API

A local stub serves two cursor pages. Loopback hosts on any port are allowed outside production. Page 1 holds 1,000 rows (`r0`…`r999`), exactly one write batch, so page 2's repeats of `r0` and `r1` land in a **later batch**, and its two `r1000` rows repeat **within one batch**. Save this as `/tmp/repeat-stub.cjs` and run `node /tmp/repeat-stub.cjs` in its own terminal. It must keep running for the whole walk.

```js
const http = require("http");
let mode = "repeat";
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/mode/")) { mode = u.pathname.slice(6); return res.end(mode); }
  res.setHeader("content-type", "application/json");
  if (u.searchParams.get("cursor") !== "p2") {
    const items = Array.from({ length: 1000 }, (_, i) => ({ id: `r${i}`, v: "early" }));
    return res.end(JSON.stringify({ items, next: "p2" }));
  }
  const items = mode === "clean"
    ? [{ id: "r1000", v: "dup" }]
    : [
        { id: "r0", v: "late" },
        { id: "r1", v: mode === "change" ? "changed" : "early" },
        { id: "r1000", v: "dup" },
        { id: "r1000", v: "dup" },
      ];
  res.end(JSON.stringify({ items, next: null }));
}).listen(4308, () => console.log("stub on :4308"));
```

- [ ] `curl -s localhost:4308/mode/repeat` prints `repeat`. `curl -s 'localhost:4308/items?cursor=p2'` prints four items: `r0`, `r1` and two `r1000`.

### Fixtures

- [ ] Note one **connector sync job from before this branch**: Jobs → any `Connector sync` job that ran before you checked out the branch (for example from the #1310 walk). §8 opens it. If none exists, sync any connector from `main` first.
- [ ] Create a **REST API** connector named **"SMOKE 1308 repeated ids"**:
  - Base URL `http://localhost:4308`, auth **None**.
  - One endpoint: label **Items**, key `items`, path `/items`, method GET, records path `items`, ID field `id`.
  - Pagination **Cursor**: cursor parameter `cursor` in the query, cursor response path `next`. Leave **Max pages** and **Max records** empty.
  - **Don't sync yet.** §1 is the first sync, into an empty entity.

### Reset between runs

- [ ] To re-walk from §1, delete the **SMOKE 1308 repeated ids** connector, recreate it as above and run `curl -s localhost:4308/mode/repeat`.
- [ ] Afterwards: delete the connector and stop the stub.

---

## §1 — A first sync with repeated IDs (spec: counts add up; no false updated/unchanged; warning panel)

- [ ] `curl -s localhost:4308/mode/repeat`, then click **Sync now** on the connector page.
- [ ] The sync feedback panel is a **warning** (amber), not a success (green), and reads **"Sync complete: 1001 added, 0 updated, 0 unchanged, 0 removed, 3 repeated"**. 1001 + 3 = the 1,004 rows fetched. The sync went into an empty entity, so nothing reads updated or unchanged.
- [ ] Under the count, a heading **"Rows with repeated IDs were merged"**, then exactly: **"Items: 3 of 1,004 rows fetched shared an ID (id) with another row in this sync, so 1,001 records were kept, the last row for each ID. If each row should be its own record, set an ID field whose value is different on every row, or build one in the transform."**
- [ ] The **Items** entity holds **1,001** records. The record with source id `r0` has `v` = **late**, so the last row won.
- [ ] In `npm run db:studio` → `jobs`, this sync's `result.recordCounts` is `{ created: 1001, updated: 0, unchanged: 0, deleted: 0, repeated: 3 }`, and `result.repeatedSourceIds` is one entry: `{ entityLabel: "Items", idField: "id", repeated: 3, fetched: 1004, connectorEntityId: <the Items entity id> }`.

## §2 — The same data again (spec: a re-sync's repeats are its own)

- [ ] Leave the stub in `repeat` mode and click **Sync now** again.
- [ ] The panel is a warning and reads **"Sync complete: 0 added, 1 updated, 1000 unchanged, 0 removed, 3 repeated"**. `r0` arrives as "early" on page 1 against the stored "late", so it's the one update. Nothing from §1's run counts as a repeat here.
- [ ] The note reads the same as in §1 (3 of 1,004, 1,001 kept).
- [ ] The entity still holds **1,001** records, and `r0`'s `v` is **late** again.

## §3 — A repeat changes a record the run had left unchanged (code-review fix)

- [ ] `curl -s localhost:4308/mode/change`, then **Sync now**.
- [ ] The panel reads **"Sync complete: 0 added, 2 updated, 999 unchanged, 0 removed, 3 repeated"**. Page 1 left `r1` unchanged, and page 2 changed it, so it counts as **updated**, not unchanged. With the earlier bug this read 1 updated, 1000 unchanged.
- [ ] The record with source id `r1` has `v` = **changed**. Still 1,001 records.

## §4 — A clean sync reads exactly as before (spec: clean sync unchanged)

- [ ] `curl -s localhost:4308/mode/clean`, then **Sync now**.
- [ ] The panel is a **success** (green), not a warning, and reads **"Sync complete: 0 added, 2 updated, 999 unchanged, 0 removed"**: no "repeated" clause and no "Rows with repeated IDs were merged" note.
- [ ] In `db:studio` → `jobs`, this result has `recordCounts.repeated: 0` and no `repeatedSourceIds` key.

## §5 — Job detail shows a Sync summary (spec: Job detail)

- [ ] From **Jobs**, open the §1 sync job (the one with 1001 added).
- [ ] A **"Sync summary"** section sits **above** the **"Result"** section and shows the §1 heading and sentence word for word.
- [ ] The **Result** section still shows the raw JSON, including `repeatedSourceIds`.
- [ ] Open the §4 (clean) sync job: there's **no** "Sync summary" section, and the Result is shown as before.
- [ ] Open any job that isn't a connector sync (an import or a revalidation): no "Sync summary".

## §6 — The limit note says "fetched" (spec: limit note)

- [ ] Edit the connector's **Items** endpoint: set **Max pages** to `1`, then save. `curl -s localhost:4308/mode/repeat`, then **Sync now**.
- [ ] The panel's limit note reads **"Items: stopped at the 1-page limit, 1,000 records fetched."**. It says "fetched", where it used to say "imported".
- [ ] Open that job in Job detail: its **Sync summary** shows the same limit sentence.
- [ ] Clear **Max pages** again afterwards.

## §7 — Help and helper text (spec: Help, ID field copy)

- [ ] **Help** → search **"duplicate ids"**: the troubleshooting entry **"An API sync keeps fewer records than it fetched"** appears, with the cause naming the ID field and the fix "Set an ID field whose value is different on every row, or build one in the transform…".
- [ ] Search **"rows merged"**: the same entry appears.
- [ ] Open the FAQ **"What happens when I sync an entity?"**. It includes "Rows that share an ID are merged into one record, and the sync summary says how many."
- [ ] Open the connector's endpoint form (edit the **Items** endpoint, or the new-connector workflow's endpoint step). The **ID field** helper text reads **"A field whose value is different on every row, e.g. id. Leave empty for full replacement on each sync"**.

## §8 — Results stored before this change (spec: old results still parse)

- [ ] Open the pre-branch connector sync job noted in Preflight. Job detail loads with no error. It shows its Result as before. It shows no "Sync summary", unless it had hit a page limit, in which case the summary shows that limit sentence.
- [ ] That connector's page renders without error.

## §9 — Error & edge cases

- [ ] **Visual check — manual.** In both the light and dark themes, the §1 warning panel's heading and sentence are legible, and the note sits under the count sentence without shifting the page layout.
- [ ] **Screen reader — manual.** With VoiceOver/NVDA, finishing the §1 sync announces the count sentence. The note is reachable as text under it.
- [ ] Remove the endpoint's **ID field** (leave it empty: full replacement) and **Sync now** in `repeat` mode. Nothing counts as repeated: the panel reads **"Sync complete: 1004 added, 0 updated, 0 unchanged, 1001 removed"** and shows no repeated-ID note. Every row is its own record, and the 1,001 records from the last ID-keyed sync are replaced, so the entity holds **1,004** records.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>, confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / connector instance / job / entity ids):
