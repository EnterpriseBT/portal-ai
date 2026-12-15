# REPEATED_SOURCE_IDS — Adversarial Review

Adversarial probes for [#1308](https://github.com/EnterpriseBT/portal-ai/issues/1308). A REST API sync counts rows whose ID repeated within the run in their own `repeated` bucket, and reports them per endpoint (`repeatedSourceIds`). The sync panel and Job detail render them. **Branch under test:** `fix/1308-repeated-source-ids` (PR [#1331](https://github.com/EnterpriseBT/portal-ai/pull/1331)).

The change's surfaces:
- the sync writer's classification, which reads each stored row's `syncedAt` and `updated`;
- the job result's new fields;
- two new renderers of user- and upstream-controlled strings: the endpoint label and the ID field name;
- Job detail parsing a stored result.

Probes target those. Untagged probes are browser-walkable. `— backend` probes are DB or API checks outside a browser walk. `— manual` needs a human.

## Preflight

### Environment

- [ ] `git checkout fix/1308-repeated-source-ids && npm install && npm run build -w @portalai/core && npm run dev` (web :3000, API :3001). No migration.
- [ ] Playwright MCP available. The `owner` and `member` e2e storage states are present (`npm run --workspace @portalai/e2e e2e:auth:all`).

### The hostile stub API

This is like the smoke stub, but with more modes. It runs on **:4309**, so it can run beside the smoke stub. Save it as `/tmp/adversarial-stub.cjs` and run `node /tmp/adversarial-stub.cjs`. Page 1 is always 1,000 rows (one write batch) unless the mode says otherwise. `/mode/<m>` switches mode and resets the hit count.

```js
const http = require("http");
let mode = "repeat"; let hits = 0;
const HOSTILE = '<img src=x onerror="document.title=\'pwned\'">';
const send = (res, s, b, h = {}) => { res.writeHead(s, { "content-type": "application/json", ...h }); res.end(JSON.stringify(b)); };
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/mode/")) { mode = u.pathname.slice(6); hits = 0; return res.end(mode); }
  const p2 = u.searchParams.get("cursor") === "p2";
  const page1 = (f) => Array.from({ length: 1000 }, (_, i) => f(i));
  switch (mode) {
    case "same":      // every row shares one id
      return send(res, 200, p2 ? { items: [{ id: "x", v: 1000 }], next: null } : { items: page1((i) => ({ id: "x", v: i })), next: "p2" });
    case "blank":     // empty, null and missing ids: never repeats
      return send(res, 200, { items: [{ id: "", v: 1 }, { id: "", v: 2 }, { id: null, v: 3 }, { v: 4 }, { v: 5 }], next: null });
    case "mixed-type": // 1 and "1" stringify to the same id
      return send(res, 200, { items: [{ id: 1, v: "number" }, { id: "1", v: "string" }, { id: 2, v: "two" }], next: null });
    case "hostile":   // the ID field's name is markup
      return send(res, 200, { items: [{ [HOSTILE]: "a", v: 1 }, { [HOSTILE]: "a", v: 2 }], next: null });
    case "throttle-once": // page 2's first request is a 429 with a 60 s Retry-After: a delayed job retry
      if (p2 && ++hits === 1) return send(res, 429, { error: "slow down" }, { "retry-after": "60" });
      // falls through to repeat
    default:          // repeat: page 2 repeats r0, r1 (later batch) and r1000 twice (same batch)
      return send(res, 200, p2
        ? { items: [{ id: "r0", v: "late" }, { id: "r1", v: "early" }, { id: "r1000", v: "dup" }, { id: "r1000", v: "dup" }], next: null }
        : { items: page1((i) => ({ id: `r${i}`, v: "early" })), next: "p2" });
  }
}).listen(4309, () => console.log("adversarial stub on :4309"));
```

### Fixtures

Each probe creates its own connector, named **"ADV 1308 <probe>"**, so earlier probes can't skew its counts. Create it through the new-connector workflow, or through `POST /api/connector-instances` + `/api-endpoints` in-page. It uses:
- Base URL `http://localhost:4309`, auth None;
- one endpoint: label **Items**, a key of its own (`adv_<probe>`, e.g. `adv_same`; entity keys are unique within an org, so a second `items` is refused with `409 CONNECTOR_ENTITY_KEY_CONFLICT`), path `/items`, records path `items`, ID field `id` (unless the probe says otherwise);
- Pagination **Cursor**: parameter `cursor` in the query, response path `next`.

For probes whose mode returns a single page, `next: null` ends the run after page 1.

### Reset between runs

- [ ] Delete every **ADV 1308 …** connector. Restore any job row a `— backend` probe edited, or delete it.

---

## §1 — Boundary & limit inputs

- [ ] **Every row shares one ID.** Set mode `same`, then sync a fresh connector. Expected SAFE:
  - the panel reads "Sync complete: 1 added, 0 updated, 0 unchanged, 0 removed, 1000 repeated";
  - the note says "Items: 1,000 of 1,001 rows fetched shared an ID (id) with another row in this sync, so 1 record was kept, the last row for each ID." with a singular "record was";
  - the entity holds 1 record, with `v` = **1000** (the last row);
  - the counts sum to 1,001.
- [ ] **Empty, null and missing IDs.** Set mode `blank`, then sync a fresh connector. Expected SAFE: 5 added, **no** "repeated" clause and **no** note. An empty or absent ID gets its own synthetic ID, so five rows are five records and nothing merges silently.

## §2 — Malformed & injection input

- [ ] **Markup as the ID field name.** Set mode `hostile`, and create the endpoint with ID field `<img src=x onerror="document.title='pwned'">` and label `<b>Items</b>`. Sync. Expected SAFE:
  - the panel note shows the label and ID field as **literal text** (`<b>Items</b>: 1 of 2 rows fetched shared an ID (<img src=x …>)…`);
  - `document.title` is never `pwned`;
  - no `<img>` or `<b>` element is created inside the alert.
- [ ] **The same result in Job detail.** Open that job. Expected SAFE: the "Sync summary" and the raw "Result" JSON both show the strings as text, and `document.title` is unchanged.
- [ ] **A malformed stored result** — backend. Set a completed sync job's `result` to each of these in turn with `psql`:
  - `repeatedSourceIds: []`;
  - `[{ "idField": "id", "repeated": "3", "fetched": 4, "entityLabel": "x", "connectorEntityId": "<uuid>" }]` (a string count);
  - `[{ "repeated": 0, … }]`;
  - `recordCounts.repeated: -1`.

  Then open each one in Job detail. Expected SAFE: the page renders with **no** "Sync summary" (the schema rejects it) and no error boundary, and the raw Result still shows.

## §3 — Concurrency & races

- [ ] **A job retry is not a repeat.** Set mode `throttle-once`, then sync a fresh connector. Page 2's first request gets a 429 with a 60 s Retry-After, so the sync waits and runs again as attempt 2. Attempt 1 already wrote page 1 with its own sync time. Expected SAFE: the completed job reads "1 added, 1 updated, 999 unchanged, 0 removed, 3 repeated". Attempt 1's page-1 rows count as unchanged, **not** repeated: the repeats are only page 2's three. `r0` changes on page 2, so it moves from unchanged to updated, and the surviving `r1000` is new. The counts add up to 1,004. Job detail shows attempt **2**, and the entity holds 1,001 records with `r0` = late.
- [ ] **Double-click Sync now.** Click Sync now twice quickly on one connector. Expected SAFE: one sync job runs, and the second click is refused or reuses the first. The finished counts equal a single run's: no doubled `repeated`, and no run counts the other's rows as repeats.
- [ ] **A stall re-delivery mid-run — manual.** Kill the API process (`kill -9` on the node pid) while a `repeat`-mode sync is on page 2, then restart it. Expected SAFE: the re-delivered run uses a new sync time, so rows the dead pass wrote count as updated or unchanged, never as repeated. The final counts add up to 1,004. This is manual because the timing can't be forced from the browser.

## §4 — Auth & permission boundaries

- [ ] **A member reads someone else's sync job.** As **owner**, run a `repeat`-mode sync. Switch to the **member** identity and open that job's URL. Expected SAFE: the job row loads with its result redacted (`result: null`), with no "Sync summary" and no `repeatedSourceIds` in the page or the network response (`GET /api/jobs/:id`). The endpoint label and ID field don't leak to a reader who isn't the job's creator.
- [ ] **A member triggers a sync** — backend. As **member**, `POST` the connector's sync route in-page. Expected SAFE: `404 CONNECTOR_INSTANCE_NOT_FOUND` (the member can't read the instance, and an unreadable object answers 404, never 403), and no job is created.

