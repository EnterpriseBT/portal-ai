# system-tool-mutation-results — Smoke Suite

Smoke test for [#1156](https://github.com/EnterpriseBT/portal-ai/issues/1156): every write by the agent through the RBAC, member, view and tag toolpacks shows a change card in the chat. The card links views, stations, entities and connectors to their pages, and lists "No change" items. **Branch under test:** `feat/1156-system-tool-mutation-results` (PR [#1158](https://github.com/EnterpriseBT/portal-ai/pull/1158)).

Run **Preflight** once. After that, the sections can be walked in any order, apart from the dependencies each one names. Steps tagged `— manual` need a human; `— backend` steps are proven by CI or a non-browser probe. Every other step can be walked with `/smoke-walk`.

Agent turns are model calls and the org has a daily agent-turn cap, so each prompt below is written to do one section's work in one turn where it can.

---

## Preflight

### Environment

- [ ] `git checkout feat/1156-system-tool-mutation-results && git pull --ff-only`
- [ ] `npm install && npm run build --workspace @portalai/core`. Core's contract, capabilities and `MutationResultBlock` changed, so the API and web need the rebuilt dist. Restart the API dev server afterwards (nodemon doesn't watch core). There's no migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000), and the API's `ANTHROPIC_API_KEY` is set, because the walk drives real agent turns.

### Fixtures

