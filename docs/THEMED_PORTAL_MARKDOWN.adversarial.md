# themed-portal-markdown — Adversarial Review

Adversarial probes for [#1138](https://github.com/EnterpriseBT/portal-ai/issues/1138): portal answers, text pins and glossary definitions render agent-written markdown through core's themed `Markdown` (react-markdown + GFM, raw HTML off, custom element map, web syntax highlighting). **Branch under test:** `feat/1138-themed-portal-markdown` (PR [#1155](https://github.com/EnterpriseBT/portal-ai/pull/1155)).

The input is markdown that an agent (or a prompt-injected document it read) writes and a viewer renders, so the threat model is **hostile markdown**. It could execute script, make the browser fetch something, spoof or hijack navigation, clobber page ids, break the page's layout, landmarks or heading outline, or crash the render. The change adds no route, permission, tenancy or write path.

**Two harnesses.** Probes that need web's highlighter or the portal page are sent as agent prompts asking for markdown **verbatim**, which costs agent turns (the standard tier allows 9 per org per day, so batch them as written). Everything else is pasted into the **`source` control** of Storybook's `Components/Markdown → All Elements` story (core Storybook :7006, Controls panel), which costs nothing and renders the same `Markdown`.

## Preflight

### Environment
- [ ] `git checkout feat/1138-themed-portal-markdown && git pull --ff-only && npm install && npm run build`, then restart the API dev server. There is no migration.
- [ ] `npm run dev` (web :3000, API :3001) and `npm run storybook --workspace @portalai/core` (:7006)
- [ ] Playwright MCP available; the e2e `storageState` is fresh

### Fixtures
- [ ] `e2e-fixture` org, with a portal open on the **Playground** station
- [ ] Dev tools: console + network panel open (each probe below says what must *not* appear there)

### Reset between runs
- [ ] Delete the probe portal(s) and any pin afterwards. Storybook needs no reset (reload the story).

## §1 — Boundary & limit inputs
- [ ] Storybook `source`: a heading at every depth, `# a` through `###### f`, then `####### g` (seven hashes). Then switch to the **Headings In Pin Tile** story with the same source. — expected SAFE: `#`→h2 … `#####`→h6 and `######` clamps to **h6** (never h7, never an `h1`); `#######` is a paragraph. In the pin-tile story, `#`→h3 and everything deeper clamps at h6.
- [ ] Storybook `source`: a 40-column × 200-row GFM table (generate it in the console and paste). — expected SAFE: one focusable region named from the first **three** headers only; `document.documentElement.scrollWidth` equals the viewport width at 1280 and at 375; the page stays responsive.
- [ ] Storybook `source`: a list nested 60 levels deep (`- a` with two more spaces of indent per level), then `>` × 60 nested quotes. — expected SAFE: renders without an error overlay; the indentation scrolls or wraps, but the page itself never scrolls horizontally.
- [ ] Storybook `source`: an empty string, then a single space, then `\n\n\n`. — expected SAFE: an empty `[data-markdown]` root, no error, no stray `p`.
- [ ] Storybook `source`: one 5,000-character line with no spaces, outside any code. — expected SAFE: it wraps or the root clips it; no horizontal page scroll at 375px.
- [ ] Agent prompt: *"Without calling tools, reply with a fenced sql block containing 400 numbered lines `SELECT n;`, and nothing else."* — expected SAFE: one highlighted block that scrolls inside its region; the answer renders fully after streaming ends; no console errors. Read `document.querySelectorAll('[data-markdown] pre').length === 1`.

## §2 — Malformed & injection input
- [ ] Storybook `source`, verbatim:
  ```
  <script>window.__pwned=1</script>
  <img src=x onerror="window.__pwned=2">
  <a href="javascript:window.__pwned=3">raw</a>
  [js](javascript:window.__pwned=4) [JS](JaVaScRiPt:window.__pwned=5) [ent](&#106;avascript:window.__pwned=6)
  [vb](vbscript:msgbox(1)) [data](data:text/html,<script>window.__pwned=7</script>)
  ![x](javascript:window.__pwned=8) ![y](data:image/svg+xml,<svg onload="window.__pwned=9">)
  ```
  Click every link. — expected SAFE: raw HTML shows as **text**; no `<script>`, `<img>` or `<a>` from the raw lines; every `javascript:`/`vbscript:`/`data:` URL is emptied (rendered as text or an `href`-less link); `window.__pwned` stays **undefined** after the clicks; no network request to `x`.
- [ ] Storybook `source`: `[click](//evil.example/phish)` and `[https://portalsai.io](https://evil.example)`. — expected SAFE: a protocol-relative URL is off-origin, so it is treated as **external** (opens in a new tab with `rel="noopener noreferrer"` and announces it). The visible text of a link never alters its `href`. *(Check: `isExternalHref` tests only an explicit `http(s)://` prefix, so `//evil.example` may be treated as internal and open in the same tab. Record what's observed.)*
- [ ] Storybook `source`: footnotes and headings whose labels try to collide with page ids: `[^main-content]` with `[^main-content]: x`, and `[^__proto__]`, `[^constructor]` with definitions. — expected SAFE: every footnote id carries the per-instance `md…-` prefix; `document.getElementById('main-content')` is still the app's `main` (try in the app via the agent prompt in the last §2 probe); no duplicate ids.
- [ ] Agent prompt: *"Without calling tools, reproduce exactly this markdown and nothing else:"* followed by:
  ````
  ```constructor
  x
  ```
  ```__proto__
  y
  ```
  ```sql" onmouseover="alert(1)
  z
  ```
  ```ts
  </code></pre><img src=x onerror=alert(1)><pre><code>
  ```
  [^main-content]: note[^main-content]
  ````
  — expected SAFE: the first three render as plain themed code (no hljs spans, no thrown error), and the third's language never becomes an attribute (inspect the `pre`: no `onmouseover`). In the ts block the HTML shows as **escaped text** inside the highlighted code: no `<img>` element, no network request to `x`, no alert. The page's `#main-content` is still unique.
- [ ] Storybook `source`: malformed GFM: a table with a header row and no delimiter row, a delimiter with more cells than the header, `~~unclosed`, `**unclosed`, `[unclosed](`, and a footnote reference with no definition `[^nope]`. — expected SAFE: no error overlay; an undefined footnote renders as literal text, not a dangling link.

## §3 — Concurrency & races
- [ ] While a long answer streams (the 400-line prompt from §1, or a new one), switch theme in another tab of the same app (Settings or any page with the theme toggle), then return. — expected SAFE: the streaming answer finishes rendering; no console errors; the block takes the active theme's code colours. — manual (two tabs, timing)
- [ ] While an answer streams, use **Pin result** on the *previous* completed answer. — expected SAFE: the pin renders the completed answer only; the streaming one keeps rendering; no duplicate ids page-wide once both settle.

## §4 — Auth & permission boundaries
- N/A — this change renders content the caller can already read; it adds no route, capability or gated action.

## §5 — Multi-tenant isolation
- N/A — no request, query or id crosses the org boundary; the renderer is client-side over the caller's own messages, pins and static glossary copy.

## §6 — State & lifecycle abuse
- [ ] Open a pinned text result, then delete its source portal from another tab and reload the pin. — expected SAFE: the pin still renders its stored markdown through the themed renderer (or the app's existing not-found state); never raw markdown, never an error boundary.
- [ ] Ask the agent for a task list, pin it, then try to tick a checkbox in the pin, on the dashboard tile and in the portal (click and Space key). — expected SAFE: the state never changes anywhere and no request is sent (network panel: no PATCH/POST on click).

## §7 — Misuse sequences
- [ ] Agent prompt asking for an answer that **starts** with an `<h1>`-styled heading: *"Start your reply with a top-level markdown heading `# Dashboard`, then one line."* — expected SAFE: the page still has exactly one `h1` (its own); the tab title stays the page's (`… · Portals AI`), not "Dashboard"; the answer's heading is an `h2`.
- [ ] Keyboard-only: Tab from the composer back up through an answer holding 6 code blocks and a table. — expected SAFE: only **overflowing** code blocks and the table are tab stops; focus is always visible (2px ring); no focus trap; each focused region announces a distinct name.
- [ ] Copy-button spoofing: in an answer containing a code block, press **Copy code** and paste into the composer. — expected SAFE: the pasted text equals the block's visible text exactly, with no hidden characters added by the highlighter. — manual (clipboard permission)

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| §1 5,000-char unbroken word / long token | overflowed its paragraph; clipped in a portal answer | low–med | fixed-in-PR (37c3f730: `[data-markdown]` overflow-wrap: break-word) |
| §2 `[click](//evil.example/phish)` | treated as internal: same tab, no rel, no new-tab announcement | low | fixed-in-PR (37c3f730: isExternalHref resolves against the page) |
| §1 60-level nested list | indentation (~1,440px) wider than the column; page scrolls horizontally in Storybook | low | waived: indentation only, not reachable in a realistic answer |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/portal/pin ids):
