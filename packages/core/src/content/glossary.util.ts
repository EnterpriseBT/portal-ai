/**
 * The product glossary — the canonical vocabulary, shared by the in-app Help
 * view and the public marketing site (#311).
 *
 * Moved here from `apps/web/src/utils` so both surfaces name a concept the
 * same way. `pageRoute` stays in the type but carries NO values here: a
 * route into the authenticated app is meaningless to an anonymous visitor,
 * and importing `ApplicationRoute` would couple this package to the web
 * app's router. `apps/web` re-attaches the routes at read time via
 * `withPageRoutes` (`utils/glossary-routes.util.ts`).
 *
 * Pure data consumed at build time by a static site with no bundler
 * assumptions: it imports only its categories from `help-categories.util`,
 * which stay apart so the app's entry chunk can use them without this text
 * (#1369).
 */

import { GlossaryCategory } from "./help-categories.util.js";

// ── Entry shape ─────────────────────────────────────────────────────

export interface GlossaryEntry {
  term: string;
  category: GlossaryCategory;
  definition: string;
  example?: string;
  relatedTerms?: string[];
  pageRoute?: string;
  /**
   * #1049: words people use for this term that it doesn't contain ("single
   * sign-on" for SSO). Help search weighs them like the term itself.
   */
  aliases?: string[];
}

// ── Dataset ─────────────────────────────────────────────────────────