- [ ] The `e2e-fixture` org (`npm run --workspace @portalai/e2e e2e:seed`). The walk signs in as its **owner** (`e2e:use owner`), and §6 also uses its **member** (`e2e:use member`).
- [ ] A station in that org, here **Smoke Station**, with the `rbac_management`, `member_management`, `view_management` and `tag_management` toolpacks enabled, plus `entity_management` for §7. Open a new portal session on it.
- [ ] At least one connector entity the owner can read (the fixture's CSV entity), and one existing pin in the org, for §4's mixed tagging.

### Reset between runs

- [ ] The walk creates objects labelled `smoke-1156-…`. Delete them from Settings → Access, Views and Tags afterwards, or let §1, §3 and §4 delete their own. Nothing else needs resetting.

---

## §1 — RBAC create, update, delete (no links)

- [ ] Prompt: **"Create a policy named smoke-1156-readers that allows read on stations, then a role named smoke-1156-role with that policy, then a group named smoke-1156-group with that policy."**
- [ ] Three cards appear, reading "Created policy smoke-1156-readers", "Created role smoke-1156-role" and "Created group smoke-1156-group". None of the names is a link (roles, policies and groups have no page).
- [ ] Prompt: **"Rename smoke-1156-group to smoke-1156-team."** One card appears: "Updated group smoke-1156-team".
- [ ] Prompt: **"Delete smoke-1156-team, smoke-1156-role and smoke-1156-readers."** Three "Deleted …" cards appear, each naming the object by its name, not its id.

## §2 — RBAC relationships and members

- [ ] Prompt: **"Create a group named smoke-1156-rel with no policies, set its members to me and the member, set the member's groups to smoke-1156-rel, then share Smoke Station with the member at read."**
- [ ] The group create shows a card. The set-members card reads "Set 2 members for group smoke-1156-rel" and lists both members **by email**.
- [ ] The member-groups card reads "Set group smoke-1156-rel for member \<member email\>".
- [ ] The share card reads "Shared station Smoke Station with member \<member email\>", and **Smoke Station** is a link.
- [ ] Prompt: **"Show the member's grants and revoke the Smoke Station share."** The revoke card reads "Revoked station Smoke Station from member \<member email\>", with Smoke Station linked. The names are right even though the grant is gone.
- [ ] Prompt: **"Set the member's roles to member."** The card reads "Set role member for member \<member email\>" (this org's seeded role names are lowercase).
- [ ] Prompt: **"Invite smoke-1156@example.com as a member, then revoke that invitation."** The invite still shows the invitation block, unchanged. The revoke shows "Revoked invitation smoke-1156@example.com".
- [ ] **— manual.** Invite a throwaway account and accept the invitation, then prompt **"Remove \<throwaway email\> from the organization."** One card appears: "Deleted member \<email\>". (This is manual because removing the fixture's own member breaks later sections.)
- [ ] Prompt: **"Delete group smoke-1156-rel."**

## §3 — Views (links, No change, no card)

- [ ] Prompt: **"Create a curated view with key smoke_1156_view, labelled smoke-1156-view, over \<fixture entity\>."** The card reads "Created curated view smoke-1156-view", and the name is a link.
- [ ] Click **smoke-1156-view**. The browser navigates to `/views/<id>`, which shows that view. Go back.
- [ ] Prompt: **"Rename smoke-1156-view to smoke-1156-view-2."** The card reads "Updated curated view smoke-1156-view-2" (linked).
- [ ] Prompt: **"Attach smoke-1156-view-2 to this station."** The card reads "Attached curated view smoke-1156-view-2 to station Smoke Station", and both names are links.
- [ ] Click **Smoke Station**. The browser navigates to `/stations/<id>`. Go back.
- [ ] Prompt: **"Attach smoke-1156-view-2 to this station again."** **No card** appears, and the agent says in a sentence that it was already attached.
- [ ] Create a second view (**"Create a view smoke_1156_b labelled smoke-1156-b over the same entity"**), then prompt **"Attach smoke-1156-view-2 and smoke-1156-b to this station."** The card shows smoke-1156-b as attached, and smoke-1156-view-2 under **No change** as "already attached", linked to its view.
- [ ] Prompt: **"Share smoke-1156-b with the whole team at read, then stop sharing it with the team."** The share card reads "Shared curated view smoke-1156-b with the team" (view linked). The stop-sharing card reads "Revoked curated view smoke-1156-b from the team".
- [ ] Prompt: **"Detach smoke-1156-b from this station."** The card reads "Detached curated view smoke-1156-b from station Smoke Station".
- [ ] Prompt: **"Delete smoke-1156-b and smoke-1156-view-2."** Two "Deleted curated view …" cards appear, named but **not linked**.
- [ ] The agent's prose after each card is at most one sentence. (A one-sentence recap of the card's names still happens; that's accepted as cosmetic, since ending the turn after a card would cut chained writes short.)

## §4 — Tags

- [ ] Prompt: **"Create tags smoke-1156-a and smoke-1156-b."** Two "Created tag …" cards appear, with no links.
- [ ] Prompt: **"Tag Smoke Station with smoke-1156-a."** The card reads "Assigned station Smoke Station to tag smoke-1156-a", and Smoke Station is linked.
- [ ] Prompt: **"Tag Smoke Station, \<fixture entity\> and \<pin name\> with smoke-1156-a."**
  - The card calls them "objects".
  - Smoke Station is listed under **No change** as "already tagged", linked to its station.
  - The entity is linked (to `/entities/<id>`); the pin is plain text.
- [ ] Prompt: **"Tag Smoke Station with smoke-1156-a again."** **No card** appears.
- [ ] Prompt: **"Tag \<fixture entity\> with both smoke-1156-a and smoke-1156-b."** The card has no target, and the entity's row names its tags (smoke-1156-b, since -a was already there; -a then appears under No change).
- [ ] Prompt: **"Remove smoke-1156-b from \<fixture entity\> and Smoke Station."** The card reads "Unassigned entity \<fixture entity\> from tag smoke-1156-b", and Smoke Station is under **No change** as "wasn't tagged".
- [ ] Prompt: **"Rename smoke-1156-b to smoke-1156-c, then delete smoke-1156-a and smoke-1156-c."** You see "Updated tag smoke-1156-c" and two "Deleted tag …" cards, each by name.

## §5 — Reload

- [ ] Reload the portal session page. Every card from §1–§4 renders again in place, with the same text, links and No change lists.

## §6 — Refusals show no card

- [ ] As the **member** (`e2e:use member`), in a session on a station with the same packs: **"Create a curated view smoke_1156_m over \<an entity the member can't read\>."** **No card** appears, and the agent relays a not-found or permission refusal.
- [ ] As the member: **"Tag Smoke Station with \<an existing tag\>."** (The member can read the station but not edit it.) **No card** appears, and the agent relays that the member lacks permission.
- [ ] As the member: **"Delete role Admin."** **No card** appears; the refusal is relayed.
- [ ] **— backend.** These packs take no job locks (`locks: []`), so there's no lock refusal to walk. The typed-refusal paths are covered by `runRbac` / `runViewTool` / `runTagTool` tests and `tag-assignment-tools.integration.test.ts` ("refuses the whole call…", which also asserts no block).

## §7 — Unchanged behaviour

- [ ] As the owner, with `entity_management` on: **"Create a record in \<fixture entity\> with \<a column\> set to smoke-1156."** Its card renders as it did before this branch (compare against `main` if unsure), and its subject is still "Created record".
- [ ] **"List the curated views."** A read shows no change card.
- [ ] **— backend.** A custom tool can't declare `mutation-result` (`tool-capability.model.test.ts`). CI fails a built-in mutating tool with a non-block result kind (`mutate-result-kind.guard.test.ts`, now with no allowlist).

## §8 — Accessibility and appearance

- [ ] **— manual.** In both themes, a card's links are visibly links, have a focus ring when tabbed to, and the "No change" heading reads as secondary. A long list (e.g. set members on a large group) caps at 50 items with "and N more".

---

## Sign-off

- [ ] Every section above verified
- [ ] \<date + name\> — confirmed against my own running stack

## Bug-filing template

Section: · Prompt: · Expected: · Got: · Repro: · Identifiers (org / portal / tool-call id):
