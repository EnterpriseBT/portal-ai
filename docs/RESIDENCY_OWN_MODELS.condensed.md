# A residency install on its own models — Condensed design (#1223)

**Issue:** [EnterpriseBT/portal-ai#1223](https://github.com/EnterpriseBT/portal-ai/issues/1223) · Task · **small / condensed** (discovery + spec + plan + smoke in one doc). Epic #1175; branch `chore/1223-live-infra-smoke` off `epic/ai-model-control`, PR into the epic. Scope cut on 2026-12-12 from a temporary EKS environment to a local install (cost; nothing to maintain yet). A deployed environment on AWS comes with the first customer who needs residency.

**Why.** We need to show that a residency install runs its AI on models the operator chooses and serves itself, with no model call leaving the operator's environment. The README's *Local evaluation cluster* already installs residency on Docker Desktop's Kubernetes with the bundled Keycloak. The *In-cluster only* example (#1182) already puts the six roles on a self-hosted `openai-compatible` server. What's missing:
- **Ollama:** how to point the roles at an Ollama server, and the settings it needs;
- **Evidence:** how an operator shows that no third-party model host is contacted.

The README describes this as a capability, wherever the operator runs the server. The walk below uses it on a local cluster. Touches `deploy/helm/portalai/README.md` and one API test.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Local install recipe | `deploy/helm/portalai/README.md` → *Local evaluation cluster* (steps 1–6) | Docker Desktop k8s, Traefik, CoreDNS rewrite for `*.portalai.localhost`, images built into Docker's store, `deployMode: residency`, bundled Keycloak, `ANTHROPIC_API_KEY` in `secrets` |
| AI config surface | README → *AI providers*, *In-cluster only* (#1182) | `openai-compatible` connection + catalog + `roleDefaults`; "start the server with the context you declare" (Ollama defaults to 4,096) |
| Example held to boot | `apps/api/src/__tests__/helm-readme-ai-example.test.ts` | reads the block after `<!-- in-cluster-only example: … -->`; asserts every connection is `openai-compatible` on `*.svc.cluster.local` |
| Alias rule | `aliasProblem` (`apps/api/src/config/ai-catalog.config.ts:307`) | refuses `…:latest`; `gpt-oss:20b`, `qwen3:8b` pass |
| Built-in connection | `resolveAiConfig` (`:472`) | the implicit `anthropic` connection's key isn't checked when no role uses it, so this install needs **no** `ANTHROPIC_API_KEY` |
| A residency org's plan | `TierService.DEFAULT_TIER` (`apps/api/src/services/tier.service.ts:34`) = `standard` | 9 agent turns/day and no `advancedViewFilters`, so the view filter suggester is unreachable until the plan is raised |
| Tooling here | `kubectl`, `helm` in the devcontainer; host `~/.kube` at `/root/.kube-host` | README step 1 already uses it |

## Decision — where the model server runs

The operator's choice, and the README says so: a Service in the cluster, or any host the cluster can reach. The README example uses an in-cluster Service (`http://ollama.ollama.svc.cluster.local:11434/v1`), so it stays under the existing in-cluster test assertion. One sentence adds that Docker Desktop's cluster reaches a server on its host at `host.docker.internal`. The walk may use either. Ollama inside Docker Desktop's VM is CPU-only, while natively on a Mac it uses Metal, which makes the difference between minutes and seconds per agent turn.

## Decision — the model and its settings

- **Catalog entry:** `gpt-oss:20b`, with tools, streaming, reasoning, `structuredOutput: native` (Ollama enforces the schema; with `json` the walk's view filter suggester got an answer in the wrong shape) and `contextTokens: 65536`. `qwen3:8b` is the smaller alternative.
- **Server settings:** `OLLAMA_CONTEXT_LENGTH=65536`. A server outside the cluster must also listen beyond loopback (`OLLAMA_HOST=0.0.0.0:11434`).
- **Roles:** all six default to that entry, and `ai.byoPolicy` stays off.
- **Labels:** `web.aiPlatformAccountName` names the account each AI result shows.

## Decision — the evidence

CoreDNS query logging: the `log` plugin goes in the Corefile. After each AI feature is used:
- **Absence:** `kubectl -n kube-system logs deploy/coredns | grep -Ei 'anthropic|openai|bedrock|aiplatform|azure'` returns nothing.
- **Positive control:** a grep for the model server's name returns its lookups, which proves the log captured the calls.

This lives in the README's *Egress* section as a general check any operator can run. Docker Desktop doesn't enforce NetworkPolicy, so on that cluster the DNS log is the evidence. Basemaps, web search and geocoding are already off (the chart's `none` default, and keys that are absent).

## Plan — one slice

**Files**
- `deploy/helm/portalai/README.md`:
  - **AI providers → Ollama:** the settings above, and an `ai:` block marked `<!-- Ollama example: … -->` on an in-cluster Service. Also one sentence on reaching a server on the Docker host.
  - **Local evaluation cluster:** step 5 notes that `ANTHROPIC_API_KEY` is needed only when a role uses Anthropic. A new step 7 links the Ollama example and adds the plan raise (port-forward the bundled Postgres, then `DATABASE_URL=… npx portalai org set-tier <id> pro --env local --yes`; a shell `DATABASE_URL` wins).
  - **Egress:** a "Checking that no model call leaves" paragraph covering the `log` plugin and the two queries.
- `apps/api/src/__tests__/helm-readme-ai-example.test.ts`: parametrise over the *In-cluster only* and *Ollama* markers. Both must pass boot validation, cover all six roles and use only cluster-local `openai-compatible` connections.
- `release-notes/unreleased/1223-ollama-models.md`: `kind: none`.

**Tests**
- `npm run test:unit -- --testPathPattern=helm-readme-ai-example` (api), including a temporary mutation of the Ollama example that must fail it.
- `npm run lint:helm`, `lint:release-notes`, `lint:doc-pointers`.

## Smoke (manual, against a local cluster)

1. **Model server:** run Ollama with the settings above and pull `gpt-oss:20b`. A pod can reach it: `kubectl run curl --rm -i --restart=Never --image=curlimages/curl -- curl -s <baseURL>/models` lists the model.
2. **Install:** follow the README's *Local evaluation cluster* from a clean cluster, using the Ollama `ai:` block with the walk's `baseURL`. `helm install … --wait` succeeds. The API's startup log ("AI model roles resolved") puts all six roles on the Ollama entry, and there is no `AI_MODEL_CONFIG_INVALID`.
3. **Sign in:** through Keycloak at `http://portalai.localhost`.
4. **Plan:** raise the org to `pro`. Settings shows the plan.
5. **Each feature once:**
   - portal answer;
   - chart;
   - spreadsheet interpret (a small CSV);
   - REST field classifier and transform suggester (a public JSON endpoint as the data source);
   - view filter suggester.

   Each result is labelled with the Ollama model and the install's account name.
6. **Evidence:** the README's *Egress* check. The model-host grep is empty, and the model-server grep shows lookups from step 5. Record both outputs; they contain no secrets.
7. **Teardown:** `helm uninstall portalai -n portalai`.

## Out of scope

- A deployed or scripted test environment, cloud IAM, image workflows and budgets (cut for cost).
- Live organization-own-account checks: done locally in #1181; the app-dev check stays with `/release`.
- IRSA / Bedrock on the chart.
- Model quality.