export const GLOSSARY_ENTRIES: GlossaryEntry[] = [
  // Data Sources
  {
    term: "Connector Definition",
    category: GlossaryCategory.DataSources,
    definition:
      "A blueprint describing a type of data source you can connect to — File Upload (CSV and Excel files), Google Sheets, Excel on OneDrive, or an API (REST or GraphQL).",
    example:
      "The File Upload connector definition is the template; you can create many file-upload connector instances from it.",
    relatedTerms: ["Connector Instance", "Connector Entity"],
    // #1164: the API connector, by the names people use for it.
    aliases: ["API connector", "REST", "GraphQL", "web API"],
  },
  {
    term: "Connector Instance",
    category: GlossaryCategory.DataSources,
    definition:
      "A live connection to one of your data sources, created by configuring a connector definition with your credentials or files. Star one you use often to make it one of your favorites.",
    example:
      'You upload a CSV of customer data — that creates a connector instance named "Q1 Customers CSV".',
    relatedTerms: ["Connector Definition", "Connector Entity", "Station"],
  },
  {
    term: "Connector Entity",
    category: GlossaryCategory.DataSources,
    definition:
      "A single data object (table, sheet, or collection) exposed by a connector instance.",
    example:
      "An Excel workbook connector instance might expose Customers, Orders, and Products as separate connector entities, one per sheet region.",
    relatedTerms: ["Connector Instance", "Entity Record", "Field Mapping"],
  },
  {
    term: "Entity Record",
    category: GlossaryCategory.DataSources,
    definition:
      "A single row of data inside a connector entity — one customer, one order, one transaction.",
    example:
      "Each row in your customers CSV becomes one entity record under the Customers connector entity.",
    relatedTerms: ["Connector Entity", "Normalized Data", "Sync"],
  },
  {
    term: "Sync",
    category: GlossaryCategory.DataSources,
    definition:
      "Pulling the latest data from a connector into Portals AI so your entities stay current. A sync runs when you start it; while it runs, the connector's entities are locked from edits.",
    example:
      'Click "Sync" on a connector instance to fetch any new or changed records from the source.',
    relatedTerms: ["Connector Instance", "Entity Record", "Job"],
  },
  // Data Modeling
  {
    term: "Column Definition",
    category: GlossaryCategory.DataModeling,
    definition:
      "A reusable field specification — name, type, and validation rules — that your entities can map their fields to.",
    example:
      'Define an "email" column once with email-pattern validation, then map it across every entity that has email data.',
    relatedTerms: ["Field Mapping", "Data Types", "Validation Pattern"],
  },
  {
    term: "Field Mapping",
    category: GlossaryCategory.DataModeling,
    definition:
      "A link between a raw field on a connector entity and a shared column definition, so different sources can be normalized to the same shape.",
    example:
      'Map the "Email Address" field from your CRM and the "email" field from your CSV to the same email column definition.',
    relatedTerms: ["Column Definition", "Connector Entity", "Normalized Data"],
  },
  {
    term: "Data Types",
    category: GlossaryCategory.DataModeling,
    definition:
      "The supported value types for a column definition: string, number, boolean, date, datetime, enum, json, array, reference, reference-array, and geometry.",
    example:
      'A "price" column uses the number type; a "tags" column uses the array type; a "boundary" column uses the geometry type.',
    relatedTerms: ["Column Definition", "Validation Pattern", "Geometry"],
  },
  // #1349: a number column's decimal places and unit.
  {
    term: "Decimal Places",
    category: GlossaryCategory.DataModeling,
    definition:
      "How many digits after the point a number column keeps, from 0 to 12, or exact as given when unset. Values are stored exactly, never through a rounded floating-point number, with up to 28 digits before the point. A value with more places than the column keeps is rounded to the nearest, and a tie goes to the even digit. Changing a column's decimal places re-checks its stored values from their source and rounds them to the new places; that needs permission to edit the column definition.",
    example:
      "With 2 decimal places, 2.345 is stored as 2.34 and 2.355 as 2.36, so ties don't all round up and push a total upward.",
    relatedTerms: ["Unit", "Column Definition", "Data Types"],
    aliases: [
      "scale",
      "precision",
      "rounding",
      "decimals",
      "round half even",
      "banker's rounding",
    ],
  },
  {
    term: "Unit",
    category: GlossaryCategory.DataModeling,
    definition:
      "What a number column's values count: a currency, such as US dollars; a named unit, such as square feet; or a currency per named unit, such as US dollars per square foot. It shows wherever the values appear, in records, tables, charts and the assistant's answers. A unit is a label: nothing is converted, and a column has one unit, so data that mixes currencies or units needs cleaning into one per column. Built-in units and every currency are always available. Your organization's own units are in Settings → Units, where anyone with permission to change organization settings adds, renames or deletes them; a unit a column uses can't be deleted. A value the assistant calculates, such as a total or a ratio, shows a unit only when it's read straight from a column, because the platform never guesses one.",
    example:
      "An asking rent column with the unit USD / sq ft shows 32.5 as $32.50 / sq ft. Changing its unit to EUR / sq ft shows the same 32.5 as €32.50 / sq ft: the value isn't converted.",
    relatedTerms: ["Decimal Places", "Column Definition"],
    aliases: [
      "currency",
      "set a currency",
      "units",
      "unit of measure",
      "measurement unit",
      "dollars",
      "square feet",
      "money",
    ],
  },
  {
    term: "Geometry",
    category: GlossaryCategory.DataModeling,
    definition:
      "A column type holding a shape — a point, line, or polygon — in the WGS84 (EPSG:4326) coordinate system. Imported geometry (e.g. an ArcGIS parcel boundary) is normalized to this type so it can be queried spatially and drawn on a map. Shapes are flat: a height in the source is dropped.",
    example:
      "A parcels entity has a `boundary` geometry column; the agent computes areas with PostGIS `ST_*` SQL and renders it as a map visualization.",
    relatedTerms: ["Data Types", "Map Visualization", "Column Definition"],
  },
  {
    term: "Validation Pattern",
    category: GlossaryCategory.DataModeling,
    definition:
      "A regular expression that incoming values must match for a record to be considered valid.",
    example:
      "An email column might use the pattern `^[^@]+@[^@]+\\.[^@]+$` to reject malformed addresses.",
    relatedTerms: ["Column Definition", "Normalized Data"],
  },
  {
    term: "Canonical Format",
    category: GlossaryCategory.DataModeling,
    definition:
      "The form a column's values are written in at the source, such as a date written month first. It's how they're read when they arrive, and the form the assistant writes them in. It doesn't change how they're shown: every date in the app reads the same way, such as 13 Apr 2026.",
    example:
      'With a canonical format of MM/dd/yy, "4/13/26" is read as 13 April 2026, and shown as 13 Apr 2026.',
    relatedTerms: ["Column Definition", "Normalized Data", "Time Zone"],
  },
  {
    term: "Primary Key",
    category: GlossaryCategory.DataModeling,
    definition:
      "The field on a connector entity that uniquely identifies each record.",
    example: 'A Customers entity might use "customer_id" as its primary key.',
    relatedTerms: ["Connector Entity", "Entity Record"],
  },
  {
    term: "Normalized Data",
    category: GlossaryCategory.DataModeling,
    definition:
      "Record values transformed through field mappings and column definitions, so every source speaks the same vocabulary.",
    example:
      "After normalization, a CRM contact and a CSV row both surface their email under the same shared field.",
    relatedTerms: ["Field Mapping", "Column Definition", "Canonical Format"],
  },

  // Organization
  {
    term: "Entity Group",
    category: GlossaryCategory.Organization,
    definition:
      "A bundle of related connector entities from different sources, linked by a shared field so you can analyze them as one population.",
    example:
      "Group your CRM Contacts and your support tool Users together so the same person appears once across both sources.",
    relatedTerms: ["Entity Group Member", "Link Field", "Overlap Preview"],
  },
  {
    term: "Entity Group Member",
    category: GlossaryCategory.Organization,
    definition:
      "An individual connector entity that belongs to an entity group.",
    example:
      'Inside the "People" entity group, both the CRM Contacts entity and the support Users entity are members.',
    relatedTerms: ["Entity Group", "Link Field"],
  },
  {
    term: "Link Field",
    category: GlossaryCategory.Organization,
    definition:
      "The field used to match records across the members of an entity group — typically a shared identifier such as email.",
    example:
      'Use "email" as the link field so the same person in your CRM and your billing system can be recognized as one.',
    relatedTerms: ["Entity Group", "Entity Group Member", "Overlap Preview"],
  },
  {
    term: "Tag",
    category: GlossaryCategory.Organization,
    definition:
      "A color-coded label you attach to entities, stations, pinned results, connectors and views to group them and filter their lists. In the command palette, type # and a tag's name to find everything carrying it; on the dashboard, Browse by tag lists your tags, and pressing one lists everything you can see that carries it. With the Tags tool pack, the assistant can create, edit and delete tags and add or remove them on objects in a portal session, with your permissions.",
    example:
      'Tag the stations, views and connectors your finance team uses with a green "Finance" tag, then filter each list to it in one click.',
    relatedTerms: [
      "Connector Entity",
      "Station",
      "Pinned Result",
      "Connector Instance",
      "Curated View",
    ],
  },
  {
    term: "Favorite",
    category: GlossaryCategory.Organization,
    definition:
      "A station, pinned result, view or connector you starred. Favorites are personal: only you see them, and starring needs only access to see the item. Each of those lists has a Favorites button, marked with a star, that shows just your favorites without changing the order. Every favorite is listed in the Favorites group in the sidebar, sorted by name, so it's one click away on any page. Favorite stations are also listed in the Launch Portal menu at the top of every page, and every favorite is listed first in the command palette. Deleting an item removes it from everyone's favorites.",
    example:
      "Star the three stations you open every morning, then press Favorites on the Stations page to see just those.",
    relatedTerms: [
      "Station",
      "Pinned Result",
      "Curated View",
      "Connector Instance",
      "Tag",
    ],
    aliases: ["star", "starred", "favourite"],
  },
  {
    term: "Command Palette",
    category: GlossaryCategory.System,
    definition:
      "The search box at the top of every page, also opened with ⌘K on a Mac or Ctrl+K elsewhere. It lists your favorites, your latest portals, the items you opened recently and actions such as launching a portal or a new station, and finds stations, pinned results, views, connectors, entities and your portals by name. Start with # to find items by tag. It only ever shows what you have access to.",
    example:
      "Press Ctrl+K, type “q3” and press Enter to open the Q3 orders view, or type #finance to see everything tagged Finance.",
    relatedTerms: ["Favorite", "Tag", "Station", "Portal"],
    aliases: [
      "search",
      "quick search",
      "keyboard shortcut",
      "ctrl k",
      "cmd k",
      "command k",
      "quick actions",
    ],
  },
  {
    term: "Overlap Preview",
    category: GlossaryCategory.Organization,
    definition:
      "A summary of how many records match between the members of an entity group, based on the link field.",
    example:
      "An overlap preview might show that 78% of CRM contacts are also present in your billing system.",
    relatedTerms: ["Entity Group", "Link Field"],
  },

  // Analytics
  {
    term: "Station",
    category: GlossaryCategory.Analytics,
    definition:
      "A workspace that groups views, connector instances and tool packs so you can work with them in a portal. Scope a station to one set of goals or tasks and attach only what that work needs: unrelated connectors and tool packs don't share a station. New organizations start with two examples: Administrate, the default, with the member, access and tag tools and no data, and Playground, with the Sandbox connector and the packs to build, share and query entities and views. Both also start with the Help pack, so you can ask how Portals works on either. Views and connectors are attached independently; anyone who can edit the station can attach any view or connector they can read. Views can be attached when creating or editing the station, or by the assistant with the Curated Views tool pack. Star one you use often to make it one of your favorites.",
    example:
      'Create a "Sales" station with your "Open deals" and "Invoices" views, your CRM connector, and the statistics tool pack.',
    relatedTerms: ["Curated View", "Connector Instance", "Tool Pack", "Portal"],
    aliases: ["create a station", "new station", "set up a station"],
  },
  {
    term: "Curated View",
    category: GlossaryCategory.Analytics,
    definition:
      "A named, filtered window onto one entity's records: a chosen set of columns and an optional row filter. Create one on the Views page, or from the entity's own page with Create view. Views are attached to stations, and a portal session queries the attached views the user has read access to. A view someone can't read still shows on the station, locked, so it's clear it's there. With the Curated Views tool pack, the assistant can create, edit, delete and share views in a session, and attach a view to a station, its own session's station included, so a view it just created can be queried straight away. Attaching needs permission to edit the station. Star one you use often to make it one of your favorites.",
    example:
      'An "Active customers" view over the Customers entity, showing only name, region and plan for rows where status is active.',
    relatedTerms: [
      "Station",
      "Connector Instance",
      "Connector Entity",
      "Policy",
      "Advanced Filter",
    ],
  },
  {
    term: "Advanced Filter",
    category: GlossaryCategory.Analytics,
    definition:
      "A view's row filter written as a SQL condition instead of with the builder, for what the builder can't express: distances between places, values inside JSON, or one column compared with another. It's a single condition over the entity's own columns, checked when you save it: it can't read other tables or call functions outside an allowed set, and it runs with the same access limits as the view itself. Describe the rows you want to get a suggested filter, and preview the rows it selects before saving. The columns it uses can't be deleted or renamed while the view uses them. Needs write on the view and a plan that includes advanced filters; if a plan stops including them, existing filters keep working but can't be edited until it does.",
    example:
      "ST_DWithin(location, ST_SetSRID(ST_MakePoint(-71.06, 42.36), 4326), 0.02) AND payload->>'status' = 'active' keeps active parcels near downtown Boston.",
    relatedTerms: ["Curated View", "Connector Entity", "Plan Entitlement"],
  },
  {
    term: "Tool",
    category: GlossaryCategory.Analytics,
    definition:
      "A single function the assistant can call during a portal session — for example, `hypothesis_test`, `regression`, or a custom `lookup_company`. Tools come grouped into toolpacks; a station decides which toolpacks are enabled, which determines the set of tools the model can choose from on each turn. Tools shine for analytical work over the station's data: statistical tests, clustering, regressions, forecasts. Financial math, ratios and period functions are built into SQL instead (see Function Library). Use connectors for data storage and lookup; reach for tools when the answer requires computation, not retrieval.",
    example:
      "Inside a portal session, the assistant calls the `hypothesis_test` tool to compare two groups in an entity, then `visualize_d3` to render the result as an interactive chart.",
    relatedTerms: ["Tool Pack", "Custom Toolpack", "Connector Instance"],
  },
  {
    term: "Tool Pack",
    category: GlossaryCategory.Analytics,
    definition:
      "A bundle of related tools the assistant can use in a portal session. Toolpacks are the *unit you enable on a station*; tools are the *individual functions* inside them. Built-in packs cover data querying, statistics, regression, web search, entity management, access & roles, members (invitations, removals, roles and seats), curated views, tags (create, edit, delete and apply tags), visualization, GIS (maps and geocoding), and Help, which answers questions about how Portals works in a session. Organizations can also register custom packs that call out to their own webhook services. Every tool inside an enabled pack costs context-window budget on every portal turn — keep packs small and focused on a single domain, and only attach the packs a station absolutely needs (see Station for scoping a station to one kind of work).",
    example:
      "Enable the regression tool pack on a station so the assistant has the `regression`, `logistic_regression`, and `forecast` tools available for trend and prediction questions.",
    relatedTerms: ["Tool", "Station", "Portal", "Custom Toolpack"],
  },
  {
    term: "Plan Entitlement",
    category: GlossaryCategory.Analytics,
    definition:
      'Which tool packs and AI models your subscription plan includes. Every plan includes each AI feature\'s standard model, and higher plans include more models on our hosted service (see "Which AI models does my plan include?" in the FAQ). For tool packs, a station can be *configured* with a pack that your plan doesn\'t include — usually because the plan changed after the station was set up — and that pack goes **inactive** rather than being removed: it stays attached, is marked "Inactive on your plan" wherever it appears, and its tools are simply absent from portal sessions. The assistant is told the difference, so it will say a capability isn\'t included in your plan instead of reporting it as missing from the product. Nothing is deleted by a downgrade, and nothing needs re-attaching after an upgrade — the pack becomes live again in the next portal session.',
    example:
      "A station shows a dashed, greyed-out `gis` chip badged \"Inactive on your plan\". Asked to map records there, the assistant says mapping isn't included in the current plan and links to Settings → Subscription & Billing. Upgrading makes the same station's pack live again with no edit.",
    relatedTerms: ["Tool Pack", "Station", "Portal"],
  },
  {
    term: "AI Model",
    category: GlossaryCategory.Analytics,
    definition:
      "The model a Portals AI feature runs on: the portal assistant, the chart builder, spreadsheet reading, and the connector and view suggestions each call one. Your plan sets which models each feature may use, and Settings → Organization → AI models shows and changes them. Each AI result is labelled with the model that produced it and the account it ran on, and the label links to those settings.",
    example:
      'A chart reads "Written by Claude Opus 4.8 · Portals AI" under its summary. Opening the label shows the chart builder\'s model in Settings, where it can be changed or set back to the model marked (default).',
    relatedTerms: ["Plan Entitlement", "Portal"],
    aliases: ["ai model", "llm", "model", "claude"],
  },
  {
    term: "Provider Account",
    category: GlossaryCategory.Analytics,
    definition:
      "Your organization's own account with an AI model provider, saved in Settings → Organization → AI models on plans that include it: an Anthropic account on our hosted service, and on a self-hosted installation also OpenAI, Amazon Bedrock, Azure OpenAI or Google Vertex AI, as its administrator allows. Each AI feature runs either on Portals AI's account or on one of your provider accounts, chosen per feature; on yours, the provider bills you for its usage. Keys are tested before they're saved, stored encrypted and shown only masked. A feature on your account never runs on ours instead: if the provider refuses the key, the feature pauses until the key is replaced or the feature moves.",
    example:
      'An organization saves "Acme Anthropic key" and moves the portal assistant onto it. Its answers are labelled "Claude Sonnet 4.6 · Acme Anthropic key", and the other features keep running on Portals AI\'s account.',
    relatedTerms: ["AI Model", "Plan Entitlement"],
    aliases: ["provider account", "own api key", "byok", "bring your own key"],
  },
  {
    term: "Custom Toolpack",
    category: GlossaryCategory.Analytics,
    definition:
      "A user-registered toolpack backed by your organization's webhook endpoints. Define a schema endpoint (lists the tools and their input schemas), a runtime endpoint (the assistant POSTs `{tool, input}` here per call), and an optional metadata endpoint (docs and examples). Once registered, attach the pack to any station the same way you enable a built-in pack. Custom toolpacks are most useful for *analytical* operations specific to your domain — a credit-risk algorithm, an LTV model, a domain-specific anomaly detector. For raw data storage and lookup, prefer connectors: connectors materialize data into entity records that the data-query toolpack can already SELECT against, without burning context window on per-record lookups. Every outbound call is HMAC-signed with a per-toolpack secret so your server can cryptographically verify the request came from us — see the **Signing Secret** entry for the wire format.",
    example:
      'Register a "customer_intel" pack with a `score_churn_risk` tool that calls your in-house ML service. Attach it to your retention station and the assistant can compute risk scores mid-session — something a SQL query alone can\'t do.',
    relatedTerms: ["Tool", "Tool Pack", "Station", "Portal", "Signing Secret"],
    aliases: [
      "write my own tool",
      "build my own tool",
      "custom tool",
      "webhook tool",
    ],
  },
  {
    term: "Signing Secret",
    category: GlossaryCategory.Analytics,
    definition:
      "A per-toolpack HMAC secret (`whsec_*` prefix, 32 random bytes) used to sign every outbound webhook call. The register dialog generates one for you: set it in your toolpack server's environment before you register, so your server can verify every request, including the schema and metadata fetches made during registration. The secret is encrypted at rest; subsequent reads only confirm presence, never plaintext. To re-view a secret, rotate it from the toolpack's edit dialog: a fresh value is generated, the old one is invalidated immediately, and the new plaintext is shown once.\n\nEvery outbound call carries three headers:\n\n```\nX-Portalai-Timestamp: <unix-seconds>\nX-Portalai-Webhook-Id: <uuid>\nX-Portalai-Signature: v1=<hex>\n```\n\nThe signature is `HMAC-SHA256` over the string `<timestamp>.<webhook-id>.<body>` (empty body for GETs). Your server should reject requests where the timestamp is more than 300 seconds old (replay window) or where the recomputed signature doesn't match using a constant-time comparison.\n\nVerify every request, `GET`s included. If your server rejects the registration fetch (401 or 403), registration fails with `TOOLPACK_SIGNATURE_REJECTED` and nothing is registered: check that the secret on your server matches the one in the dialog.",
    example:
      "Copy the `whsec_...` secret the register dialog generated into your server's environment (e.g. `TOOLPACK_SIGNING_SECRET`), then register, and verify every incoming request before processing — recompute the HMAC over `<ts>.<id>.<rawBody>` and compare with `crypto.timingSafeEqual` (Node) / `hmac.compare_digest` (Python) / `hmac.Equal` (Go).",
    relatedTerms: ["Custom Toolpack", "Tool Pack"],
  },
  {
    term: "Portal",
    category: GlossaryCategory.Analytics,
    definition:
      "A chat session where you ask questions about the data in a station; the assistant answers using the station's tool packs. Launch one from the dashboard with your first question, or with Launch Portal at the top of any page. To continue one, use Open Portal: the top of that menu, a station's page and the command palette list your latest portals, and the dashboard's start box can send a question into one. A portal is only as good as the data behind it: the assistant answers from the records a station has actually imported, not from general knowledge, so a station with no connected source — or one whose records haven't been imported yet — can only answer in generalities. Ask about one thing at a time, too. A narrow question routes cleanly to the right tool; a compound one gives the assistant several jobs at once and no clear place to start. A portal is private to the person who started it: anyone else sees it only if they've been granted access to portals.",
    example:
      'Launch a portal on the Sales station and ask, "What was last quarter\'s revenue by region?"',
    relatedTerms: [
      "Station",
      "Portal Message",
      "Portal Result",
      "Entity Record",
      "Connector Instance",
      "Tool Pack",
    ],
  },
  {
    term: "Portal Message",
    category: GlossaryCategory.Analytics,
    definition:
      "A single user prompt or assistant reply within a portal session. Word your prompts in the station's own vocabulary: name entities, columns, and values the way they appear in your data, because the assistant matches what you ask against the station's actual schema. Asking for \"churn by plan tier\" works when those are the real names; when the column is called subscription level, say that instead.",
    example:
      "Each question you type and each answer you receive is a portal message.",
    relatedTerms: ["Portal", "Portal Result", "Station", "Entity Record"],
  },
  {
    term: "Portal Result",
    category: GlossaryCategory.Analytics,
    definition:
      "A piece of structured output — a chart, table, or text block — produced by the assistant in a portal message. Treat the ones worth keeping as durable output rather than chat history: pin a result and it stays on the Pinned Results page (and on the dashboard when you star it), and pinned charts and tables reload live data when you open them instead of freezing the numbers from the day you asked.",
    example:
      "A revenue chart returned by the assistant is a portal result that you can pin for later.",
    relatedTerms: ["Portal", "Portal Message", "Pinned Result"],
  },
  {
    term: "Query Handle",
    category: GlossaryCategory.Analytics,
    definition:
      "A lightweight reference to a result set that's too large to show inline. Small results come back in the message directly; larger ones return a handle, and the full rows stream into the table or chart without the assistant having to read them all. A table pages, searches and sorts through every row; a chart or map draws at most the first 100,000 and says how many there are in all.",
    example:
      "Asking for every order returns a query handle — the table loads all rows, while the assistant only keeps a small preview for follow-up questions.",
    relatedTerms: ["Portal Result"],
  },
  {
    term: "Pinned Result",
    category: GlossaryCategory.Analytics,
    definition:
      "A portal result, saved view or entity you've saved for quick access from the Pinned Results page, and from the dashboard when you star it. Any durable answer pins — text, tables, charts, and maps — and so does a view or an entity, from the Pin action on its page, without the assistant. A pinned table, chart, or map keeps the query behind it, never a copy of the data, so opening it always shows live data; a pinned view or entity shows its current rows, and follows the view's filter if it changes. Everyone who can open a pin sees what it was made from, by name, even when they can't open that view or entity themselves. Whose data it shows is its data access: by default the person who pinned it, so everyone it's shared with sees their view. If that access is lost, the pin empties rather than showing anything stale. A result with no query behind it can't be pinned. Star one you use often to make it one of your favorites.",
    example:
      "Pin a quarterly-revenue chart and star it, so it shows on the dashboard with current numbers every time you open it.",
    relatedTerms: ["Portal Result", "Favorite", "Data Access"],
    aliases: ["pin a result", "save a result", "pin a view", "pin an entity"],
  },
  {
    term: "Data Access",
    category: GlossaryCategory.Analytics,
    definition:
      "Whose access a pinned table, chart, or map runs with, which decides the data everyone who opens it sees. It can be one person's (by default, whoever pinned it), a group's, or each viewer's own. A group's access keeps the pin working whoever joins or leaves the team, and everyone sees what the group can read. With each viewer, everyone sees only the data they can read themselves, from the views of it they can open. Change it from the pin's Data access action, which shows a sample of what the pin shows now and after before you confirm. Setting a person or a group needs permission to publish the pin, and a group must be one you belong to; setting each viewer needs permission to edit it.",
    example:
      "Set a pipeline chart to the West sales group's access, and it keeps showing the West pipeline to everyone it's shared with after its author moves teams.",
    relatedTerms: ["Pinned Result", "Each Viewer"],
    aliases: [
      "publish pin",
      "publish as group",
      "run as",
      "whose access",
      "pin runs as",
    ],
  },
  {
    term: "Each Viewer",
    category: GlossaryCategory.Analytics,
    definition:
      "A pin's data access that shows everyone their own data: each person who opens it sees only what they can read themselves. The pin's query runs against views of its data that the reader can open and that have every column it uses; when there's more than one, the pin's page lets each reader choose which view theirs comes from. Someone who can't read any such view sees that the pin's data isn't available to them.",
    example:
      "A pinned table of open deals set to each viewer shows each rep only the deals in the views they can read.",
    relatedTerms: ["Data Access", "Pinned Result"],
    aliases: ["run as each viewer", "viewer mode", "my own data"],
  },
  {
    term: "Visualization Widget",
    category: GlossaryCategory.Analytics,
    definition:
      "A live chart, map, or table the assistant builds from your data. It remembers the query behind it, so it can re-run for fresh data on its own when you come back to it — no need to ask again. You can also refresh it yourself any time with the refresh button. Every chart and map comes with a short description of what it plots: how many rows or features, and which fields, and a “Show data” button that opens the rows behind it as a table, so you can read it without seeing it. Charts are interactive from the start: hover or tab through one for each value's details, and show or hide series from its legend.",
    example:
      "Reopen yesterday's session and its revenue chart quietly reloads with today's numbers; a “Refresh” button and an “Updated … ago” note let you force and confirm a refresh. A table of the ten largest parcels re-runs the whole query, so a newly-largest parcel appears.",
    relatedTerms: ["Portal Result", "Query Handle"],
  },
  {
    term: "Map Visualization",
    category: GlossaryCategory.Analytics,
    definition:
      "An interactive map built from a spatial query — points, lines, or polygons styled by your data, with pan, zoom, and click-to-inspect. Features highlight under the pointer, and pressing a category in the legend hides or shows it. Produced by the GIS tool pack's map tool from a SQL query plus a declarative style; large results stream in as vector tiles.",
    example:
      "“Show all vacant parcels on a map, colored by zoning” renders an interactive map you can pan and click; clicking a parcel shows its address and class. Below the map, “Features in view” counts the parcels currently on screen; press “Show list” to list them and open any of them from the keyboard.",
    relatedTerms: ["Geometry", "Visualization Widget", "Tool Pack"],
  },
  {
    term: "Geocoding",
    category: GlossaryCategory.Analytics,
    definition:
      "Turning a text address into map coordinates (and the reverse — coordinates back into an address). When your data has addresses but no geometry, the assistant can geocode them into points so they can be mapped. A repeated address is served from a shared cache and costs nothing; a whole column is geocoded as a background job that writes a geometry column. Part of the GIS tool pack.",
    example:
      "A contacts entity has a “mailing address” column but no coordinates; geocoding it fills a geometry column with a point per contact, ready to plot.",
    relatedTerms: ["Geometry", "Map Visualization", "Tool Pack"],
  },

  // System
  {
    term: "Job",
    category: GlossaryCategory.System,
    definition:
      "A background task the platform runs on your behalf — a sync, a file import, a revalidation, a bulk geocode or transform, a bulk action, a long query, or deleting an entity's data. While a job runs, the data it works on is locked from edits.",
    example:
      "Re-validating an entity definition spawns a revalidation job that runs in the background while you keep working.",
    relatedTerms: ["Job Status", "Sync", "Data Lock"],
  },
  {
    term: "Bulk Action",
    category: GlossaryCategory.System,
    definition:
      "One action applied to many selected rows at once: deleting or editing records, adding or removing a role for members, removing members, or revoking or resending invitations. Select rows with the table's checkboxes, a whole page, or every record matching the list's search and filters. It runs as a background job and needs the same permission as the action on one row; a row it may not change is skipped and counted, not failed. The assistant can start one too.",
    example:
      "Filter a contacts entity to one region, select all matching records, and set their owner field in one edit.",
    relatedTerms: ["Job", "Data Lock", "Entity Record"],
  },
  {
    term: "Data Lock",
    category: GlossaryCategory.System,
    definition:
      "While a job works on some data, that data is read-only everywhere — in the app and for the assistant — so nothing changes underneath it. The affected pages say which job is running and which actions are paused; the lock lifts when the job finishes, fails, or is cancelled.",
    example:
      "During an import, the connector page says that sync, field edits, and delete are paused until the import finishes.",
    relatedTerms: ["Job", "Sync", "Capabilities"],
  },
  {
    term: "Job Status",
    category: GlossaryCategory.System,
    definition:
      "The current state of a job: pending, active, completed, failed, stalled, cancelled, or awaiting confirmation.",
    example:
      "A sync job moves from pending to active to completed once it finishes successfully.",
    relatedTerms: ["Job"],
  },
  {
    term: "Organization",
    category: GlossaryCategory.System,
    definition:
      "Your top-level workspace; everything you create — connectors, entities, stations, column definitions — belongs to your organization.",
    example:
      "Column definitions are shared across your whole organization, so every team uses the same vocabulary.",
    relatedTerms: ["Column Definition"],
  },
  {
    term: "Policy",
    category: GlossaryCategory.Organization,
    definition:
      "A named bundle of access rules (statements). Each statement allows or denies a verb (read, write, delete, share, …) on a resource type, optionally scoped to specific objects or to what you created. Every org has the built-in system policies; on plans with custom roles, anyone with permission to assign roles can author custom ones.",
    example:
      'An "Analysts" policy that allows read on all stations but write only on the ones you created.',
    relatedTerms: ["Role", "Group", "Permission Boundary"],
  },
  {
    term: "Role",
    category: GlossaryCategory.Organization,
    definition:
      "A named set of policies you assign to members. The three system roles — owner, admin, member — ship with every org; on plans with custom roles, anyone with permission to assign roles can create custom roles that bundle custom policies. You can share an item with a role, which reaches everyone who holds it. Everyone can see every role by default; a policy that denies reading a role hides it.",
    example:
      'A custom "Regional Analyst" role bundling a read-only analytics policy, assigned to several members.',
    relatedTerms: ["Policy", "Group"],
  },
  {
    term: "Group",
    category: GlossaryCategory.Organization,
    definition:
      "A collection of members that policies attach to; every member of the group inherits its policies. Groups make it easy to grant a set of people the same access — for example a region or a team. You can also share an item with a group, so whoever is in it has access, and whoever leaves loses it. Everyone can see every group by default; a policy that denies reading a group hides it, its members included.",
    example:
      'A "West Region" group whose members all inherit read access to the West sales view.',
    relatedTerms: ["Policy", "Role"],
  },
  {
    term: "Permission Boundary",
    category: GlossaryCategory.Organization,
    definition:
      "The guardrail on custom authoring: you can only grant access you hold yourself. It stops anyone from authoring a policy (or bundling one into a role/group) that would exceed their own permissions.",
    example:
      "Someone without permission to manage billing can't create a policy granting it, because they don't hold it themselves.",
    relatedTerms: ["Policy", "Role"],
  },
  {
    term: "Share",
    category: GlossaryCategory.Organization,
    definition:
      "Giving people access to one specific object — a station, a pinned result, or a curated view — without changing their roles. You can share with a member, the whole team, a group or a role, read-only or read & write; a share with a group or role follows who is in it. Sharing a curated view gives access to exactly the columns and rows it shows.",
    example:
      'Share the "Q3 Pipeline" station read-only with the Sales group so its members can launch portals on it but not change it.',
    relatedTerms: ["Station", "Curated View", "Pinned Result", "Capabilities"],
  },
  {
    term: "Capabilities",
    category: GlossaryCategory.Organization,
    definition:
      "What you can do with a particular object — read, write, delete, and for shareable objects share — worked out by the server from your roles, groups, policies, and shares. The app uses them to decide which actions to show: an action you aren't permitted is usually hidden, except a page's main action you could be given access to (like Create on a list page), which shows disabled with a note saying what access it needs; one your plan doesn't include points to billing; and one blocked by something temporary (like a running job) is disabled with the reason.",
    example:
      "A station shared with you read-only shows no Edit or Delete, because your capabilities on it are read only.",
    relatedTerms: ["Share", "Policy", "Role", "Data Lock"],
  },
  {
    term: "Invitation",
    category: GlossaryCategory.Organization,
    definition:
      "How a new member joins an organization: someone with permission to invite members creates an invitation for an email address and a role. Portals AI emails the invitation link to that person, or, if you untick the email option or email isn't available, gives you the link to share yourself. They accept it by signing in with that email. The link is shown once, and an invitation expires after 7 days if it isn't accepted. Settings → Members shows whether each invitation's email was delivered.",
    example:
      "Invite a colleague from Settings → Members with Email the invitation ticked; they get the link by email and join with the role you chose once they sign in.",
    relatedTerms: ["Organization", "Role"],
  },
  {
    term: "Activity Log",
    category: GlossaryCategory.Organization,
    definition:
      "The organization's security audit log: sign-ins, member and role changes, shares, and other security-relevant actions, each with who did it and when. Shown on the Settings → Activity tab to anyone with permission to read the audit log, and kept for about 24 months.",
    example:
      "Check the Activity tab to see who changed a member's role last week.",
    relatedTerms: ["Organization", "Role", "Share"],
  },
  {
    term: "SSO",
    category: GlossaryCategory.Organization,
    definition:
      "Single sign-on: signing in through your organization's own identity provider (for example Okta or Microsoft Entra ID) instead of a Google account. Choose Sign in with SSO on the sign-in page and enter your work email. Set up with the Portals AI team for organizations that need it; members still need an invitation to join.",
    example:
      "With SSO set up, your team signs in with their company accounts and you manage access in your own identity provider.",
    relatedTerms: ["Organization", "Invitation"],
  },
  {
    term: "Subscription Plan",
    category: GlossaryCategory.System,
    definition:
      "The plan your organization is on, which sets its monthly usage allocations and its portal-session send ceiling (a per-minute/per-day fair-use bound that never consumes credits). Anyone with permission to manage billing can upgrade to a paid plan from Settings → Subscription & Billing; payment is handled by Stripe's secure checkout.",
    example:
      "Upgrading from Standard to a paid plan raises your monthly metered and expensive usage allocations.",
    relatedTerms: ["Organization", "Billing Portal"],
  },
  {
    term: "Billing Portal",
    category: GlossaryCategory.System,
    definition:
      "A secure Stripe-hosted page where anyone with permission to manage billing manages the subscription — changing plans, updating payment methods, viewing invoices, and cancelling. Opened from Settings → Subscription & Billing once subscribed.",
    example:
      "To switch plans or update your card, open Manage subscription — everything happens in the billing portal, and your plan here updates automatically.",
    relatedTerms: ["Subscription Plan", "Organization"],
  },
  // #1350: the organization's own calendar.
  // #1407: which zone a time is shown in.
  {
    term: "Time Zone",
    category: GlossaryCategory.Organization,
    definition:
      "Every time in the app names its time zone, beside it or in its column heading: 21 Dec 2026, 14:30 EST. Times you look at, such as when a record changed or a job ran, are in your browser's time zone, so people in different places each see their own. Calendars, periods, what counts as today and the assistant's queries use the organization's time zone, set in Settings → Organization by someone with permission to change organization settings. A date without a time, such as a due date, is the same everywhere. If the organization's time zone isn't one the app recognises, its times show in UTC.",
    example:
      "A job that ran at 09:30 EST in New York shows as 23:30 JST to someone in Tokyo. Both see the same quarter, because quarters follow the organization's time zone.",
    relatedTerms: ["Fiscal Year", "Period Set", "Canonical Format"],
    aliases: ["timezone", "UTC", "local time", "time zone setting", "clock"],
  },
  {
    term: "Fiscal Year",
    category: GlossaryCategory.Organization,
    definition:
      "The year your organization reports by: twelve months from a start of its own, or 52 or 53 weeks ending near a fixed day for a retail calendar. Until one is set it's the calendar year. Someone with permission to change organization settings sets it in Settings → Calendar, by marking a period set of whole years. Period sets that follow the fiscal year, such as fiscal quarters, move when it changes, and the assistant resolves FY2027 or last fiscal quarter against it.",
    example:
      "A fiscal year starting 1 February, named by the year it ends in: FY2026 runs from 1 February 2025 to 31 January 2026.",
    relatedTerms: ["Period Set"],
    aliases: ["financial year", "fiscal calendar", "accounting year", "FY"],
  },
  {
    term: "Period Set",
    category: GlossaryCategory.Organization,
    definition:
      "A named way of dividing time into periods: months or weeks that repeat each year, such as quarters or a 4-4-5 retail calendar; a repeating cycle, such as two-week sprints; or a list of dated periods, such as a goal window. Every organization has the calendar year, quarter and month built in. Your own sets are in Settings → Calendar, where anyone in the organization can view their periods. The assistant finds a period by its set and name.",
    example:
      '"Sprints" divides time into 14-day periods from 8 January 2025, named Sprint 1, Sprint 2 and so on.',
    relatedTerms: ["Fiscal Year"],
    aliases: [
      "retail calendar",
      "4-4-5",
      "sprints",
      "custom quarters",
      "custom periods",
      "fiscal quarters",
    ],
  },
  // #1370: the platform's SQL functions.
  {
    term: "Function Library",
    category: GlossaryCategory.Analytics,
    definition:
      "The spreadsheet-style functions the assistant can use in its queries, by the names you know from a spreadsheet: loan and investment math such as PMT, NPV and IRR, statistics such as MEDIAN and PERCENTILE, ratios such as MARGIN and DSCR, dates, text and logic. Every one is listed in Help → Functions with its arguments, an example and when it gives no answer. A function that has no answer for a row returns an empty value rather than an error. A function that keeps an amount's unit, such as a loan payment, shows the same currency as the amount.",
    example:
      "Ask for the monthly payment on each loan, and the assistant runs PMT(rate / 12, term_months, principal) over the loans view.",
    relatedTerms: ["Period Function", "Unit"],
    aliases: [
      "functions",
      "formulas",
      "spreadsheet functions",
      "excel functions",
      "sql functions",
      "built-in functions",
    ],
  },
  {
    term: "Period Function",
    category: GlossaryCategory.Analytics,
    definition:
      "A function that places a date in one of the organization's period sets: PERIOD_OF gives the name of the period a date falls in, and PERIOD_START and PERIOD_END its first and last day. The set is named by its key in quotes, such as the built-in 'fiscal_year' or 'calendar_quarter', or a set of the organization's own from Settings → Calendar, and an optional offset moves to an earlier or later period. A pinned result or a view that uses a period set keeps that set from being deleted.",
    example:
      "PERIOD_OF(closed_on, 'calendar_quarter') gives each deal's quarter, and PERIOD_START(closed_on, 'fiscal_year', -1) the first day of the fiscal year before it.",
    relatedTerms: ["Period Set", "Fiscal Year", "Function Library"],
    aliases: ["group by quarter", "period of", "quarter of a date"],
  },
];

// ── Filter helper ───────────────────────────────────────────────────

export interface GlossaryFilter {
  query?: string;
  category?: GlossaryCategory;
}

export const filterGlossary = (
  entries: GlossaryEntry[],
  filter: GlossaryFilter = {}
): GlossaryEntry[] => {
  const { query, category } = filter;
  const normalizedQuery = query?.trim().toLowerCase() ?? "";

  return entries.filter((entry) => {
    if (category && entry.category !== category) return false;
    if (!normalizedQuery) return true;
    return (
      entry.term.toLowerCase().includes(normalizedQuery) ||
      entry.definition.toLowerCase().includes(normalizedQuery)
    );
  });
};
