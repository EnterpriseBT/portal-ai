/**
 * The public subprocessor list (#613) — the third parties that process
 * customer data for the hosted service.
 *
 * One source for every surface that names them: the marketing site's
 * `/security/` page and its privacy policy render this list. Two guards hold
 * it to the code, one per side in `reachedBy`:
 * `apps/api/src/__tests__/subprocessor-egress-parity.test.ts` fails CI on an
 * env var the API reads that isn't classified against it, and
 * `apps/web/src/__tests__/subprocessor-browser-egress.guard.test.ts` does the
 * same for every external host and `VITE_*` var the web app uses. A new
 * third-party integration can't ship without updating what the public is told.
 *
 * Pure data, no imports (`content-purity.test.ts`).
 */

export const SUBPROCESSOR_IDS = [
  "aws",
  "auth0",
  "stripe",
  "google",
  "microsoft",
  "anthropic",
  "tavily",
  "mapbox",
  "carto",
  "openstreetmap",
] as const;
export type SubprocessorId = (typeof SUBPROCESSOR_IDS)[number];

/** Who opens the connection: our servers, or the user's browser. */
export type SubprocessorSide = "server" | "browser";

export interface Subprocessor {
  id: SubprocessorId;
  name: string;
  /** One sentence, rendered verbatim. */
  purpose: string;
  /**
   * `null` when the service always uses it. Otherwise the condition that
   * brings it into play, rendered as its own sentence — "Used <usedWhen>." —
   * so it is lower-case with no period.
   */
  usedWhen: string | null;
  /** Which guard proves it's still reached. Not rendered. */
  reachedBy: readonly SubprocessorSide[];
}

export const SUBPROCESSORS: readonly Subprocessor[] = [
  {
    id: "aws",
    name: "Amazon Web Services (AWS)",
    purpose:
      "Cloud hosting and storage, and delivery of invitation and account emails, in the United States (us-east-1) region where the Service runs.",
    usedWhen: null,
    // The browser PUTs uploaded files to the upload bucket through a
    // presigned URL (#1285).
    reachedBy: ["server", "browser"],
  },
  {
    id: "auth0",
    name: "Auth0",
    purpose: "Identity and authentication (sign-in and account identity).",
    usedWhen: null,
    reachedBy: ["server", "browser"],
  },
  {
    id: "stripe",
    name: "Stripe",
    purpose: "Payment processing and subscription billing for paid plans.",
    usedWhen: null,
    reachedBy: ["server"],
  },
  {
    id: "google",
    name: "Google",
    purpose:
      "OAuth-based connectors such as Google Sheets, within the access you grant.",
    usedWhen: "only for the sources you explicitly connect",
    reachedBy: ["server", "browser"],
  },
  {
    id: "microsoft",
    name: "Microsoft",
    purpose:
      "OAuth-based connectors such as Microsoft Excel workbooks, within the access you grant.",
    usedWhen: "only for the sources you explicitly connect",
    reachedBy: ["server"],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    purpose:
      "The AI model provider behind the Service's AI features: portal answers, charts, reading spreadsheets and API responses, and view filter suggestions. The inputs each feature needs, which can include your records' values, are sent to generate a response.",
    usedWhen: null,
    reachedBy: ["server"],
  },
  {
    id: "tavily",
    name: "Tavily",
    purpose: "Web search.",
    usedWhen: "when a portal question uses the web-search tool",
    reachedBy: ["server"],
  },
  {
    id: "mapbox",
    name: "Mapbox",
    purpose: "Geocoding addresses and coordinates.",
    usedWhen: "when a portal question uses a geocoding tool",
    reachedBy: ["server"],
  },
  {
    id: "carto",
    name: "CARTO",
    purpose:
      "Basemap tiles behind portal maps, loaded by your browser; it receives your IP address and the map area on screen, never your records.",
    usedWhen:
      "when you view a map in a portal, unless the deployment replaces or turns off the basemap",
    reachedBy: ["browser"],
  },
  {
    id: "openstreetmap",
    name: "OpenStreetMap Foundation",
    purpose:
      "Basemap tiles for maps that use the OpenStreetMap style, loaded by your browser; it receives your IP address and the map area on screen, never your records.",
    usedWhen:
      "when a map uses the OpenStreetMap basemap, unless the deployment replaces or turns off the basemap",
    reachedBy: ["browser"],
  },
];

export const WEBHOOK_NOT_SUBPROCESSOR_NOTE =
  "Any custom webhook tool you register sends data to the endpoint you host and control; that endpoint is your responsibility, not a Portals AI subprocessor.";

/**
 * #1181, the AI model control epic's Decision 10: an AI provider account an
 * organization connects is processed under the organization's own agreement
 * with that provider, so it isn't listed as our subprocessor. DRAFT wording
 * (#1182): unlike a webhook, our servers send the data, on the organization's
 * instruction; the owner updates this after counsel's review.
 */
export const ORG_PROVIDER_NOT_SUBPROCESSOR_NOTE =
  "If your organization connects its own AI provider account, Portals AI sends the inputs of the AI features your organization moves onto that account to that provider, on your organization's instruction and under your organization's own agreement with it. That provider is your organization's, not a Portals AI subprocessor.";

export const RESIDENCY_SUBPROCESSOR_NOTE =
  "This list covers the hosted service. A residency deployment, which runs in your own cloud account, uses the providers you configure for it, and its deployment review record lists them.";
