import { ApplicationRoute } from "./routes.util";

// ── Step shape ──────────────────────────────────────────────────────

export interface GettingStartedStep {
  title: string;
  description: string;
  ctaLabel: string;
  ctaRoute: ApplicationRoute;
}

// ── Steps (audit: connect data → map fields → create station → register
//   custom toolpacks (optional) → launch a portal)

export const GETTING_STARTED_STEPS: GettingStartedStep[] = [
  {
    title: "Connect a data source",
    description:
      "Pick a connector definition from the catalog — like a file upload, Google Sheets, or a REST API — and configure it with your file or credentials. The result is a connector instance you can use across stations.",
    ctaLabel: "Go to Connectors",
    ctaRoute: ApplicationRoute.Connectors,
  },
  {
    title: "Map your fields",
    description:
      "Open the entity for your new connection and map each raw field to a shared column definition. Field mappings are what let different sources speak the same vocabulary.",
    ctaLabel: "Go to Entities",
    ctaRoute: ApplicationRoute.Entities,
  },
  {
    title: "Create a station",
    description:
      "Bundle the connector instances, views and tool packs one kind of work needs — for example data query and statistics for analysis. Keep unrelated work in separate stations: a new organization starts with Administrate (members, access and tags) and Playground (the Sandbox data) as examples. Both start with the Help pack for questions about how Portals works. A station is the workspace a portal runs against.",
    ctaLabel: "Go to Stations",
    ctaRoute: ApplicationRoute.Stations,
  },
  {
    title: "Register custom toolpacks (optional)",
    description:
      "Toolpacks are bundles of tools — individual functions the assistant calls during a portal session. Built-in packs cover most analytical work; register a custom toolpack when your domain needs something specific (a risk-scoring algorithm, an LTV model, a domain-specific anomaly detector). Best practices: keep each pack small and focused on a single domain (a 'customer_intel' pack, a 'finance_ops' pack — not one mega-pack), and only attach the packs a station absolutely needs. Every tool in an enabled pack sits in the model's context window for every portal turn, so smaller packs mean faster, cheaper, and more accurate responses. Note: prefer connectors for raw data storage and lookup — they materialize data into entity records the data-query toolpack already knows how to query. Reach for tools when the answer needs computation, not retrieval.",
    ctaLabel: "Go to Toolpacks",
    ctaRoute: ApplicationRoute.Toolpacks,
  },
  {
    title: "Launch a portal",
    description:
      "Type a question in the dashboard's start box, pick a station, and press Enter: a portal launches with the assistant already answering. Or press Launch on one of your favorite stations under the start box to launch an empty portal there. From any other page, Launch Portal at the top launches a portal session: on a station's page it launches in that station; elsewhere it uses the station you used last, and its menu lists your favorite stations and Choose station…. To continue a conversation, pick a recent portal in the start box, or use Open Portal at the top of that menu or on a station's page. Pin any results worth keeping, and star the ones you want as live tiles on your dashboard.",
    ctaLabel: "Go to Stations",
    ctaRoute: ApplicationRoute.Stations,
  },
];
