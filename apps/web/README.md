# Portals AI Web

React web application for the Portals AI project with config-driven authentication (Auth0 for SaaS, generic OIDC for residency), Material UI, and TanStack Router.

## Features

- ✅ React 18 with TypeScript
- ✅ Config-driven auth (#607): Auth0 (SaaS) or a generic OIDC issuer (residency), selected at runtime with JWT tokens
- ✅ TanStack Router for file-based routing
- ✅ TanStack Query for data fetching and caching
- ✅ Material UI (MUI) components
- ✅ Theme switching (Brand and Brand Dark)
- ✅ Protected and public routes
- ✅ Storybook for component development
- ✅ Jest + React Testing Library for testing
- ✅ ESLint + Prettier for code quality

## Getting Started

### Prerequisites

- Node.js 22, at least 22.23.4 (the root `engines` field)
- npm or pnpm
- Running API server (see `/apps/api/README.md`)

### Environment Variables

Copy `apps/web/.env.example` to `apps/web/.env`; each variable is documented there:

| Variable | Purpose |
|---|---|
| `VITE_AUTH0_CLIENT_ID` / `_DOMAIN` / `_AUDIENCE` | Auth0 SPA config (SaaS and local dev) |
| `VITE_AUTH0_QA_CONNECTION` | Enables the deployed QA sign-in (`/login?qa=1`); empty locally (#489) |
| `VITE_DEPLOY_MODE` | `saas` locally; residency images read it at runtime instead |
| `VITE_APP_VERSION` / `VITE_APP_SHA` | Build labels shown in the sidebar |
| `VITE_API_BASE_URL` | API origin; empty means same origin (the Vite dev proxy) |
| `VITE_SUPPORT_EMAIL` / `VITE_SALES_EMAIL` | Contact addresses shown in Help |
| `VITE_SITE_URL` | The marketing site's origin, for links to it |

> **Note:** All environment variables must be prefixed with `VITE_` to be accessible in the Vite application.

> **Auth (#607):** The `VITE_AUTH0_*` values are **build-time**, used for local dev and the SaaS build (our Auth0 tenant). A prebuilt **residency** image instead reads identity config at runtime from `window.__RUNTIME_CONFIG__` — served by `config.js` (#566), keys `AUTH_PROVIDER` / `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_AUDIENCE` / `DEPLOY_MODE` — so one image logs in against a customer's OIDC issuer with no rebuild. Only non-secret values are exposed; the SPA is a PKCE public client (no client secret in the bundle).

### Installation & Development

From the monorepo root:

```bash
# Install dependencies
npm install

# Build packages (required on first run)
npm run build

# Start development server
npm run dev --workspace=@portalai/web
```

The web app will start on `http://localhost:3000`.

Alternatively, from the `apps/web` directory:

```bash
npm run dev
```

### Building for Production

```bash
# From monorepo root
npm run build --workspace=@portalai/web

# Or from apps/web
npm run build
```

The production build will be output to `dist/`.

**Bundle budget (#1131).** Static Checks runs `npm run lint:web-bundle`, which measures the first load (the entry script, its modulepreloads and the entry stylesheet) at brotli 11 against `bundle-budget.json`, and fails when it grows past tolerance or when MapLibre, the d3 source or a sign-in SDK reaches it. After a build that shrinks it, ratchet with `node scripts/check-web-bundle.mjs --write-baseline` and commit the file. Details: `docs/CI.md` → "CI gating".

**Hosted deploy (#1131).** `deploy-dev` and `deploy-prod` publish `dist` with `scripts/publish-web-assets.mjs`:
- `assets/` (hashed names) goes up as `Cache-Control: public, max-age=31536000, immutable` and is never deleted by the upload, so a tab still on the previous build can load its lazy chunks;
- everything else (`index.html`, `version.json`, `config.js`, icons) goes up as `no-cache`;
- each deploy records its asset keys in `deploy-manifests/`, and an asset is pruned once no build live in the last 30 days referenced it (retention runs from when a build was replaced, not from when a file was uploaded). An unreadable manifest skips the prune, and the manifests are never deleted by hand;
- the CloudFront invalidation covers `/` and every file outside `assets/` (`--invalidation-paths` lists them from the build), never the hashed assets.

A tab whose lazy chunk is gone reloads onto the current build when `/version.json` names a newer build than the one it booted on (`utils/chunk-reload.util.ts`); a failed import on the current build is left to the route. `node scripts/publish-web-assets.mjs --bucket <name> --dry-run` prints the upload commands and the prune plan, running only the read-only listings and manifest reads.

## Available Scripts

- `npm run dev` - Start Vite development server with HMR
- `npm run build` - Build for production
- `npm run preview` - Preview production build locally
- `npm run lint` - Run ESLint
- `npm run lint:fix` - Fix ESLint issues automatically
- `npm run format` - Format code with Prettier
- `npm run format:check` - Check code formatting
- `npm run type-check` - Run TypeScript type checking
- `npm run test` - Run Jest tests
- `npm run test:watch` - Run tests in watch mode
- `npm run test:coverage` - Generate test coverage report
- `npm run storybook` - Start Storybook on port 7007
- `npm run build-storybook` - Build static Storybook site

## Project Structure

```
src/
├── api/                # API client functions
├── components/         # React components (*.component.tsx)
├── layouts/            # Layout components (*.layout.tsx)
├── routes/             # TanStack Router routes
├── stories/            # Storybook stories (*.stories.tsx)
├── utils/              # Utility functions and hooks
├── views/              # Page view components (*.view.tsx)
├── modules/            # Large-scale reusable modules, context-agnostic (see below)
├── workflows/          # Multi-step workflow modules (see below)
├── providers/          # App-wide providers (application, auth, layout, toast)
├── __tests__/          # Test files and setup
├── Application.tsx     # Root app component with providers
├── client.ts           # TanStack Query client configuration
├── main.tsx            # Application entry point
├── router.ts           # Router configuration
└── routeTree.gen.ts    # Auto-generated route tree
```

## Project Conventions

### File Naming

We use descriptive suffixes to indicate the type and purpose of each file:

- **Components**: `*.component.tsx` - Reusable UI components
  - Example: `Header.component.tsx`, `NavbarMenu.component.tsx`

- **Views**: `*.view.tsx` - Page-level components
  - Example: `Dashboard.view.tsx`, `Login.view.tsx`

- **Layouts**: `*.layout.tsx` - Layout wrapper components
  - Example: `Authorized.layout.tsx`, `Public.layout.tsx`

- **Stories**: `*.stories.tsx` - Storybook stories
  - Example: `Header.stories.tsx`

- **Tests**: `*.test.tsx` or `*.test.ts` - Jest tests
  - Example: `Header.component.test.tsx`

- **Utils**: `*.util.ts` - Utility functions and custom hooks
  - Example: `api.util.ts`, `storage.util.ts`

### Naming Conventions

- **Components, Views, Layouts**: PascalCase with descriptive names
  - `LoginForm`, `Dashboard`, `AuthorizedLayout`

- **Functions & Hooks**: camelCase
  - `useAuthFetch`, `useStorage`, `formatDate`

- **Constants**: UPPER_SNAKE_CASE
  - `API_BASE_URL`, `DEFAULT_THEME`

- **Interfaces & Types**: PascalCase
  - `UserProfile`, `ApiResponse`, `ThemeName`

### Component Structure

Components should follow this general structure:

```typescript
import React from "react";
import { useCustomHook } from "../utils/hooks.util";

// Props interface
interface MyComponentProps {
  title: string;
  onAction?: () => void;
}

// Component
export const MyComponent: React.FC<MyComponentProps> = ({ title, onAction }) => {
  // Hooks
  const customData = useCustomHook();

  // Event handlers
  const handleClick = () => {
    onAction?.();
  };

  // Render
  return (
    <Box>
      <Typography>{title}</Typography>
      {/* Component JSX */}
    </Box>
  );
};
```

### Component File Policy

Every `*.component.tsx`, `*.view.tsx`, and `*.layout.tsx` file follows the application-wide rules spelled out in the top-level [`CLAUDE.md`](../../CLAUDE.md#component-file-policy-application-wide). In short:

- **Max two components per file.** Inline helper components are not allowed; if it deserves a name, it deserves its own file.
- **Single-component file → pure UI component.** No hooks, no contexts, no data fetching — purely props-driven.
- **Two-component file → UI + implementation pair only.** The second export must be the container/implementation of the UI component in the same file.
- **Naming.** Pure UI component `<ComponentName>UI` (`<ComponentName>UIProps`). Implementation component `<ComponentName>` (`<ComponentName>Props`) — it wires hooks/state and renders `<ComponentName>UI />`.
- **Tests target the UI component** so they don't need SDK, router, or provider mocks. Container wiring is exercised by higher-level integration tests.
- **Stories render the UI component** so they don't need context setup.

### Workflow Modules

Multi-step user workflows (wizards, import flows, etc.) live in `src/workflows/<WorkflowName>/` as self-contained modules:

```
workflows/
  CSVConnector/
    index.ts                              # Barrel exports
    CSVConnectorWorkflow.component.tsx     # Container + pure UI component
    UploadStep.component.tsx              # Step 1 panel
    EntityStep.component.tsx              # Step 2 panel
    ColumnMappingStep.component.tsx       # Step 3 panel
    ReviewStep.component.tsx              # Step 4 panel
    utils/
      upload-workflow.util.ts             # Workflow state machine hook
    __tests__/
      CSVConnectorWorkflow.test.tsx       # Unit tests for the workflow UI
      UploadStep.test.tsx                 # Unit tests for step components
    stories/
      CSVConnectorWorkflow.stories.tsx    # Storybook stories for the workflow
```

**Key conventions:**
- Components (`*.component.tsx`) in the workflow root
- Hooks and helpers (`*.util.ts`) in the `utils/` subfolder
- Tests (`*.test.tsx`) in the `__tests__/` subfolder — co-located with the workflow
- Stories (`*.stories.tsx`) in the `stories/` subfolder — co-located with the workflow
- Each workflow exports a **container** (wires hooks) and a **pure UI component** (props-only, no hooks) for Storybook/testing
- `index.ts` re-exports only what something outside the folder imports; an unused re-export fails `lint:unused`

### Modules

Large-scale reusable building blocks live in `src/modules/<ModuleName>/`. A module is **structurally identical to a workflow** but is **context-agnostic** — it is intended to be embedded by multiple components and/or workflows rather than serving a single end-to-end user flow.

Use a module (not a workflow) when:

- The block is shared by two or more consumers (workflows, views, or other modules), or is planned to be.
- The block has no single "owning" user flow — it's a surface, not a wizard.
- The block knows nothing connector-, route-, or feature-specific; consumers seed it with inputs and read back emitted state.

```
modules/
  RegionEditor/
    index.ts                              # Barrel exports: only what consumers import
    RegionEditor.component.tsx            # Container + pure UI component
    RegionDrawingStep.component.tsx       # Substep / panel (if multi-step)
    ReviewStep.component.tsx              # Substep / panel
    utils/
      region-editor.util.ts               # State hooks, helpers
    __tests__/
      RegionEditor.test.tsx
      RegionDrawingStep.test.tsx
    stories/
      RegionEditor.stories.tsx
      RegionDrawingStep.stories.tsx
```

**Key conventions** (same as Workflow Modules):

- Components (`*.component.tsx`) in the module root
- Hooks and helpers (`*.util.ts`) in the `utils/` subfolder
- Tests (`*.test.tsx`) in the `__tests__/` subfolder — co-located with the module
- Stories (`*.stories.tsx`) in the `stories/` subfolder — co-located with the module
- Each module exports a **container** (wires hooks) and a **pure UI component** (props-only, no hooks) for Storybook/testing
- `index.ts` re-exports only what something outside the folder imports; an unused re-export fails `lint:unused`

**Bootstrap imports a module's `register.util`, never its barrel (#1131).** A barrel re-exports the module's heavy components, so importing it from `main.tsx` puts them in every page's first load: MapLibre did, despite its lazy gate. A heavy widget loads behind `React.lazy` in its gate (`MapWidgetGate`, `D3WidgetGate`). `bootstrap-imports.guard.test.ts` names the cause, and the bundle budget (below) measures the result.

**Module vs. Workflow vs. Component:**

- **`components/`** — small, general-purpose UI primitives (a button variant, a form alert, a chip).
- **`modules/`** — large, self-contained, reusable building blocks; may be multi-step internally, but do not own a user journey. Consumers embed them.
- **`workflows/`** — end-to-end, context-specific user flows (e.g., `FileUploadConnector`). Own routing, entry/exit, commit actions. May embed one or more modules.

### Import Organization

Organize imports in this order:

1. React and React-related libraries
2. Third-party libraries
3. Monorepo packages (`@portalai/*`)
4. Local components and utilities
5. Types and interfaces
6. Styles and assets

```typescript
import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Box } from "@mui/material";
import { ThemeProvider } from "@portalai/core";
import { Header } from "../components/Header.component";
import { sdk } from "../api/sdk";
import type { UserProfile } from "@portalai/core/contracts";
```

## Routing

This project uses [TanStack Router](https://tanstack.com/router) with file-based routing.

### Route Files

Routes are defined in `src/routes/`:

- `__root.tsx` - Root route and layout
- `index.tsx` - Home page (`/`)
- `login.tsx` - Login page (`/login`)

Each route file exports a `Route` object created with `createFileRoute`.

### Adding New Routes

1. Create a new file in `src/routes/`
2. Define the route using `createFileRoute`
3. The route tree will auto-generate on save

Example route:

```typescript
import { createFileRoute } from "@tanstack/react-router";
import { Dashboard } from "../views/Dashboard.view";

export const Route = createFileRoute("/dashboard")({
  component: Dashboard,
});
```

### Protected Routes

Protected routes use the `Authorized.layout.tsx` wrapper which handles authentication checks:

```typescript
import { createFileRoute } from "@tanstack/react-router";
import { AuthorizedLayout } from "../layouts/Authorized.layout";

export const Route = createFileRoute("/_authorized")({
  component: AuthorizedLayout,
});
```

### Permission-gated navigation & pages (#630)

Nav visibility and page access are governed by the server's RBAC engine, never a
role-name check. `GET /api/organization/current` returns two maps the FE reads
through `useCapabilities()` (`src/utils/use-capabilities.util.ts`):

- **`canViewPage(pageId)`** — a `page`×`view` grant. Drives the sidebar
  (`NAV_ITEMS` + `visibleNavItems()` in `SidebarNav.component.tsx`) and the route
  guard. An item shows when the caller may view **any** of its `pageIds` (so a
  role granted only `connector_catalog` still sees Connectors).
- **`canOnResource(type, verb)`** — coarse class-level `{read,write,delete}` for
  affordances only; the per-object boundary stays a server check.

Both **fail closed** (an absent map → `false`). A page whose sub-tabs are backed
by different resources (Connectors → `connectors` / `connector_catalog`) gates
each tab on its own id.

**Gate a new nav page:** add its `pageId` to `NAV_PAGE_IDS` (core), grant it in
the default policies (`seed.service.ts`) + a per-org backfill, add a `NAV_ITEMS`
row, and wrap its list index route with `guardedComponent(pageId, View)`:

```typescript
import { guardedComponent } from "../utils/use-require-page-view.util";
export const Route = createFileRoute("/things/")({
  component: guardedComponent("things", ThingsView),
});
```

The guard is an **in-React hook** (`useRequirePageView`), not a TanStack
`beforeLoad`: the auth token is only reachable through `useAuth()`, so a
`beforeLoad` (outside React) can't fetch the current-org query. It redirects a
denied caller to the un-gated Dashboard; an unreadable **detail** object returns
`404` (invisible == absent) rather than a forbidden page.

## Authentication

Auth is a **config-driven seam** (#607): a single `useAuth()` hook
(`src/providers/Auth.provider.tsx`) normalizes whichever identity provider the
runtime config selects — **Auth0** (SaaS) or a **generic OIDC client** (residency)
— so no component imports a vendor auth SDK. `AuthProvider` reads
`window.__RUNTIME_CONFIG__.AUTH_PROVIDER` and mounts the matching bridge; a
residency build with incomplete OIDC config **fails closed** rather than falling
back to Auth0.

1. **Login** - Users are redirected to the configured issuer (Auth0 with the Google connection for SaaS, or the customer's OIDC issuer for residency)
2. **Token Management** - `useAuth().getToken()` acquires the access token with silent refresh; tokens are held by the provider (localStorage for Auth0)
3. **Protected Routes** - Routes wrapped in `AuthorizedLayout` require authentication (via `sdk.auth.session()`, which reads the seam)
4. **API Calls** - Every authenticated request goes through the SDK (see below)

## API Calls & SDK

All API calls **must** route through the SDK in `src/api/`. Components never call `fetch`, `useAuthFetch`, or `fetchWithAuth` directly — the SDK is the only path.

### Layout

- `src/api/<domain>.api.ts` — one file per API domain, defining each endpoint as a hook.
- `src/api/sdk.ts` — aggregates every domain into a single `sdk` object.
- `src/api/keys.ts` — TanStack Query key factories, re-exported from `sdk.ts` as `queryKeys`.

### Writing endpoints

SDK endpoints are built on the helpers in `src/utils/api.util.ts`. These helpers handle auth token fetching (via the `useAuth()` seam — provider-agnostic), response unwrapping, and TanStack Query integration — do not reimplement any of this.

- **`useAuthMutation`** — write calls AND imperative reads. For a GET that needs to fire per-invocation (e.g. a viewport-driven fetch), set `method: "GET"`, `body: () => undefined`, and build the URL from variables via `url: (vars) => string`:

  ```typescript
  // src/api/file-uploads.api.ts
  import { useAuthMutation } from "../utils/api.util";

  export const fileUploads = {
    sheetSlice: () =>
      useAuthMutation<SheetSliceResponse, SheetSliceQuery>({
        url: (vars) => {
          const params = new URLSearchParams({
            uploadSessionId: vars.uploadSessionId,
            sheetId: vars.sheetId,
            // …coords
          });
          return `/api/file-uploads/sheet-slice?${params}`;
        },
        method: "GET",
        body: () => undefined,
      }),
  };
  ```

- **`useAuthQuery`** — declarative reads keyed by a stable `queryKeys.*` entry. TanStack Query handles caching and invalidation; see *Mutation Cache Invalidation* in the project-level `CLAUDE.md` for invalidation rules.

- **Raw `useAuthFetch`** — reserved for search hooks that populate a bespoke label-map cache. Any other new endpoint should use the helpers above.

### Consuming endpoints

Containers destructure the imperative handle from the SDK hook and pass a narrow callback down to UI components. Pure UI components in `modules/` and `components/` stay context-agnostic — they accept callbacks, never import `sdk`.

```typescript
// Container
const { mutateAsync: sheetSliceMutate } = sdk.fileUploads.sheetSlice();
const loadSlice = useCallback(
  async ({ sheetId, rowStart, rowEnd, colStart, colEnd }) => {
    const res = await sheetSliceMutate({
      uploadSessionId: uploadSessionIdRef.current!,
      sheetId,
      rowStart,
      rowEnd,
      colStart,
      colEnd,
    });
    return res.cells;
  },
  [sheetSliceMutate]
);

// Pure UI component (no `sdk` import)
<SheetCanvasUI loadSlice={loadSlice} … />
```

### Getting Auth0 Tokens for Testing

When testing API endpoints in Swagger or other tools:

1. Log in to the web app at `http://localhost:3000`
2. Open Browser DevTools (F12)
3. Go to **Application** → **Local Storage** → `http://localhost:3000`
4. Find the Auth0 key (starts with `@@auth0spajs@@`)
5. Copy the `access_token` value
6. Use this token in the `Authorization: Bearer <token>` header

## Theming

The app supports two themes managed by the `@portalai/core` package:

- **Brand** (`"brand"`) - the default, light
- **Brand Dark** (`"brand.dark"`)

Theme preference is stored in localStorage and persists across sessions.

### Switching Themes

Use the `ThemeSwitcher` component (in navbar) or programmatically:

```typescript
import { useTheme } from "@portalai/core";

const MyComponent = () => {
  const { themeName, setThemeName } = useTheme();

  const switchToDark = () => {
    setThemeName("brand.dark");
  };
};
```

## Testing

### Running Tests

```bash
# Run all tests
npm run test

# Watch mode
npm run test:watch

# With coverage
npm run test:coverage
```

### Writing Tests

Tests use Jest with React Testing Library. Place test files next to the components they test or in `__tests__/` directories.

```typescript
import { render, screen } from "@testing-library/react";
import { Header } from "./Header.component";

describe("Header", () => {
  it("renders the title", () => {
    render(<Header title="Test" />);
    expect(screen.getByText("Test")).toBeInTheDocument();
  });
});
```

### Accessibility

`expectNoAxeViolations(container)` from `src/__tests__/test-utils.tsx` asserts that a render has no axe violations against WCAG 2.2 AA and best practice. jsdom can't measure colour contrast or landmarks, so those two rules are off; core's `theme-contrast.test.ts` holds the palettes at AA instead. `component-axe.guard.test.ts` fails CI on a component whose own test doesn't call it, and jsx-a11y's strict rules gate `npm run lint` (#799).

```typescript
import { render, expectNoAxeViolations } from "./test-utils";

it("has no accessibility violations", async () => {
  const { container } = render(<HeaderUI title="Test" />);
  await expectNoAxeViolations(container);
});
```

**The shell (#797).** Each layout starts with a skip link and wraps the page in `main#main-content`. `useRouteAnnouncer()` (`src/utils/route-announcer.util.ts`) sets the tab title from the page's `h1` and moves focus to it after a navigation. To test a page's title or focus behaviour, render it inside a router with a `main#main-content` and call `resetRouteAnnouncer()` in `beforeEach`. The first page of a test counts as a first load, so wait for it to render before navigating (`src/__tests__/route-announcer.util.test.tsx` shows the pattern). Toasts render into the Notifications region on `<body>`, outside a test's container. Find them by `data-testid="toast-<severity>"`, since they carry no `alert` role of their own.

### Sharding in CI

CI runs this suite as N parallel shards behind the one required check `Unit Tests` (#1091):
- **N** is planned from `src/__tests__/durations.json` at 300 recorded file-seconds per shard, clamped to 2–6. Run `node scripts/test-shards.mjs plan --suite web` from the repo root to see it.
- **The split** is `jest.unit.sequencer.mjs`: longest-first packing by recorded duration, using only the `--shard` option. A new test file weighs the median until it's recorded.
- **Reproduce one shard locally:** `WEB_UNIT_SHARD=2/3 npm run test:unit`. It runs exactly the files CI's shard 2 of 3 ran, and writes `jest-unit-report.json`. Without the variable, `npm run test:unit` runs everything, as before.
- **Durations** are refreshed weekly from CI by `refresh-test-durations.yml`, which opens an issue carrying the command to apply. Use CI times, not a local run, because the planner budgets CI seconds.
- **Keep files under 120s.** A file can't be split across shards, so `npm run lint:test-durations` (root) fails on one past that.

The full rules, including the 20-job budget the caps fit within, are in `docs/CI.md` → "Sharded test suites".

### Test Coverage

Minimum coverage thresholds are configured at 60% for:
- Branches
- Functions
- Lines
- Statements

## Storybook

Storybook is configured for component development and documentation.

### Running Storybook

```bash
npm run storybook
```

Storybook will start at `http://localhost:7007`.

### Writing Stories

Create `*.stories.tsx` files in `src/stories/`:

```typescript
import type { Meta, StoryObj } from "@storybook/react";
import { Header } from "../components/Header.component";

const meta: Meta<typeof Header> = {
  title: "Components/Header",
  component: Header,
  tags: ["autodocs"],
};

export default meta;
type Story = StoryObj<typeof Header>;

export const Default: Story = {
  args: {
    title: "My Header",
  },
};
```

## Code Quality

### Linting

ESLint is configured with TypeScript and React rules:

```bash
# Check for issues
npm run lint

# Auto-fix issues
npm run lint:fix
```

### Formatting

Prettier is configured for consistent code style:

```bash
# Format all files
npm run format

# Check formatting
npm run format:check
```

### Type Checking

Run TypeScript compiler without emitting files:

```bash
npm run type-check
```

## Monorepo Packages

This app depends on internal monorepo packages:

- **`@portalai/core`** - Shared UI components, themes, Zod models and contracts, and utilities

When making changes to these packages, rebuild them:

```bash
# From monorepo root
npm run build
```

## Troubleshooting

### Module Not Found: `@portalai/core`

**Solution:** Build the packages first
```bash
npm run build
```

### Auth0 Errors

**Unexpected 'aud' value:**
- Ensure `VITE_AUTH0_AUDIENCE` matches the API's `AUTH0_AUDIENCE`
- Check that `getAccessTokenSilently` includes the audience parameter

**Invalid Token:**
- Clear browser localStorage and log in again
- Verify Auth0 application configuration

### Route Not Found

**Solution:** Regenerate the route tree, which also fails loudly on a route id the generator rejects (#899). The dev server only logs that rejection and stops updating the tree.
```bash
npm run generate:routes
```
Commit `routeTree.gen.ts` with the route change; Static Checks fails on a stale tree.

## Environment URLs

- **Web App**: http://localhost:3000
- **API Server**: http://localhost:3001
- **Swagger Docs**: http://localhost:3001/api/docs
- **Storybook**: http://localhost:7007

## Additional Resources

- [React Documentation](https://react.dev/)
- [TanStack Router](https://tanstack.com/router)
- [TanStack Query](https://tanstack.com/query)
- [Material UI](https://mui.com/)
- [Auth0 React SDK](https://auth0.com/docs/quickstart/spa/react)
- [Vite](https://vitejs.dev/)
- [Storybook](https://storybook.js.org/)
