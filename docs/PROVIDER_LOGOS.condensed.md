# Official AI provider logos through core Icon — Condensed design (#1269)

**Issue:** [EnterpriseBT/portal-ai#1269](https://github.com/EnterpriseBT/portal-ai/issues/1269) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc). Epic #1175; branches off and PRs into `epic/ai-model-control`.

**Why.** The provider accounts list and the replace-key dialog (#1178) draw each provider's mark from simple-icons paths in a web util. Only Anthropic and Vertex have one; OpenAI, Bedrock and Azure fall back to a neutral icon. The maintainer has saved the five official SVGs from each company's brand kit into `packages/core/src/assets/icons/`, flat beside `heart.svg` and `portal.svg` (the issue suggested a `providers/` subfolder; flat it is). This ticket puts them behind core's `Icon` as `IconName` entries and points `AiProviderLogoUI` at them. Packages: core (icons), web (one component, its util removed).

## Current shape

| Piece | Location | Note |
|---|---|---|
| SVG-file icons | `packages/core/src/ui/Icon.tsx:41,58` (imports), `:208–213`, `:246–251` (cases) | `heart.svg` / `portal.svg` imported through svgr, rendered as a child of `MuiSvgIcon` |
| svgr config | `packages/core/vite.config.ts:9–17`; web `apps/web/vite.config.ts:112–119` | `svgo: false`, `ref: true`, every `*.svg`; svgr spreads props last, so a prop overrides the file's attributes |
| Jest SVG mock | `packages/core/jest.config.js:39`, `apps/web/jest.config.js:51` | Any `.svg` import becomes a bare `<svg>` |
| Icons in the build | `packages/core/package.json:71` (`build:assets`) | Copies `src/assets/icons` to `dist/assets/icons` |
| Provider mark | `apps/web/src/components/AiProviderLogo.component.tsx` (`AiProviderLogoUI`) | 24×24 `SvgIcon` with one simple-icons path; `Hub` icon when there's no path |
| simple-icons paths | `apps/web/src/utils/ai-provider-logos.util.ts` | `anthropic`, `vertex` only. Removed by this ticket |
| Callers | `AiProviderAccounts.component.tsx`, `AiCredentialKeyDialog.component.tsx`, `AiProviderLogo.component.stories.tsx`, `__tests__/AiProviderLogo.test.tsx` | Only `AiProviderLogoUI` changes; the callers' props stay the same |
| Provider ids | `packages/core/src/registries/ai-model-roles.ts:113–120` | `anthropic`, `bedrock`, `azure`, `vertex`, `openai`, `openai-compatible` |

The new files, as delivered: Anthropic company mark `92.2×65`, `#181818` (replacing a first file that was the Claude spark); OpenAI `716×716`, `fill="black"`; Bedrock `64×64`, green tile with a white glyph; Azure `18×18`, radial gradient with a fixed `id`; Vertex `512×512`, four Google colours.

## Decision 1: how a brand file sits inside `SvgIcon`

The files keep their own `width`/`height` (up to 716), so nesting them the way `heart.svg` is nested would overflow the 24-unit icon box.

**Decision:** keep each file's own `viewBox`. Nest it in `MuiSvgIcon` (outer `viewBox="0 0 24 24"`) and pass `width="100%" height="100%"` to the svgr component, so the inner `<svg>` fills the box at the file's own proportions. That way `fontSize`, `ref`, `className`, `aria-hidden` and `data-*` work exactly as they do for every other `IconName`.

Alternative rejected: rewriting each file's `viewBox` and stripping its dimensions. That edits official artwork for no gain.

## Decision 2: colour, and files that stay self-contained

The marks keep their brand colours, with two exceptions. Anthropic's company mark (near-black `#181818`) and OpenAI's (black) would disappear on the dark theme, and both brands offer black and white versions, so those two take `currentColor`, the theme's text colour. The marks are decorative: the provider's name beside them is the label, so WCAG 1.4.11 doesn't set a contrast floor.

The marks are inline and repeat on a page, so a file must not reach outside itself (code review). Azure's gradient referenced a fixed id: if the first copy on a page is hidden, Chrome and Safari draw every Azure mark blank. Its gradient becomes the flat brand blue `#0078d4`. Anthropic's inline `<style>` (which would apply page-wide), Bedrock's `<title>`, and the unused ids in the Bedrock and Vertex files are removed. OpenAI's canvas is cropped to its mark's bounds: the file builds in a clear space that drew it at half size. `provider-logos.guard.test.ts` holds the rule, and `PROVIDER_LOGOS.md` records every change.

## Plan: one slice

**Files**
- Edit: the five brand files, per Decision 2.
- New: `packages/core/src/__tests__/provider-logos.guard.test.ts`: no id, `url(#…)`, `<style>`, `class` or `<title>` in a provider file.
- New: `packages/core/src/assets/icons/PROVIDER_LOGOS.md`. For each file: its source page, download date, and usage terms (colour, clear space, monochrome allowed?). This needs the maintainer's notes.
- Edit: `packages/core/src/ui/Icon.tsx`. Add `IconName.Anthropic`, `.OpenAI`, `.Bedrock`, `.Azure` and `.Vertex` (values `anthropic`, `openai`, `bedrock`, `azure`, `vertex`); each case is `<MuiSvgIcon ref {...props}><XIcon width="100%" height="100%" /></MuiSvgIcon>`.
- Edit: `apps/web/src/components/AiProviderLogo.component.tsx`. Use a `Partial<Record<AiConnectionType, IconName>>` map to pick the icon, rendered as `<Icon name fontSize="small" aria-hidden data-provider>`. `openai-compatible` keeps `IconName.Hub`.
- Delete: `apps/web/src/utils/ai-provider-logos.util.ts`.
- Edit: `apps/web/src/stories/AiProviderLogo.component.stories.tsx`. Add one story showing all six providers. The core Icon story picks up the new names through `Object.values(IconName)`.
- New: `release-notes/unreleased/1269-provider-logos.md`, `kind: update`, saying that AI provider accounts show each provider's official logo.

**Tests**
- `packages/core/src/__tests__/ui/Icon.test.tsx`: each provider `IconName` renders an `<svg>` with the inner mark sized to 100%, forwards the ref, and passes axe.
- `apps/web/src/__tests__/AiProviderLogo.test.tsx`: each of the five providers renders with `data-provider` and `aria-hidden`; `openai-compatible` gets the neutral icon; axe passes.
- Commands: `npm run test:unit -- --testPathPattern 'Icon.test'` (core) and `--testPathPattern AiProviderLogo` (web). Then `npm run build` in core, `type-check`, `lint`, `lint:release-notes`.

## Smoke (manual, against your dev stack)

The provider accounts list and the replace-key dialog aren't mounted in the app until #1181, so this ticket's surfaces are their Storybook stories. After `npm run build` in `packages/core`, restart web Storybook: its Vite server doesn't watch core's built SVGs.

1. Web Storybook → Components/AiProviderLogo → All Providers. Anthropic, Amazon Bedrock, Azure OpenAI, Google Vertex AI and OpenAI each show their official mark at the same size; "OpenAI-compatible endpoint" shows the neutral icon.
2. Switch the Storybook theme to Brand Dark. Every mark is visible; Anthropic's and OpenAI's take the light text colour. Nothing is clipped. — manual
3. Components/AiProviderAccounts → Default, and Components/AiCredentialKeyDialog. Each account and the dialog show the provider's mark beside its name.
4. DevTools → Network on those stories: no request goes to a third-party host for any logo.
5. Inspect a mark: the outer `<svg>` is `aria-hidden="true"`, and the provider's name is the text beside it.
6. Core Storybook → Icon: pick `anthropic`, `openai`, `bedrock`, `azure` and `vertex` from the name control; each renders and resizes with `fontSize`. — manual

## Out of scope

- Logos elsewhere, such as model attribution labels and Help, and model-family marks: per the issue.
- Optimising the SVGs (svgo, path simplification): the files ship as the brands deliver them.
