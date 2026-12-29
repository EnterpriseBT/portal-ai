/**
 * The product FAQ — shared by the in-app Help view and the public marketing
 * site (#311), where the entries also become `FAQPage` JSON-LD.
 *
 * Moved verbatim from `apps/web/src/utils`. Pure data, no bundler assumptions:
 * like the glossary, it imports only its categories from
 * `help-categories.util` (#1369).
 */

import { FAQCategory } from "./help-categories.util.js";

// ── Entry shape ─────────────────────────────────────────────────────

export interface FAQEntry {
  question: string;
  answer: string;
  category: FAQCategory;
  relatedGlossaryTerms?: string[];
  /**
   * #1049: words and phrasings people use for this question that it doesn't
   * contain ("spreadsheet" for connecting a data source). Help search weighs
   * them like the question, so adding one is how a missed phrasing gets fixed.
   */
  aliases?: string[];
}

// ── Dataset ─────────────────────────────────────────────────────────

export const FAQ_ENTRIES: FAQEntry[] = [
  // Getting Started
  {
    question: "What is Portals AI and what can I do with it?",
    answer:
      "Portals AI is a workspace for connecting your data sources, normalizing them into a shared vocabulary, and asking questions about them in chat-style sessions called portals. You can pull in data from CSV and Excel files, Google Sheets, Excel on OneDrive, and APIs (REST or GraphQL), define how their fields relate, and then explore or analyze the combined data through portals. A self-hosted install may offer only some of these sources; the others show as Inactive in the connector catalog.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Connector Instance", "Station", "Portal"],
  },
  {
    question: "How do I connect my first data source?",
    answer:
      "Open the Connectors page, switch to the Catalog tab, and pick a connector definition (for example, File Upload for CSV and Excel files). Configure it with your file or credentials — that creates a connector instance you can use across stations.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Connector Definition", "Connector Instance"],
    aliases: [
      "spreadsheet",
      "csv",
      "excel",
      "upload a file",
      "import a file",
      "bring in data",
      "import data",
    ],
  },
  {
    question: "What is a Station and why do I need one?",
    answer:
      "A station is a workspace that bundles together the views, connector instances and tool packs you want to analyze together. You need at least one station before you can open a portal, because the portal uses the station's data and tools to answer your questions. Keep each station to one kind of work. A new organization starts with two: Administrate, for managing members, access and tags, and Playground, for building and querying data. Both start with the Help pack, so you can ask either how Portals works.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Station", "Curated View", "Tool Pack", "Portal"],
  },
  {
    question: "How do I start asking questions about my data?",
    answer:
      'From a station set up for your data. On the dashboard, type your question in the start box, pick that station (its search finds any station you can see) and press Enter: a portal launches with the assistant already answering. To continue a conversation instead, pick one of your recent portals in the same box, and the question is sent there. Elsewhere, press "Launch Portal" at the top of the page (or on the station\'s own page) to launch a chat session. On any other page that button uses the station you used last (or, without one, a favorite station), and it names the station before you click; its menu lists your favorite stations and "Choose station…" for any other. To pick up where you left off, use "Open Portal": the top of that menu lists your latest portals, and a station\'s page opens your latest portal there. The command palette (⌘K or Ctrl+K) lists your recent portals first, then the same choices, from the keyboard. Type your question — the assistant will use the station\'s tool packs (data query, statistics, etc.) and the connected data to respond. You can pin useful results for quick access later. A new organization\'s Administrate station is for managing members, access and tags and has no data: use Playground or a station of your own.',
    category: FAQCategory.GettingStarted,
    // #1139: however people name starting or continuing a portal.
    aliases: [
      "new portal",
      "start a portal",
      "launch a portal",
      "open a portal",
      "continue a portal",
    ],
    relatedGlossaryTerms: ["Portal", "Portal Message", "Pinned Result"],
  },

  {
    question: "Is there a limit on how many messages I can send?",
    answer:
      "Each plan includes a send ceiling for portal sessions — a small per-minute burst limit and a daily limit that resets at midnight UTC. Sending a message never uses your tool-credit allocation; the ceiling is a separate fair-use bound, and hitting it just pauses new messages until the window resets (a notice in the session says exactly when). Higher plans raise the ceiling, and enterprise plans have none.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Portal", "Subscription Plan"],
  },

  {
    question: "How do I upgrade my plan?",
    answer:
      "Go to Settings → Subscription & Billing and pick a plan from the list — Subscribe takes you to Stripe's secure checkout. When you return from checkout, the Subscription & Billing tab confirms the payment with Stripe and shows your new plan; if the payment is still processing, it says so, and Subscribe stays unavailable so you can't pay twice. Your usage allocations reset on your new billing cycle from that point on. To change or cancel later, use Manage subscription on the same tab, which opens the Stripe billing portal.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Subscription Plan", "Billing Portal"],
  },
  {
    question: "Who can manage billing?",
    answer:
      "Anyone with permission to manage billing. Everyone can see the available plans on Settings → Subscription & Billing, but Subscribe and Manage subscription are enabled only for those with that permission — the server enforces this too, so it isn't just hidden buttons.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Subscription Plan", "Organization"],
  },
  {
    question: "My plan says it's managed — what does that mean?",
    answer:
      "Your organization is on a custom plan arranged with us directly rather than one of the self-serve plans, so the plan list and checkout are hidden. Contact us to make changes to a managed plan.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Subscription Plan"],
  },
  {
    question: "Which AI models does my plan include?",
    answer:
      "Every plan includes a standard model for each AI feature, and higher plans add more models to choose from; Enterprise plans include every model we offer. Each plan's models are listed on the Pricing page and in Settings → Billing: select “View plan details” on a plan's card. A self-hosted installation uses the models its administrator configures. To choose which of your models each feature uses, go to Settings → Organization → AI models.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Plan Entitlement", "Subscription Plan", "Portal"],
    aliases: [
      "ai models",
      "which model",
      "opus",
      "sonnet",
      "haiku",
      "claude",
      "model choice",
      "llm",
    ],
  },
  {
    question: "How do I choose the AI model a feature uses?",
    answer:
      "Open Settings → Organization → AI models. Each AI feature (the portal assistant, the chart builder, spreadsheet reading, and the connector and view suggestions) has a picker of the models your plan includes, with what the feature sends to the model and which account it runs on. Pick a model and save. The model marked (default) is the feature's standard one: picking it makes the feature follow the default, so it changes if the standard does. Changing these needs permission to change the organization's AI models; without it you can see the settings but not change them. Every AI result is labelled with the model that produced it, and the label links back to these settings.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["AI Model", "Plan Entitlement"],
    aliases: [
      "change ai model",
      "switch model",
      "choose model",
      "pick a model",
      "select model",
      "model settings",
      "model picker",
      "use default",
      "switch to opus",
      "switch to haiku",
    ],
  },
  {
    question: "Can we use our own AI provider account?",
    answer:
      "Yes, on the Plus plan and above. In Settings → Organization → AI models, add your organization's account under Provider accounts. On our hosted service that's an Anthropic account; a self-hosted installation can also allow OpenAI, Amazon Bedrock, Azure OpenAI or Google Vertex AI accounts, as its administrator sets up. The key is tested with the provider before it's saved, stored encrypted, and never shown again. Saving it changes nothing until you choose which features run on it; each feature then runs on its model through your account, and its usage is billed by your provider. A feature on your account never falls back to ours: if the provider refuses the key, that feature pauses until you replace the key or move the feature. While the portal assistant runs on your account it has no daily turn limit, and charts it builds on your account use 1 unit each. Managing provider accounts needs permission to manage the organization's AI provider accounts.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Provider Account", "AI Model", "Plan Entitlement"],
    aliases: [
      "own api key",
      "bring your own key",
      "byok",
      "byo key",
      "our own anthropic account",
      "our own openai key",
      "use our bedrock",
      "azure openai",
      "vertex ai",
      "provider accounts",
    ],
  },
  {
    question: "Why is a toolpack marked “Inactive on your plan”?",
    answer:
      "Your organization's plan determines which toolpacks are available. Custom toolpacks registered while they were included stay saved when a plan stops including them — nothing is deleted — but their tools aren't offered in portal sessions, and new registrations and adding them to a station are blocked until you're on a plan that includes them again. Built-in toolpacks can also vary by plan. Everything reactivates automatically on upgrade; station setups are preserved exactly as you left them.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Subscription Plan", "Tool Pack"],
  },
  {
    question: "How do I find out what changed in a new version?",
    answer:
      "Open Help → Version history. It lists every version's notes, newest first, grouped into new features, updates and bug fixes. After an update, a notice at the bottom of the page tells you a version has new release notes; choose \"See what's new\" to read its notes. The notice shows once per version, and dismissing it or opening the notes stops it on every device you use.",
    category: FAQCategory.GettingStarted,
    // #1128: however people ask what's new.
    aliases: [
      "release notes",
      "changelog",
      "what's new",
      "version history",
      "new features",
      "updates",
    ],
  },

  // Working with Data
  {
    question: "What's the difference between a connector and an entity?",
    answer:
      "A connector instance is the live link to a source (your uploaded file, your Google Sheet, your API). A connector entity is one specific data object exposed through that connection — a single sheet, table, or collection. One connector instance often surfaces several connector entities.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: ["Connector Instance", "Connector Entity"],
  },
  {
    // #1164: the API connector, REST or GraphQL, and its sync limits.
    question: "Can I connect a REST or GraphQL API?",
    answer:
      "Yes, with the API connector. Give it the API's base URL and how to sign in (an API key, a bearer token or basic auth), then add an endpoint for each kind of record you want. A REST endpoint is a GET or POST request; a GraphQL endpoint sends your query and its variables, and can page through results with Relay's pageInfo. Each endpoint can also set Max pages or Max records, so a sync imports only part of a very large source and keeps what it imported.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: ["Connector Definition"],
    aliases: [
      "api connector",
      "rest api",
      "graphql",
      "connect an api",
      "relay pagination",
      "pageinfo",
      "limit how many records a sync imports",
    ],
  },
  {
    question: "What are column definitions and why do they matter?",
    answer:
      "Column definitions are reusable field specifications — name, data type, validation rules, canonical format — shared across your whole organization. They let different connector entities map their raw fields to the same shared vocabulary, so analysis can compare like with like.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: ["Column Definition", "Field Mapping", "Data Types"],
  },
  {
    question: "What is a view?",
    answer:
      "A view is a named, filtered window onto one entity's records: a chosen set of its columns and an optional row filter. You attach views to a station, and a portal session queries the station's views to answer your questions, so a view decides exactly which data the assistant can see. Create a view on the Views page, or from an entity's page with Create view in its actions menu, which opens the new view once it's saved. A view can be shared, so the views you see include any shared with you.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: ["Curated View", "Station"],
  },
  {
    question: "What are field mappings?",
    answer:
      'A field mapping links a raw field on a connector entity to a column definition. Mapping the CRM\'s "Email Address" and the CSV\'s "email" to the same email column definition is what makes records from different sources comparable.',
    category: FAQCategory.Data,
    relatedGlossaryTerms: [
      "Field Mapping",
      "Column Definition",
      "Normalized Data",
    ],
  },
  {
    question:
      "Why don't records the assistant created show up when I query them?",
    answer:
      "A record is only queryable once a field mapping projects its fields into the entity's columns — records written with unmapped fields stay invisible to queries and tables. When you ask the assistant to create data on a new entity, it now reads your organization's column-definition catalog, maps the columns first (creating field mappings), and only then writes records. If a column it needs has no matching definition, it will tell you rather than write data that can't be read back. To fix older invisible records, add the field mappings for their columns, then re-create or re-sync.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: [
      "Field Mapping",
      "Column Definition",
      "Entity Record",
    ],
  },
  {
    question: "How do I validate my data?",
    answer:
      'Validation is driven by your column definitions: each one can declare a data type and a regex validation pattern. When records are synced or written, those rules run automatically — invalid records are flagged so you can fix them. Use "Re-validate" on an entity to re-run the rules across all records.',
    category: FAQCategory.Data,
    relatedGlossaryTerms: [
      "Validation Pattern",
      "Column Definition",
      "Entity Record",
    ],
  },
  {
    question: "What happens when I sync an entity?",
    answer:
      "Syncing pulls the latest records from the connector source into Portals AI. New records are added, changed records are updated, and the entity's record count and last-sync timestamp are refreshed. Rows that share an ID are merged into one record, and the sync summary says how many. A sync runs as a background job you can monitor on the Jobs page.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: ["Sync", "Connector Entity", "Job"],
  },
  {
    question: "What happens when a synced sheet gets smaller or is deleted?",
    answer:
      "A layout plan remembers where each region sits in the source sheet. If rows or columns are deleted from the sheet, the part of a region past its new last row or column is skipped: records that came from the deleted lines are removed, and deleted field lines are left out. If every line of a region is gone, or its sheet is emptied, all of its records are removed. If a region's whole sheet is gone, because the tab was deleted or renamed, that region replays nothing and its records are kept. The sync still completes and its message names the affected regions, unless the column that identifies a region's records was deleted: then the sync stops until you fix the layout, so records aren't merged together. Open Modify Layout Plan to fix them: Fit to sheet trims a region back inside its sheet, and a region whose sheet is gone can be moved to another sheet or deleted.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: ["Sync", "Connector Entity"],
  },
  {
    question: "When should I use a SQL filter instead of the filter builder?",
    answer:
      "Use the builder whenever it can say what you mean: it covers comparisons, lists and text matching on any column. Switch a view's row filter to SQL when it can't, for example rows within a distance of a point, a value inside a JSON column, or one column compared with another (amount > cost). A SQL filter is one condition over the entity's own columns. It's checked when you save, so a mistake is caught then, and Preview shows the rows it selects first. Describe the rows you want and Suggest writes one for you to review. SQL filters need a plan that includes advanced filters.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: ["Advanced Filter", "Curated View"],
  },
  {
    question: "How do I change many records, members or invitations at once?",
    answer:
      "Tick the rows in the table, or the header checkbox for the whole page; on an entity's records you can then select every record matching the list's search and filters. A bar above the table offers the actions: edit fields or delete for records, add a role, remove a role or remove for members, and resend or revoke for invitations. Up to 500 rows can be ticked one by one; past that, select by filter. You confirm with the count, and deleting every matching record asks you to type the entity's name. Editing fields replaces the fields you tick on every selected record and can't be undone; a ticked field left empty is cleared, and the dialog names it before you update. The action runs as a background job: a notice reports what changed and what was skipped, with a link to the job. Cancelling the job stops it between batches, so some rows may still change after you cancel. You can also ask the assistant to do it.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: ["Bulk Action", "Job"],
    aliases: [
      "bulk delete",
      "bulk edit",
      "delete many records",
      "select all records",
      "edit multiple records",
      "remove several members",
      "revoke all invitations",
      "mass update",
    ],
  },
  // #1349: one unit per column; users clean mixed data.
  {
    question: "My data mixes currencies. How do I total it?",
    answer:
      "Convert the amounts into one currency first. A number column has one unit, and a unit is a label: the platform never converts amounts or guesses which currency a value is in, because only you know the rate that applies. Import the amount as a number column and the currency code as a text column. Then convert the amounts before you import them, or ask the assistant to calculate the converted figures, giving it the rates, for example amount × 1.08 where the currency is EUR. A total the assistant calculates from mixed amounts shows no unit, so its answer should say which currency it used. The same goes for any unit: keep square feet and square metres in separate columns, or convert one into the other.",
    category: FAQCategory.Data,
    relatedGlossaryTerms: ["Unit", "Decimal Places"],
    aliases: [
      "multiple currencies",
      "mixed currencies",
      "currency conversion",
      "exchange rate",
      "convert currency",
      "different units",
      "dollars and euros",
    ],
  },

  // Organization & Grouping
  {
    question: "What are entity groups and when should I use them?",
    answer:
      "Entity groups bundle related connector entities from different sources together — for example, your CRM Contacts and your support tool's Users — so you can analyze them as one population. Use them when the same real-world thing (a person, a company, an account) appears in multiple sources.",
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Entity Group", "Entity Group Member", "Link Field"],
  },
  {
    question: 'What is a "link field" in an entity group?',
    answer:
      'The link field is the shared identifier used to match records across the group\'s members. If you pick "email" as the link field, two records — one from each source — are treated as the same entity when they share an email address. The Overlap Preview shows how well your link field actually matches data across members.',
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Link Field", "Entity Group", "Overlap Preview"],
  },
  {
    question: "How do tags work?",
    answer:
      "Tags are color-coded labels you attach to entities, stations, pinned results, connectors and views to group them. Manage the catalog on the Tags page. An object's page lists its tags in a Tags row; its pencil button opens a dialog where you add or remove them, which needs permission to edit that object. Every one of those lists has a Tags filter that shows the objects carrying any of the tags you pick, and the Tags page shows how many objects of each kind carry each tag. In the command palette, type # and a tag's name to find everything carrying it across all of those kinds. The dashboard's Browse by tag section shows your first 24 tags by name, each with how many objects you can see carry it; press one to list those objects, with a search box and paging, and press it again to hide them. Deleting a tag takes it off everything it was on. In a portal session on a station with the Tags tool pack (Administrate has it), the assistant can do all of this too, with your permissions.",
    category: FAQCategory.Organization,
    relatedGlossaryTerms: [
      "Tag",
      "Connector Entity",
      "Station",
      "Curated View",
    ],
  },
  {
    question: "How do I find something quickly?",
    answer:
      "Use the command palette: the “Search or run…” box at the top of every page, or press ⌘K on a Mac or Ctrl+K elsewhere (not while you're typing in a field). With nothing typed it lists actions, your favorites, your five latest portals (pick one to reopen it) and the other items you opened recently. Type to find stations, pinned results, views, connectors, entities and your portals by name, or start with # to find items by tag. Use the arrow keys and Enter to open one, or Escape to close. Actions such as New station open that page's create dialog, and an action you don't have access to says what access it needs. The palette only ever shows what you can see, and Recent is kept in this browser.",
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Command Palette", "Favorite", "Tag"],
  },
  {
    question: "How do favorites work?",
    answer:
      "Star a station, pinned result, view or connector to make it one of your favorites. The star is on each item in its list and on its own page, and anyone who can see an item can star it. Favorites are yours alone: nobody else sees them, and they don't change the item for anyone. Each of those lists has a Favorites button, marked with a star, that shows just your favorites without changing the order. The Favorites group in the sidebar lists them by name on every page: expanded, it shows eight, then Show all; with the sidebar collapsed to icons, it shows the first eight. It remembers whether you left it open or closed. A favorite station is also listed in the Launch Portal menu at the top of every page, and the dashboard's Favorite stations section shows your first six by name, each with when one of your portals there was last opened and a Launch button, to launch a portal there in one click. The dashboard's Favorite pins section shows your six most recently created favorite pins as live tiles, each the pin itself as its page shows it. If you lose access to a favorite it disappears from your lists, and it comes back starred if your access returns. Deleting an item removes it from everyone's favorites. Tags are the shared way to group items for the whole organization.",
    category: FAQCategory.Organization,
    aliases: ["star", "starred", "favourite"],
    relatedGlossaryTerms: [
      "Favorite",
      "Station",
      "Pinned Result",
      "Curated View",
      "Connector Instance",
      "Tag",
    ],
  },
  {
    question: "How do I rename my organization?",
    answer:
      "Open Settings → Organization and choose Rename next to the organization's name. Rename appears for anyone with permission to edit the organization. Names don't have to be unique. The new name shows straight away in the header and the organization switcher, and on invoices from then on. The rename is recorded in Settings → Activity, and if you later delete the organization, the confirmation asks for its new name.",
    category: FAQCategory.Organization,
  },
  {
    question: "How do I delete my organization?",
    answer:
      "Open Settings → Organization and scroll to the Danger zone. Only someone with permission to delete the organization can delete it, and the action is permanent: all organization data — stations, portals, connectors, records, and uploads — is destroyed, and every member loses access. You'll be asked to type the organization's name exactly to confirm, and you'll be signed out once the deletion completes. If a background job is still running, wait for it to finish (or cancel it) first.",
    category: FAQCategory.Organization,
    aliases: ["delete my account", "close my account", "delete workspace"],
  },

  {
    question: "How do I invite someone to my organization?",
    answer:
      "Open Settings → Members and invite them by email, choosing their role. With Email the invitation ticked, Portals AI emails them the invitation link; you also get the link, shown only once, in case you'd rather send it yourself or the email doesn't arrive. The link expires after 7 days, and they join when they sign in with that email. The Members tab appears for anyone with permission to invite members.",
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Invitation", "Role"],
    aliases: [
      "add a teammate",
      "add a user",
      "add a colleague",
      "new member",
      "invite a coworker",
    ],
  },
  {
    question: "How do I control who can see and change things?",
    answer:
      "Two ways. Share an individual station, pinned result, or curated view from its Share action, read-only or read & write, with a member, the whole team, a group or a role. Or, on a plan with custom roles, use Settings → Access to build policies, bundle them into roles, and grant them to members or groups. The server checks every request against the same rules, so hiding something in the app and refusing it are the same decision.",
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Share", "Policy", "Role", "Group"],
  },
  {
    question: "Can I share with a group or a role?",
    answer:
      "Yes. In an item's Share dialog, search for the group or role by name and pick it, the same way you pick a member. Everyone in the group, or everyone who holds the role, gets the access you chose, and that follows membership: someone who joins gets it, someone who leaves loses it. You can share only access you have yourself. If the group or role is later deleted, its shares go with it. You can see and share with every group and role unless a policy hides one from you.",
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Share", "Group", "Role"],
    aliases: [
      "share with a group",
      "share with a role",
      "share with a team",
      "share with everyone in a group",
      "share with a department",
      "group share",
      "role share",
    ],
  },
  {
    question: "Why is an action missing or greyed out for me?",
    answer:
      "Each button reflects what you can do with that specific object. If you don't have permission, the action is usually hidden — ask for access to that object. A page's main action, like Create on a list page, stays visible but disabled, and its tooltip says what access you need. If your plan doesn't include it, it points you to Settings → Subscription & Billing. If something temporary blocks it, like a sync or import still running, it's disabled and the tooltip says why; it comes back when the job finishes.",
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Capabilities", "Data Lock", "Plan Entitlement"],
  },
  {
    question: "Where can I see who changed what?",
    answer:
      "Settings → Activity lists the organization's security-relevant actions — sign-ins, invitations, member and role changes, shares, policy edits, and organization settings such as a rename — with who did each one and when. It's visible to anyone with permission to read the audit log, and entries are kept for about 24 months.",
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Activity Log"],
  },
  // #1407: which zone a time is shown in.
  {
    question: "Which time zone are times shown in?",
    answer:
      "Your own. Times show in your browser's time zone, with the zone named beside each one or in its column heading, such as 14:30 EST. Calendars, periods and what counts as today follow your organization's time zone instead, and say so: Today in America/New_York. The assistant tells you times in your time zone too, and when you give it one, such as tomorrow at 9am, it takes it as your time. A date without a time is the same everywhere. To change the organization's time zone, open Settings → Organization and choose Change beside Time zone; that needs permission to change organization settings. Changing it doesn't change any stored time.",
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Time Zone"],
    aliases: [
      "timezone",
      "what timezone",
      "change time zone",
      "organization timezone",
      "times in UTC",
    ],
  },
  // #1350: the organization's own calendar.
  {
    question: "How do I set my fiscal year?",
    answer:
      'Open Settings → Calendar. Add a period set, start from the Fiscal year preset, choose the month and day it starts and tick "This is our fiscal year". For a retail calendar, use a set of 52 weeks ending near a fixed day instead. A set of whole years you already have can be chosen in the Fiscal year list, after a confirmation. Until you set one, your fiscal year is the calendar year. Changing it needs permission to change organization settings. Period sets that follow the fiscal year move with it, and the assistant uses the new fiscal year straight away.',
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Fiscal Year", "Period Set"],
    aliases: [
      "financial year",
      "fiscal year start",
      "change fiscal year",
      "year doesn't start in january",
    ],
  },
  {
    question: "Can I define my own quarters, a 4-4-5 calendar or sprints?",
    answer:
      'Yes. In Settings → Calendar, add a period set and start from a preset: fiscal quarters or months, a 4-4-5 retail calendar, two-week sprints, or a list of dated periods such as a goal window. Every field stays editable, and a preview shows the periods before you save. Quarters and months can follow your fiscal year or start on dates of their own. View periods shows any set\'s periods a year at a time, and the assistant answers questions like "Sprint 12" or "Q2 of FY2027" from them. An organization can have up to 50 period sets, and a list up to 500 periods.',
    category: FAQCategory.Organization,
    relatedGlossaryTerms: ["Period Set", "Fiscal Year"],
    aliases: [
      "retail calendar",
      "445 calendar",
      "sprint calendar",
      "custom periods",
      "financial quarters",
      "week based quarters",
    ],
  },

  // Analytics & Portals
  {
    question: "What are tool packs?",
    answer:
      "Tool packs are bundles of capabilities you enable on a station — data query, statistics, regression, web search, entity management, access & roles, members (invitations, removals, roles and seats), curated views, tags (create, edit, delete and apply tags), visualization, GIS (maps and geocoding), and Help (answers questions about how Portals works). Your plan decides which ones are available; every plan includes Help, Members and Tags. The packs you turn on determine what kinds of work the assistant can do during portal sessions on that station. Turn on only the packs a station's work needs.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: ["Tool Pack", "Station", "Portal"],
  },
  {
    question:
      "Why is a tool pack on my station greyed out, and why won't the assistant use it?",
    answer:
      "That pack isn't included in your current plan. Plans decide which tool packs are available, and a station can keep a pack that a later plan change excluded — so instead of removing it, we mark it inactive: the chip stays visible but dimmed, the pack is badged \"Inactive on your plan\" on the Toolpacks page, and it can't be added to another station until the plan includes it. Its tools are absent from portal sessions, which is why the assistant will tell you the capability isn't on your plan rather than pretending it doesn't exist. What's gated is the *assistant's* toolset, not the app: where a screen exists for the same work — creating an entity and its columns, for example — you can still do it yourself regardless of plan. Nothing was deleted, and nothing needs re-attaching: change the plan in Settings → Subscription & Billing and the pack is live again in your next portal session.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: ["Plan Entitlement", "Tool Pack", "Station"],
  },
  {
    question: "How do I save results from a portal session?",
    answer:
      "When the assistant returns a chart, table, map, or text block you want to keep, click the pin action on that portal result. Pinned results are listed on the Pinned Results page so you can return to them without rerunning the conversation, and the ones you star show on your dashboard. A pinned chart, table, or map keeps the query behind it rather than a copy of the data, so it's always current; a result that has no query behind it can't be pinned, and the pin action says so.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: ["Portal Result", "Pinned Result", "Portal Message"],
  },
  {
    question: "What do people see when I share a pinned result?",
    answer:
      "It depends on the pin's data access. By default they see live data as you see it, not as they would: the pin runs its query with your access every time it's opened, so someone you share it with sees your current view of the data, even data they couldn't open themselves, and never more than you can see. Set it to a group's access and they see what the group can read, which keeps working whoever joins or leaves the team. Set it to each viewer and each person sees only the data they can read themselves. A pin shows whose access it runs with, and the Share dialog says what sharing it shows. If the access it runs with is lost (you lose access to the data, leave the organization, or its group is deleted), the pin empties for everyone rather than showing anything stale.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: [
      "Pinned Result",
      "Portal Result",
      "Data Access",
      "Each Viewer",
    ],
  },
  {
    question: "How do I pin a saved view or an entity?",
    answer:
      "Open the view or the entity and choose Pin from its actions menu. The pin is named after it and opens straight away; rename it there if you like. It needs permission to create pins and access to the view or entity. A pinned view or entity shows its current rows, as its data access reads them (yours, by default), and follows the view's filter if it changes. Set it to each viewer and everyone sees the pinned view's rows among the ones they can read themselves: through the whole entity if they can read it, or one of their own views of it. A view of theirs is offered only if it has every column the pinned view's filter uses, so with none, the pin shows them nothing. If the view or entity is deleted, the pin stays and says so, so you can rename or delete it.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: [
      "Pinned Result",
      "Curated View",
      "Data Access",
      "Each Viewer",
    ],
    aliases: [
      "pin a view",
      "pin a table",
      "pin an entity",
      "save a view to the dashboard",
      "pin without the assistant",
    ],
  },
  {
    question: "What's the difference between a portal and a portal result?",
    answer:
      "A portal is the whole chat session — the conversation, the messages, the context. A portal result is a single piece of structured output (a chart, a table, a text block) produced by the assistant inside one of the messages. You pin portal results, not portals.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: [
      "Portal",
      "Portal Message",
      "Portal Result",
      "Pinned Result",
    ],
  },
  {
    question:
      "Why do some results appear inline and others as a separate streamed table?",
    answer:
      "It depends on size, and the assistant doesn't choose — it's automatic. A small result comes back inline inside the message. A larger one returns a query handle: the full rows stream into a table or chart you can scroll, so a big result never crowds out the conversation. A table pages through every row, a page at a time. A chart or map draws at most the first 100,000 rows and says so, with the true total; ask for a summary or a narrower question to see the rest in a chart. Neither is saved with the conversation: when you come back, the result re-reads its data.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: ["Query Handle", "Portal Result"],
  },
  {
    question: "How do I refresh a chart, map, or table with the latest data?",
    answer:
      "You usually don't have to. Every visualization — chart, map, or table, at any size — keeps the query behind it, not a copy of its data, so whenever you open a session it re-reads current data, as you can see it now; no need to ask the assistant again. If you want to be sure it's current right now, each one has a refresh button, and an “Updated … ago” note tells you when it was last read. A refresh re-runs the whole query, so a “top 10” list picks up a new leader rather than just restating the old rows. Because nothing is stored, a result follows your access: if you lose access to the data it reads (a view is no longer shared with you, or it's removed from the station), the result says it's no longer available instead of showing what it used to. If a read fails for another reason, the widget says so and offers a retry. A result that has no query behind it, such as a table from a custom tool, isn't kept after the conversation: ask again to see it. A pinned one opens with current data every time, as the person who pinned it sees it. Refreshing is always free — it never uses your usage allocation.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: ["Visualization Widget", "Portal Result"],
  },
  {
    question: "Can I show my data on a map?",
    answer:
      "Yes, if your data has location. When a source carries geographic shapes (for example an ArcGIS parcel layer) they're imported as a geometry column; latitude/longitude number columns work too. If your data has only text addresses, the assistant can geocode them into map points — one address on the fly, or a whole column as a background job (a repeated address is cached and free). Then just ask — “show all vacant parcels on a map, colored by zoning” — and the assistant renders an interactive map you can pan, zoom, and click to inspect. Spatial questions like distances and areas are answered directly from your data as well. Mapping is part of the GIS tool pack, available on the plans that include it (see Pricing); add it to a station like any other tool pack.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: [
      "Map Visualization",
      "Geometry",
      "Geocoding",
      "Tool Pack",
    ],
  },
  {
    question: "Do failed tool calls use up my usage allocation?",
    answer:
      "No. Some tools consume usage units from your organization's monthly allocation when they run in a portal session — mainly web search and heavier analytics like clustering. You're charged only when a tool call succeeds: if a call fails (for example, a search provider is briefly unavailable), it costs nothing. Your allocation resets at the start of each billing period, and you can see what's left on the Settings → Organization page and in a portal session's details — the Itemized usage button there lists every charged call (which tool, how many units, when, and who ran it).",
    category: FAQCategory.Analytics,
  },
  {
    question: "Why are the assistant's answers vague or missing my data?",
    answer:
      "First check the station is set up for data. A new organization's Administrate station manages members, access and tags and has no data by design: open Playground or another data station rather than attaching data to it. Otherwise it is almost always because the station has nothing to answer from. A portal answers from records that have actually been imported into the station's entities — not from general knowledge — so a station with no connected source, or one whose sync hasn't run yet, can only answer in generalities. Open the station and check that it has a view attached and shared with you (with the Curated Views tool pack, the assistant can attach one for you), or a connector instance, and that its entities have records. A view you can't read shows on the station with a lock. If a source is connected but empty, run a sync and wait for the job to finish, then ask again.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: [
      "Portal",
      "Entity Record",
      "Connector Instance",
      "Station",
    ],
    aliases: [
      "can't see my data",
      "no data",
      "empty answers",
      "missing data",
      "answers are empty",
    ],
  },
  {
    question: "How should I word my questions to get better answers?",
    answer:
      "Two things help more than anything else. Ask about one thing at a time — a narrow question routes cleanly to the right tool, while a compound one gives the assistant several jobs at once and no clear place to start. And use the station's own vocabulary: name entities, columns, and values the way they appear in your data, because that's what the assistant matches against. If your column is called subscription level, ask about subscription level rather than plan tier.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: ["Portal", "Portal Message", "Station"],
  },
  {
    question:
      "Why does the assistant say my data is incomplete while an import is running?",
    answer:
      "Because it is, for now. While a background job is importing or syncing a connector instance, that data is still arriving and the records it owns are read-only — syncing, editing fields, and deleting are paused until the job finishes, and the connector's page (and each affected entity's page) says so while it runs. Ask again once the job reaches a terminal state and the answer will reflect the full data. Checking for a running job is worth doing before you trust a number that looks off.",
    category: FAQCategory.Analytics,
    relatedGlossaryTerms: ["Job Status", "Portal", "Connector Instance"],
  },
  // Jobs & Background Tasks
  {
    question: "What are jobs?",
    answer:
      "A job is a background task the platform runs for you: a sync, a file import, a revalidation, a bulk geocode or transform, a bulk action, a long query, or deleting an entity's data. The Jobs page lists them with their status and progress. The dashboard's Needs attention section shows your own jobs that are running, stalled or waiting on you, and those that failed in the last 24 hours, each naming the connector or entity it ran on and linking to the job; a job that finishes leaves the section on its own, and a failure leaves once a later run of the same work succeeds. Your organization runs a set number of jobs of each kind at a time, so one organization's work never holds up another's; a job past that number shows as Pending and starts by itself when the one before it finishes. While a job runs or waits, the data it works on is locked from edits, and it unlocks when the job finishes.",
    category: FAQCategory.Jobs,
    relatedGlossaryTerms: ["Job", "Job Status"],
  },
  {
    question: "What do job statuses mean?",
    answer:
      "Pending — waiting to start: a job waits when your organization already has one of the same kind running, or for a free worker, and starts by itself. Active — currently running. Completed — finished successfully. Failed — stopped because of an error. Stalled — appears stuck and may need attention. Cancelled — stopped by you. Awaiting confirmation — waiting on input from you before continuing.",
    category: FAQCategory.Jobs,
    relatedGlossaryTerms: ["Job Status", "Job"],
  },
  {
    question: "Why did my job fail?",
    answer:
      "Open the job from the Jobs page (or from the dashboard's Needs attention, which lists your recent failures) to see the error details — the most common causes are invalid source credentials, malformed data that fails column-definition validation, network timeouts to the source, or insufficient permissions on the connector. Fix the underlying issue and re-run the job.",
    category: FAQCategory.Jobs,
    relatedGlossaryTerms: ["Job", "Job Status", "Validation Pattern"],
  },
];

// ── Filter helper ───────────────────────────────────────────────────

export interface FAQFilter {
  query?: string;
  category?: FAQCategory;
}

export const filterFAQ = (
  entries: FAQEntry[],
  filter: FAQFilter = {}
): FAQEntry[] => {
  const { query, category } = filter;
  const normalizedQuery = query?.trim().toLowerCase() ?? "";

  return entries.filter((entry) => {
    if (category && entry.category !== category) return false;
    if (!normalizedQuery) return true;
    return (
      entry.question.toLowerCase().includes(normalizedQuery) ||
      entry.answer.toLowerCase().includes(normalizedQuery)
    );
  });
};
