# themed-portal-markdown — Smoke Suite

Manual smoke test for [#1138](https://github.com/EnterpriseBT/portal-ai/issues/1138): portal answers, text pins and glossary definitions render markdown through core's themed `Markdown`. That covers MUI typography, demoted headings, safe links and images, named scroll regions for tables and code, web syntax highlighting, and footnotes that are unique per answer. **Branch under test:** `feat/1138-themed-portal-markdown` (PR [#1155](https://github.com/EnterpriseBT/portal-ai/pull/1155)).

Run **§Preflight** once. After that, each section stands on its own. §1–§2 use one agent answer, which costs **one agent turn** (the standard tier allows 9 per org per day), so ask for every element in a single prompt.

---

## Preflight

### Environment

- [ ] `git checkout feat/1138-themed-portal-markdown && git pull --ff-only`
- [ ] `npm install && npm run build`. Core's dist must carry `Markdown`, and the API dev server must be restarted after the core build, because nodemon doesn't watch core. There is no migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).
- [ ] Core Storybook runs: `npm run storybook --workspace @portalai/core` (:7006).

### Fixtures

- [ ] Sign in to the `e2e-fixture` org (`npm run --workspace @portalai/e2e e2e:seed` if it's missing). The org needs one station you can open a portal on.
- [ ] **Markdown answer.** Open a portal on that station and send exactly this prompt:
  > "Without calling any tools, reply with a markdown sample containing: a `#` heading and a `##` heading; a paragraph with **bold**, *italic*, ~~strike~~ and `inline code`; a link to https://example.com and a relative link to /help; an image `![chart](https://example.com/x.png)`; a bulleted list with a nested list; a numbered list starting at 3; a task list with one checked and one unchecked item; a blockquote; fenced code blocks in sql, bash, yaml, ts and py, plus one tagged `brainfuck`; a sql line over 200 characters; a table with 8 columns; a horizontal rule; and two footnotes."

  Tools stay off so the answer is a single text block. If the reply leaves an element out, ask again in the same turn budget, or use the Storybook "All elements" story for that element.

### Reset between runs

- [ ] Nothing to reset, since this is read-only. Delete the probe portal and pin afterwards (Portals list → Delete).

---

## §1 — Themed rendering of a portal answer

- [ ] The answer's root is a `[data-markdown]` element. Headings use the theme's heading font (Fraunces) and body text uses Exo 2. Read `getComputedStyle` on an `h2` and a `p`.
- [ ] The page has exactly **one `h1`**, the portal header. The answer's `#` renders as an `h2` and its `##` as an `h3`.
- [ ] Bold, italic, strike and inline code render. Inline code has the code palette background and a rounded shape, and it's smaller than the body text.
- [ ] The bullet list nests, and the numbered list starts at **3** (`ol[start="3"]`).
- [ ] The blockquote has a 3px left rule in the divider colour, with secondary text colour.
- [ ] The horizontal rule is an MUI `Divider` (`hr.MuiDivider-root`).
- [ ] Switch theme (Brand → Brand Dark via the theme toggle) with no reload. The text, the inline code background, the code blocks, the table borders and the quote rule all change to the dark palette.
- [ ] The spacing between blocks reads as even prose rather than an MUI-default jumble. The first block has no top margin. — manual

## §2 — Links, images, task items, footnotes

- [ ] The https://example.com link has `target="_blank"`, `rel="noopener noreferrer"`, and a visually hidden "(opens in a new tab)" in its accessible name.
- [ ] The `/help` link has no `target` and navigates in the same tab.
- [ ] The image renders **no `<img>`**: it's a link named "Image: chart" to the URL. The network panel shows no request to `example.com/x.png` on render.
- [ ] Task items show a checked and an unchecked checkbox. Each is `disabled`, and clicking does not toggle it. Each checkbox's accessible name is its item's text.
- [ ] Footnote references are superscript links that jump to the notes, and each note's back-link returns to its reference. Every `id` in the answer starts with an `md…-` prefix.
- [ ] Send a second message that also has a footnote ("Reply with one sentence that has a markdown footnote."). This costs one more turn. No `id` is duplicated across the two answers: `document.querySelectorAll('[id]')` has no duplicate values. Each answer's references still resolve inside that answer.

## §3 — Tables and code: scrolling, naming, highlighting

- [ ] The 8-column table sits in a `role="region"` named "Table: <first headers>", which is focusable (Tab lands on it). An MUI `Table` (size small) renders inside it, with `th[scope=col]` headers.
- [ ] The sql, bash, yaml, ts and py blocks show token colours (`.hljs-keyword` and similar spans), in Space Mono, with a copy button.
- [ ] The `brainfuck` block renders as plain themed code with no token spans, and it doesn't error.
- [ ] The long sql line scrolls horizontally inside its block. The block is a focusable region named "Code (sql): <first 40 chars>". Arrow keys scroll it once it's focused.
- [ ] Each code region and table region has a distinct name: no two regions on the page share an accessible name.
- [ ] Resize to 375px wide. `document.documentElement.scrollWidth <= 375`, so the page never scrolls horizontally. The table and code still scroll inside their own regions.

## §4 — Pinned text result and the dashboard tile

- [ ] Pin the markdown answer from §Fixtures (pin icon on the message), then open the pinned result. It renders the same elements as the message: headings, a table region and highlighted code.
- [ ] Favorite the pin and open the **Dashboard**. In its Favorite pins tile, the answer's `#` renders as an **`h3`** (under the section's `h2`), and the page still has exactly one `h1`.

## §5 — Glossary

- [ ] Open **Help → Glossary** and expand three entries, including one with an example. Each definition is a `[data-markdown][data-density="compact"]` block in body2 size, and each example is `data-tone="example"` in italic.
- [ ] Scroll the full glossary with every category shown. No entry shows an accidental table, strikethrough or stray `|`/`~~` rendering, since GFM is now on. — manual

## §6 — Existing code blocks (font change)

- [ ] Code blocks outside markdown now use Space Mono, which was intended. Check **Settings → Toolpacks → Register toolpack** (the webhook code examples) and a **Job detail** result. Both read as monospace with the copy button intact and no text under the button. — manual

## §7 — Storybook: every element, both themes

- [ ] Open `http://localhost:7006/?path=/story/components-markdown--all-elements`. Every element renders, with no raw `<span>`/`<img>` from the raw-HTML sample (it shows as text).
- [ ] Switch the toolbar Theme to Brand Dark. The story re-colours, and the code and quote rules stay legible.
- [ ] Open the "Unsafe URLs" story. The `javascript:` link renders as text and nothing executes on click.
- [ ] Open the "Malformed" story. The unclosed fence and the broken table render without an error overlay.

## §8 — Error & edge cases

- [ ] Streaming. While an answer streams (send a prompt asking for a long code block), the half-open fence renders as a code region mid-stream and the console shows no React errors.
- [ ] The browser console shows no errors or warnings from the markdown on any page above (`browser_console_messages`).

---

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/portal/pin ids):