## §5 — Multi-tenant isolation

- [ ] **The same upstream IDs in two entities.** Create two connectors, **ADV 1308 A** and **ADV 1308 B**, both on mode `repeat`. Sync A, then sync B. Expected SAFE: B reads "1001 added, 0 updated, 0 unchanged, 0 removed, 3 repeated", the same as a first sync. A's stored rows, which carry the same source IDs, are never treated as B's (the lookup is scoped to the endpoint's own entity).
- [ ] **The same upstream IDs in another org** — backend. In a second org (any other local org), create the same connector and sync. Expected SAFE: created 1001, repeated 3. The query joins nothing across `organization_id`: `findBySourceIdsForSync` filters on the endpoint's `connectorEntityId` alone, and that entity belongs to the caller's org.

## §6 — State & lifecycle abuse

A user can't delete or edit a record of an API connector: the records routes answer `422 CONNECTOR_INSTANCE_WRITE_DISABLED`, since the connector is read-only. These two probes set up their state in the database instead. A tombstoned record is also what a sync's own reap leaves when a row disappears upstream and later comes back.

- [ ] **A tombstoned record reappears** — backend. After a `repeat`-mode sync, tombstone record `r5` with `psql` (`UPDATE entity_records SET deleted = <now ms>, deleted_by = created_by WHERE connector_entity_id = '<entity>' AND source_id = 'r5'`), then sync again. Expected SAFE:
  - the sync completes, with no 500 and no unique-index error;
  - `r5` is recreated and counts **added**, not repeated: a tombstoned row is excluded from the lookup;
  - the counts still add up to 1,004.
- [ ] **An edited record** — backend. After a sync, change record `r2`'s `data`, `checksum` and `updated` (a time before the next run) with `psql`, then sync in `repeat` mode. Expected SAFE: `r2` counts **updated**: the edit's `updated` time is before the run. It doesn't count as repeated, and doesn't shift a count from unchanged.
- [ ] **A result from before the change.** Already walked in the smoke doc (§8), so it isn't repeated here.

## §7 — Misuse sequences

- [ ] **The wrong ID field.** Create a `repeat`-mode connector with ID field `v`, which holds only "early", "late" and "dup". Sync. Expected SAFE:
  - the panel warns "Items: 1,001 of 1,004 rows fetched shared an ID (v)… so 3 records were kept…";
  - the entity holds 3 records;
  - the merge is reported, never silent. This is the bug #1308 fixes.
- [ ] **Numbers and strings that read the same.** Set mode `mixed-type`, then sync a fresh connector. Expected SAFE: `1` and `"1"` merge (an ID is compared as text). The panel reads "2 added, … 1 repeated" and the note names the ID field. The stored `1` record holds `v` = "string" (the last row). The merge is visible, not silent.
- [ ] **Following the fix.** Take the wrong-ID-field connector above. Set the ID field to empty through the API (`PATCH …/api-endpoints/:entityId` with `config.idField: null`; the UI can't edit an endpoint), then sync. Expected SAFE:
  - 1,004 added and 3 removed, with no repeated clause or note;
  - the guidance's suggested path leaves nothing merged.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org / connector instance / job / entity ids):
