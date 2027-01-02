/**
 * Troubleshooting entries (#1049): what to do when something in the product
 * goes wrong, phrased the way the user sees it. Pure data, like the FAQ and
 * glossary, rendered by Help's Troubleshooting tab and ranked by help search
 * (`help-search.util.ts`) alongside them.
 *
 * Each entry's `symptom` is its title and slug (`contentEntrySlug`), so it's
 * addressable as `/help?tab=troubleshooting#troubleshooting-entry-<slug>`.
 * Name the permission a refusal needs, never a role (#711): any policy, group
 * or direct grant can give it.
 *
 * Unlike the FAQ, these entries are in-app only. The marketing site doesn't
 * render them: they describe failures in the signed-in product.
 */

export interface TroubleshootingEntry {
  /** What the user sees, as they'd describe it. The entry's title. */
  symptom: string;
  cause: string;
  fix: string;
  /** FAQ questions or glossary terms that explain more. */
  related?: { surface: "faq" | "glossary"; title: string }[];
  /** Other ways people describe the symptom (#1049 help search). */
  aliases?: string[];
}

export const TROUBLESHOOTING_ENTRIES: TroubleshootingEntry[] = [
  // #1349: separators that don't group thousands are refused, not misread.
  {
    symptom: "Imported numbers such as 1.234,56 are marked Expected a number",
    cause:
      "The number's separators don't match how its field mapping reads numbers. Without a format, a comma groups thousands and a dot is the decimal point, so 1.234,56 can't be read without guessing, and it's marked invalid rather than stored as the wrong number. The same goes for a comma that doesn't group three digits, such as 12,5.",
    fix: "Edit the field mapping and set its format to eu (or a pattern such as #.##0,00) when the source writes numbers the European way, then revalidate the entity's records. If the source mixes both styles, clean it into one style first.",
    related: [{ surface: "glossary", title: "Decimal Places" }],
    aliases: [
      "european number",
      "comma decimal",
      "decimal comma",
      "thousands separator",
      "number marked invalid",
    ],
  },
  // #1349: number formats moved to the column.
  {
    symptom:
      "A number field mapping says Set decimal places on the column instead",
    cause:
      "A number field mapping's format only says how the source writes numbers: eu for 1.234,56, or a separator pattern. Decimal places and currency are set on the column definition now, so they show the same wherever the column is used, and the currency and precision formats are gone. Mappings that used them were moved onto their column when this changed.",
    fix: "Clear the mapping's format, or set it to how the source writes numbers. Then open the column definition and set its decimal places and unit; that needs permission to edit the column definition.",
    related: [
      { surface: "glossary", title: "Decimal Places" },
      { surface: "glossary", title: "Unit" },
    ],
    aliases: [
      "currency format",
      "precision format",
      "precision:2",
      "number format rejected",
    ],
  },
  {
    symptom: "A total or chart shows no unit",
    cause:
      "A value the assistant calculates, such as a sum, an average or a ratio, isn't read straight from a column, so it has no unit of its own. The platform never guesses one, because a calculation can change it (dollars divided by square feet) or mix columns with different units. A few functions do carry a unit through: a loan payment or rounded amount keeps its amount's unit, and a per-unit rate shows as \"USD / sq ft\".",
    fix: "Values read straight from a column keep its unit and decimal places. For a calculated one, ask the assistant to name the unit in its answer or the chart's labels. If it adds up columns with different units, convert them into one first.",
    related: [
      { surface: "glossary", title: "Unit" },
      { surface: "faq", title: "My data mixes currencies. How do I total it?" },
    ],
    aliases: [
      "missing currency",
      "no dollar sign",
      "unit missing",
      "sum has no currency",
    ],
  },
  {
    symptom: "A number has more than 28 digits before the decimal point",
    cause:
      "Numbers are stored exactly, with up to 28 digits before the point and up to 12 after. A bigger value can't be stored exactly, so the record saves it as invalid rather than rounding it.",
    fix: "Check the source value: a number that long is usually an identifier, such as an account or barcode number, read as a number. Map it to a text column instead, or correct the value at its source and sync or import again.",
    related: [{ surface: "glossary", title: "Decimal Places" }],
    aliases: ["number too large", "number too big", "too many digits"],
  },
  // #1407: the viewer's zone vs the organization's.
  {
    symptom: "A time looks wrong",
    cause:
      "Times you look at show in your browser's time zone, while calendars, periods and today show in your organization's, so the same moment can read differently in the two places. If the organization's time zone isn't one the app recognises, its times show in UTC, and Settings → Organization says so.",
    fix: "Check the time zone named beside the time or in its column heading. If it's yours and the time still looks wrong, check your computer's time zone setting. If calendars or periods use the wrong zone, change the organization's time zone in Settings → Organization; that needs permission to change organization settings. Changing it doesn't change any stored time, only how calendars, periods and today are worked out.",
    related: [
      { surface: "faq", title: "Which time zone are times shown in?" },
      { surface: "glossary", title: "Time Zone" },
    ],
    aliases: [
      "wrong time",
      "time is off by hours",
      "hours off",
      "times in UTC",
      "everything shows UTC",
      "wrong timezone",
      "today is wrong",
    ],
  },
  {
    symptom: "A date field says Enter a date",
    cause:
      "The date in the field isn't complete, or doesn't exist (31 April, for example), or a filter condition on a date has none yet. An incomplete date isn't saved or applied as empty; a record or view waits for it, and a list keeps its last working filter.",
    fix: "Fill in the day, month and year (and for a date and time, the hours and minutes), or pick a day from the calendar. To leave an optional date out of a record, clear the field. To filter for records with no date, use the is empty condition.",
    aliases: [
      "enter a date and time",
      "date not saving",
      "invalid date",
      "can't save record date",
      "filter date ignored",
      "date field error",
    ],
  },
  {
    symptom:
      "A field is empty when I edit a record, but the record says it's invalid",
    cause:
      "The record holds a value for that field that can't be read as the field's type, such as text in a date or number field. It's kept as it arrived, and the record is marked invalid until it's fixed, but there is no readable value to show, so the field starts empty.",
    fix: "Enter a value of the field's type to replace it. If the field is optional, you can instead choose Clear stored value under it and save; a field with a default value then takes the default. Either fixes that field's error. If you leave an optional field empty, its stored value stays as it is while you edit other fields. A required field needs a value before the record can be saved.",
    aliases: [
      "record invalid field empty",
      "clear stored value",
      "remove invalid value",
      "field couldn't be read",
      "can't clear invalid field",
    ],
  },
  {
    symptom: "A connector shows Inactive, or its sync and edits are paused",
    cause:
      "A self-hosted install can be set to offer only some connector types. A type it doesn't offer stays in the catalog marked Inactive, and connections of that type stay readable, but they can't be synced, reconnected or changed, and no new ones can be made.",
    fix: "Ask whoever runs your install to add the type to the connector types it offers. Once it's offered again, its connections sync and can be edited as before; nothing was deleted. You can still delete a paused connection, and its data stays available to views and portals meanwhile.",
    related: [{ surface: "glossary", title: "Connector Definition" }],
    aliases: [
      "connector inactive",
      "not available on this install",
      "connector type disabled",
      "can't connect connector",
      "sync paused",
      "connector read only",
    ],
  },
  {
    symptom: "I can't add or remove a tag",
    cause:
      "Changing an object's tags is a change to that object, so it needs permission to edit the object. Picking a tag also needs permission to view tags. The assistant's Tags tools follow the same rules.",
    fix: "Ask for edit access to the entity, station, pinned result, connector or view, and for view access to tags. Without view access to tags, an object's tags don't show at all.",
    related: [
      { surface: "faq", title: "How do tags work?" },
      { surface: "glossary", title: "Tag" },
    ],
    aliases: [
      "can't tag",
      "tag picker missing",
      "no add tag",
      "no edit tags button",
      "remove tag",
      "tagging not allowed",
    ],
  },
  {
    symptom: "I undid a share and the person lost access they already had",
    cause:
      "Sharing an item with someone replaces the access they had to it rather than adding to it. Removing that share removes their access entirely, so the access they had before doesn't come back on its own.",
    fix: 'Share the item with them again at the access they had before. When the assistant shares something, its change card shows the access it replaced as "previously", and asking it to undo the share puts that access back. Changing who can see an item needs permission to share it.',
    related: [{ surface: "glossary", title: "Share" }],
    aliases: [
      "undo share",
      "lost access after undo",
      "unshare removed access",
      "access gone after revoke",
      "revoke removed earlier access",
      "share replaced access",
    ],
  },
  {
    symptom: "A group or role isn't offered when I share",
    cause:
      "The Share dialog offers only the groups and roles you have permission to read. Everyone can read every group and role by default, but a policy can deny reading a particular one, which hides it from you everywhere: the Share dialog, Settings → Access and member lists. A group or role that was deleted isn't offered either.",
    fix: "Ask whoever manages access in your organization whether the group or role exists, and for permission to read it if a policy hides it from you. A share someone else made to it still shows in the Share dialog's list as a hidden group or role, and you can still revoke it if you can share the item.",
    related: [
      { surface: "faq", title: "Can I share with a group or a role?" },
      { surface: "glossary", title: "Group" },
    ],
    aliases: [
      "group missing from share",
      "role missing from share",
      "can't find group to share",
      "hidden group",
      "group not in share list",
    ],
  },
  {
    symptom: "I lost access to an item after leaving a group or role",
    cause:
      "The item was shared with the group or role, not with you. A share with a group or role reaches whoever is in it right now, so leaving it, or the group or role being deleted, ends that access. An open page stops receiving updates once the access is gone.",
    fix: "Ask someone who can share the item to share it with you directly, or to add you back to the group or role. Changing group membership or roles needs permission to assign roles.",
    related: [
      { surface: "faq", title: "Can I share with a group or a role?" },
      { surface: "glossary", title: "Share" },
    ],
    aliases: [
      "removed from group lost access",
      "access gone after group change",
      "role removed lost access",
      "group deleted lost access",
    ],
  },
  {
    symptom: "The assistant wouldn't undo a share",
    cause:
      "Someone changed or removed that share after the assistant made it, so undoing it would overwrite their change. The assistant checks before it undoes a share and stops if it changed.",
    fix: "Open Share on the item to see who has access now, and set the access you want there or ask the assistant to set it. Changing who can see an item needs permission to share it.",
    related: [{ surface: "glossary", title: "Share" }],
    aliases: [
      "undo share refused",
      "share changed",
      "couldn't undo share",
      "assistant refused to undo",
    ],
  },
  {
    symptom: "I only see some of my rows",
    cause:
      "A large result keeps a copy of its first 100,000 rows to page and draw from. A chart or map draws only that copy. A table pages past it, but not for every result: one that combines data (a join, or several queries in one), one sorted by a calculation, one with its own row limit, or one from a custom tool stops at the copy, and its search and sort cover only the copy too. When anything shows only part of a result, it says so with the true total.",
    fix: "In a table, use Next to keep paging past the first 100,000 rows, or search and sort it: both cover every row. If the table says the rest can't be paged, or a chart or map shows only part of the result, ask the assistant for a narrower question (a filter or a shorter date range) or a summary: counts, totals and averages are worked out over every row, not just the ones shown.",
    related: [
      {
        surface: "faq",
        title:
          "Why do some results appear inline and others as a separate streamed table?",
      },
      { surface: "glossary", title: "Query Handle" },
    ],
    aliases: [
      "missing rows",
      "only 100,000",
      "rows cut off",
      "table stops paging",
      "chart missing data",
      "map missing features",
      "partial result",
      "search a big table",
      "sort a big table",
      "search misses rows",
    ],
  },
  {
    symptom: "A sync or import job failed",
    cause:
      "The job couldn't finish reading from the source: the source was unreachable, its sign-in expired, or its columns changed since the connector was set up.",
    fix: "Open Jobs and select the failed job to read its error. Reconnect the connector if its sign-in expired, or update its layout plan if the source's columns changed, then run the sync again.",
    related: [
      { surface: "faq", title: "Why did my job fail?" },
      { surface: "glossary", title: "Job Status" },
    ],
    aliases: ["sync failed", "import failed", "job failed", "sync error"],
  },
  {
    symptom: "An import finished but no records appeared",
    cause:
      "The import ran, but the layout plan's regions matched no rows: for example, the header row moved, or a region points at an empty range. Or the file held only its header row, so the entity was created with its fields and no records.",
    fix: "Open the connector and review its layout plan against the current file. Check each region's range and header row, then commit the plan again. A region drawn over the header row alone won't read rows added later: open Modify Layout Plan, then draw the region larger or set its Extent to grow, before syncing. If the source has since been emptied, a sync removes its records.",
    related: [
      { surface: "faq", title: "How do I connect my first data source?" },
      { surface: "glossary", title: "Connector Entity" },
    ],
    aliases: [
      "no records",
      "empty import",
      "nothing showed up",
      "import produced nothing",
      "zero rows",
    ],
  },
  // #1458: an upload with no data is refused, naming the file.
  {
    symptom: "A file upload says the file has no data",
    cause:
      "The file is empty, or holds only blank lines, so there is nothing to import. A workbook counts as empty when none of its sheets has any cells.",
    fix: "Remove the file from the upload list, then add rows to it and upload it again, or upload a different file. A file with only its header row is accepted: the entity is created with its fields and no records.",
    related: [
      { surface: "faq", title: "How do I connect my first data source?" },
    ],
    aliases: ["file has no data", "empty file", "blank file", "upload refused"],
  },
  // #1480: entity keys are unique in the organization.
  {
    symptom: "Commit says an entity key is already used by another connector",
    cause:
      "Every entity in your organization has its own key, and the message names the connector whose entity already holds this one. A region whose entity would get that key can't be imported under it, so nothing is imported.",
    fix: "Go back to Draw regions, then pick another entity for the region, or choose + Create new entity and give it a different key. Then commit again. In Modify Layout Plan each region's entity is locked, so free the key on the other connector instead, by deleting the entity that holds it there (that needs permission to delete the entity, and its records go with it), or re-import the spreadsheet as a new connector.",
    related: [{ surface: "glossary", title: "Connector Entity" }],
    aliases: [
      "key already used",
      "key in use",
      "entity key taken",
      "already used by the connector",
      "duplicate entity key",
      "can't commit layout plan",
    ],
  },
  // #1484: creating one by hand with a key the organization already uses.
  {
    symptom:
      "Creating an entity or column definition says the key is already used",
    cause:
      "Keys are unique in your organization: no two entities share one, across every connector, and no two column definitions do. For an entity, the message names the connector whose entity holds the key. A deleted entity's or column definition's key is free to use again.",
    fix: "Choose another key and create it again. To find what holds the key, search for it on the Entities or Column Definitions page.",
    related: [
      { surface: "glossary", title: "Connector Entity" },
      { surface: "glossary", title: "Column Definition" },
    ],
    aliases: [
      "key already exists",
      "key taken",
      "key already used",
      "duplicate key",
      "duplicate column definition key",
      "can't create entity",
    ],
  },
  {
    symptom: "It says “You don’t have permission to …”",
    cause:
      "The action needs a permission you haven't been granted on that object. Permissions come from policies, which can be granted to you directly, through a role or through a group.",
    fix: "The message names the permission. Ask someone who can manage access in your organization to grant it, or to share the object with you.",
    related: [
      {
        surface: "faq",
        title: "How do I control who can see and change things?",
      },
      { surface: "glossary", title: "Policy" },
    ],
    aliases: ["permission denied", "not allowed", "access denied", "forbidden"],
  },
  {
    symptom: "A tool pack shows “Not included in your plan”",
    cause:
      "Your organization's plan doesn't include that tool pack, so the assistant can't use it, even though it's attached to the station.",
    fix: "See which plans include it under Settings → Billing, and upgrade there if you can manage billing. Otherwise, detach it from the station.",
    related: [
      {
        surface: "faq",
        title: "Why is a toolpack marked “Inactive on your plan”?",
      },
      { surface: "glossary", title: "Plan Entitlement" },
    ],
    aliases: ["not in my plan", "tool pack inactive", "upgrade to use"],
  },
  {
    symptom: "Actions are paused because a job is running",
    cause:
      "A running job, such as a sync, an import or a revalidation, is writing to that entity or connector. Its data is read-only until the job finishes, so nothing races it. A job waiting to start holds its data the same way, so it's ready when the job starts.",
    fix: "Wait for the job to finish: the page unlocks on its own. To stop it sooner, open Jobs, select the job and cancel it.",
    related: [
      { surface: "glossary", title: "Data Lock" },
      { surface: "faq", title: "What are jobs?" },
    ],
    aliases: [
      "is running on this entity",
      "is waiting to start on this entity",
      "locked by a job",
      "entity locked",
      "can't edit while syncing",
    ],
  },
  {
    symptom: "My job says Pending and hasn't started",
    cause:
      "The job is waiting its turn. Your organization runs a set number of jobs of each kind at a time: bulk jobs (a bulk transform, bulk geocode or bulk action), imports and syncs, and the assistant's long queries each count separately. A job past that number waits, and its page says “Waiting to start: your organization's other job finishes first.” A job can also wait while every worker is busy (“Waiting for a free worker”), or between attempts after one failed (“Retrying after a failed attempt”).",
    fix: "Usually nothing to do: it starts by itself when its turn comes. Meanwhile it keeps the data it will work on read-only, so edits to that data wait too. If its page says “Not picked up after 15 minutes, so it may be stuck”, no worker has taken it and it may never start: cancel it. To cancel a job you no longer need, open Jobs, select the job and cancel it; that releases its data.",
    related: [
      { surface: "faq", title: "What do job statuses mean?" },
      { surface: "glossary", title: "Job Status" },
    ],
    aliases: [
      "job queued",
      "waiting to start",
      "job not starting",
      "stuck in pending",
      "waiting for a free worker",
    ],
  },
  {
    symptom: "The assistant says I've reached my turn limit",
    cause:
      "Your plan allows a set number of assistant turns per minute and per day, and that limit has been reached.",
    fix: "Wait for the limit to reset (the message says when), or upgrade your plan under Settings → Billing for a higher limit. A question you started from the dashboard isn't lost: the portal is still created, and the question waits in its message box with the limit's notice above it. A question you sent into a recent portal from the start box stays in the box. Send it once the limit resets.",
    related: [
      {
        surface: "faq",
        title: "Is there a limit on how many messages I can send?",
      },
    ],
    aliases: [
      "turn limit",
      "too many messages",
      "rate limit",
      "message limit reached",
      "portal opened without an answer",
      "my question didn't send",
    ],
  },
  {
    symptom: "My message wasn't sent: the portal is still answering",
    cause:
      "A portal answers one question at a time. While the assistant is still replying to the portal's last question (in another tab, for instance), a new message to that portal is refused so the two answers don't get mixed up.",
    fix: "Wait for the reply to finish, then send again. Your message stays where you typed it. If you don't need the reply, press Cancel in the portal: the answer stops and you can send again. Clearing the conversation stops the answer first, even one started in another tab.",
    related: [{ surface: "glossary", title: "Portal" }],
    aliases: [
      "still answering",
      "portal is busy",
      "can't send a message",
      "message refused",
      "can't clear the conversation",
    ],
  },
  {
    symptom: "An answer in a portal says it was cancelled",
    cause:
      "Someone with permission to edit the portal pressed Cancel while the assistant was answering. The assistant stops at once and keeps what it had already done.",
    fix: "Anything shown above the notice ran before the cancel and stays, including records it changed. Jobs it started keep running: cancel one from its progress card. To get a full answer, ask the question again.",
    related: [{ surface: "glossary", title: "Portal" }],
    aliases: [
      "cancelled answer",
      "portal cancel didn't undo",
      "stopped answer",
      "cancel didn't undo changes",
    ],
  },
  {
    symptom: "A portal answer says it ran past its 15-minute time limit",
    cause:
      "An answer can run for up to 15 minutes. One that takes longer stops on its own and keeps what it had already done.",
    fix: "Anything shown above the notice ran before it stopped and stays, including records it changed. Ask for what's left as a narrower question, or split a large request into smaller ones.",
    related: [{ surface: "glossary", title: "Portal" }],
    aliases: [
      "answer stopped",
      "answer timed out",
      "portal answer time limit",
      "15-minute limit",
    ],
  },
  {
    symptom: "A portal link says “Portal not found”",
    cause:
      "Portals are private: only the person who started a portal can open it, unless someone has been granted access to portals. A link to someone else's portal answers “not found”, as does one to a portal that was deleted, whose station was deleted, or whose creator left the organization.",
    fix: "Ask the portal's creator to pin the result you need and share the pin with you. To open other people's portals, ask for access to portals (a policy granting read on portals).",
    related: [
      { surface: "glossary", title: "Portal" },
      { surface: "glossary", title: "Portal Result" },
    ],
    aliases: [
      "portal not found",
      "can't open a portal",
      "someone else's portal",
      "portal link doesn't work",
    ],
  },
  {
    symptom: "The command palette doesn't find something",
    cause:
      "The palette only shows items you have access to, in the organization you're working in. It searches stations, pinned results, views, connectors, entities and your own portals by name (an entity also by key), and shows the first few matches of each kind. It doesn't search records, field mappings, column definitions, groups or policies. A # search matches the start of a tag's name, and only tags you can see.",
    fix: "Check you're in the right organization and type more of the name to narrow the matches. For a record or a field, open its entity and search there. If you expected to see the item, ask its owner to share it with you, or ask for access to that kind of item.",
    related: [
      { surface: "glossary", title: "Command Palette" },
      { surface: "glossary", title: "Tag" },
    ],
    aliases: [
      "search doesn't find",
      "can't find in search",
      "missing from search",
      "command palette",
      "ctrl k not working",
    ],
  },
  {
    // #1275: a private host is refused unless the install's operator lists it.
    symptom: "A toolpack or connection URL is refused because it isn't public",
    cause:
      "Toolpack and API connection URLs must reach a public address. A URL whose host resolves to a private address, such as a server on your internal network, is refused when you register or test it, and on every tool call and sync, with a message saying its address isn't public. Cloud metadata addresses are refused on every install.",
    fix: "On a self-hosted install, whoever runs the install can allow the host (and its port), after which the same URL works. Otherwise, put the endpoint behind a public, authenticated reverse proxy or tunnel and use that URL.",
    related: [{ surface: "glossary", title: "Custom Toolpack" }],
    aliases: [
      "address isn't public",
      "private address",
      "private ip",
      "internal server",
      "intranet",
      "vpn",
      "allow this host",
    ],
  },
  {
    // #1163: org URLs must use port 80 or 443, the only ports the service
    // reaches out on.
    symptom: "A toolpack or connection URL is refused because of its port",
    cause:
      "Toolpack and API connection URLs must use port 80 or 443, unless a self-hosted install allows the host on another port. A URL on any other port (for example https://api.example.com:8443) is refused when you register it or save it, with a message naming the port. A toolpack or connection saved before this rule fails its next tool call, refresh, test or sync, with a message saying its port isn't allowed.",
    fix: "Serve the endpoint on port 443 (or 80 for http), for example behind a reverse proxy or load balancer, then update the URL to drop the port. On a self-hosted install, whoever runs the install can instead allow the host on its port.",
    related: [{ surface: "glossary", title: "Custom Toolpack" }],
    aliases: [
      "port not allowed",
      "only ports 80 and 443",
      "8443",
      "8080",
      "custom port",
      "non-standard port",
      "url port refused",
    ],
  },
  {
    // #1308: rows sharing a value in the endpoint's ID field were merged.
    symptom: "An API sync keeps fewer records than it fetched",
    cause:
      "Rows shared a value in the endpoint's ID field, so the sync kept one record for each ID: the last row. The sync summary says how many rows were merged and names the ID field. Rows that describe events about one thing, such as approaches, orders or readings, often share that thing's ID.",
    fix: "Set an ID field whose value is different on every row, or build one in the transform, for example the thing's ID plus a date. Then sync again. Changing an endpoint needs permission to edit its entity.",
    related: [{ surface: "faq", title: "What happens when I sync an entity?" }],
    aliases: [
      "repeated id",
      "duplicate id",
      "duplicate ids",
      "fewer records than expected",
      "records missing after sync",
      "rows merged",
      "id not unique",
      "id field not unique",
    ],
  },
  {
    // #1470: the records landed, but removing those the source dropped
    // stopped partway.
    symptom: "Records the source removed still show after a sync",
    cause:
      "A sync or a layout plan commit removes the records the source no longer has after it writes the new ones. If that removal can't finish, the sync still succeeds with the new data, and its summary says some records couldn't be removed yet. Those records stay in views, questions and maps until a later sync removes them.",
    fix: "Sync the connector again; the next sync removes them. If the summary says the same after several syncs, open Jobs and select the sync to check for an error.",
    related: [{ surface: "faq", title: "What happens when I sync an entity?" }],
    aliases: [
      "deleted rows still showing",
      "removed records still there",
      "old records after sync",
      "records not removed",
      "couldn't be removed yet",
    ],
  },
  {
    // #1164: a sync stopped at the endpoint's own page or record limit.
    symptom: "An API sync stopped before importing everything",
    cause:
      "The endpoint has a Max pages or Max records limit, and the API had more. With Max records set, the sync can also stop at 1,000 pages, the platform limit, before it reaches that many records. The sync still succeeded: it kept what it imported, and it didn't remove records past the limit that earlier syncs brought in. The connector's page shows which endpoint stopped, under Sync limits.",
    fix: "Raise or clear the endpoint's limit, then sync again. If it stopped at the 1,000-page platform limit, a higher Max records won't import more: filter the endpoint so its pages hold the records you need. Changing an endpoint needs permission to edit its entity.",
    related: [
      { surface: "faq", title: "Can I connect a REST or GraphQL API?" },
    ],
    aliases: [
      "sync stopped early",
      "sync truncated",
      "only some records imported",
      "partial sync",
      "max pages",
      "max records",
      "sync limit",
    ],
  },
  {
    // #1164: the platform ceiling, with no user limit set (#1309: Max records
    // now stops there as a partial import instead).
    symptom: "An API sync fails at the 1,000-page limit",
    cause:
      "With no Max pages or Max records of its own, an API sync stops at 1,000 pages, the platform limit, and fails rather than import part of a source whose paging may never end. Usually the API keeps returning a next page, or the endpoint's pagination settings don't match how the API pages.",
    fix: "Check the endpoint's pagination settings against the API's documentation. If the source really is that large, set Max pages or Max records on the endpoint to import part of it.",
    related: [
      { surface: "faq", title: "Can I connect a REST or GraphQL API?" },
    ],
    aliases: [
      "pagination exceeded",
      "too many pages",
      "1000 pages",
      "page limit reached",
      "sync never ends",
    ],
  },
  {
    // #1164: a GraphQL response's errors list fails the request.
    symptom: "An API sync fails because the API returned GraphQL errors",
    cause:
      "A GraphQL API reports a failed request as a list of errors, sometimes alongside part of the data. The sync, the probe and the column review stop on it rather than import half a result, and the message quotes the API's first error. Records from pages fetched before the error stay, and nothing is removed.",
    fix: "Read the quoted error: it usually names a field the query asks for that doesn't exist, a variable of the wrong type, or a token without access. Fix the query, its variables or the connection's credentials, then sync again. Preview response shows the API's full reply.",
    related: [
      { surface: "faq", title: "Can I connect a REST or GraphQL API?" },
    ],
    aliases: [
      "graphql error",
      "graphql errors",
      "errors array",
      "graphql query failed",
      "field doesn't exist on type",
    ],
  },
  {
    // #1310: the upstream API answered 429. Retried only on its own
    // Retry-After: a short wait in place, up to 15 minutes as a delayed retry.
    symptom: "An API sync fails because the API's request limit was reached",
    cause:
      "The API limits how many requests a key can make in a period, and a sync makes one request per page. When the API says how long to wait, Portals waits: briefly in place, or by retrying the sync on its own if the wait is up to 15 minutes. When the API doesn't say, or asks for longer, the sync stops, and the connector is free to sync again. A failed sync removes nothing: records from earlier syncs stay.",
    fix: "Wait for the time the message names, or until the API's limit resets, then sync again. If a full sync needs more requests than the API allows in its window, set a lower Max pages on the endpoint. Changing an endpoint needs permission to edit its entity.",
    related: [
      { surface: "faq", title: "Can I connect a REST or GraphQL API?" },
    ],
    aliases: [
      "rate limited",
      "rate limit",
      "too many requests",
      "429",
      "request limit",
      "api limit reached",
      "REST_API_RATE_LIMITED",
    ],
  },
  {
    // #1164: a repeated cursor, next link or page.
    symptom: "An API sync fails because a page repeats",
    cause:
      "The API returned the same cursor, next-page link or page of records twice, so paging would never end. Often the page parameter's name isn't the one the API reads, so it's ignored, or the cursor is read from the wrong field.",
    fix: "Check the endpoint's pagination settings against the API's documentation: the page parameter's name for page or offset paging, the cursor response path for cursor paging, or the pageInfo path for Relay.",
    related: [
      { surface: "faq", title: "Can I connect a REST or GraphQL API?" },
    ],
    aliases: [
      "same cursor twice",
      "cursor repeated",
      "next link repeated",
      "page repeated",
      "pagination loop",
      "same page twice",
    ],
  },
  {
    symptom: "Something couldn't reach the server",
    cause:
      "The app got no answer from the server: your connection dropped, or the service was briefly unavailable. A change may still have been saved if the connection dropped after it was sent.",
    fix: "Check your connection, then reload the page to see the current state. Check whether your change saved before trying it again, so you don't make it twice.",
    aliases: [
      "failed to fetch",
      "network error",
      "server couldn't be reached",
      "connection lost",
      "offline",
    ],
  },
  {
    symptom: 'A pinned result shows "Couldn\'t load this result."',
    cause:
      "Its saved content has a shape the chart, table or map can't draw, usually because the result was pinned by an older version of the app. The pin's other details are fine, so its page still lets you unpin, rename or tag it.",
    fix: "Press Retry. If it keeps failing, open the portal it came from and save it again, then unpin the broken one.",
    related: [
      { surface: "faq", title: "How do I save results from a portal session?" },
      { surface: "glossary", title: "Pinned Result" },
    ],
    aliases: [
      "chart won't render",
      "broken chart",
      "table won't display",
      "couldn't load this result",
    ],
  },
  {
    symptom: "A pin says its source was deleted",
    cause:
      "The pin was made from a saved view or an entity, and that view or entity has been deleted. The pin keeps no copy of the data, so it has nothing to show.",
    fix: "Delete the pin, or rename it to keep it as a note. If the view or entity is created again, open it and choose Pin to make a new pin of it.",
    related: [
      { surface: "faq", title: "How do I pin a saved view or an entity?" },
      { surface: "glossary", title: "Pinned Result" },
    ],
    aliases: ["source deleted", "pin source missing", "pinned view deleted"],
  },
  {
    symptom: "I can't change whose access a pin runs with",
    cause:
      "Setting a person's or a group's access needs permission to publish the pin, and setting each viewer needs permission to edit it; without either, the pin has no Data access action. A group must be one you belong to, and it can't read views you can't, so a pin is never shown to others with more than you could see. Switching to each viewer also needs the views the pin reads to be readable with its current access.",
    fix: "Ask someone who manages access for permission to publish the pin (or to edit it, for each viewer). For a group you're not in, ask to join it, or choose a group you belong to. If the group can read views you can't, the refusal names them: get access to those views, or choose a group that reads only what you can.",
    related: [
      { surface: "glossary", title: "Data Access" },
      {
        surface: "faq",
        title: "What do people see when I share a pinned result?",
      },
    ],
    aliases: [
      "can't publish pin",
      "publish as group refused",
      "aren't a member of",
      "can read views you can't",
      "data access missing",
    ],
  },
  {
    symptom: "A pin says its group was deleted",
    cause:
      "The pin ran with a group's access, and the group was deleted, so there's no access left to show its data with. It shows no data to anyone until it's changed; nothing else about the pin is lost.",
    fix: "If you can change the pin's access, choose Choose access in the notice (or Data access on the pin's page) and pick yourself, another group, or each viewer. Otherwise, ask the pin's owner or someone who manages it to.",
    related: [{ surface: "glossary", title: "Data Access" }],
    aliases: [
      "group was deleted",
      "pin has no data",
      "pinned result empty after group deleted",
    ],
  },
  {
    symptom: "A pin says \"You can't read any source of this pin's data\"",
    cause:
      "The pin runs as each viewer, so it shows you only data you can read yourself, from a view of its data that has every column it uses. You can't read any such view.",
    fix: "Ask for access to a view of that data with the columns the pin uses, or ask its owner to add those columns to a view you can read. Once you can, the pin shows your data, and its page lets you choose which view it reads when there's more than one.",
    related: [{ surface: "glossary", title: "Each Viewer" }],
    aliases: [
      "can't read any source",
      "each viewer no data",
      "pin shows no data for me",
    ],
  },
  {
    symptom: "A chart or map in a portal says it couldn't load",
    cause:
      "Charts and maps download their code the first time one appears. If that download fails (a dropped connection, a proxy or extension blocking it, or an app update that replaced it), the chart or map shows this message in its place. The rest of the conversation keeps working.",
    fix: "Reload the page. If it keeps happening, check your connection and any browser extension or network filter that blocks scripts from this site.",
    related: [
      { surface: "faq", title: "How do I save results from a portal session?" },
    ],
    aliases: [
      "chart couldn't load",
      "map couldn't load",
      "reload the page to try again",
      "chart failed to load",
      "map failed to load",
    ],
  },
  {
    symptom: "Settings says a feature is using the default model",
    cause:
      "A model your organization chose for a feature isn't available to it right now, so the feature runs on its default model instead. Settings → Organization → AI models says why beside the choice: your plan changed and no longer includes the model, the model was retired, or this installation doesn't offer it.",
    fix: "Nothing is lost: the saved choice is kept and is used again as soon as the model is available, for example after an upgrade. To settle it now, pick another model or the one marked (default), and save.",
    aliases: [
      "using the default model",
      "model went back to default",
      "model choice went back",
      "default model instead",
      "your plan changed",
      "model retired",
      "model unavailable",
    ],
  },
  {
    symptom: "I can't change the AI models",
    cause:
      "Changing which model each feature uses needs permission to change the organization's AI models. Without it, Settings → Organization → AI models shows the choices, but the pickers are read-only.",
    fix: "Ask someone who can manage access in your organization to grant the permission to change its AI models.",
    aliases: [
      "can't change model",
      "cannot change ai model",
      "model picker read only",
      "ai models read only",
      "model picker disabled",
    ],
  },
  {
    symptom: "AI is paused for a feature that runs on our own provider account",
    cause:
      'A feature set to your organization\'s own AI provider account runs only on that account: if the account can\'t be used, the feature stops rather than running on Portals AI\'s account, and Settings → Organization → AI models says why on the feature. "Your organization\'s Anthropic account refused the request" (or another provider\'s) means the provider turned the key down, for example because it was revoked or the account ran out of credit; the account is then marked rejected until its key is replaced. "Your plan no longer includes your own provider accounts" means the plan changed. "This installation no longer allows that provider" means its administrator turned the provider off. "An AI provider account your organization no longer has" means the account was removed, and "can\'t run this feature\'s model" means the model isn\'t one the account\'s provider offers.',
    fix: "In Settings → Organization → AI models, replace the account's key under Provider accounts, or move the feature to another account or back to Portals AI's account and save. After a plan change, move the feature back to Portals AI's account; the account stays listed so you can remove it. Both need permission to manage the organization's AI provider accounts. Nothing else changes: the other features keep running on their own accounts.",
    related: [
      { surface: "faq", title: "Can we use our own AI provider account?" },
      { surface: "glossary", title: "Provider Account" },
    ],
    aliases: [
      "ai is paused",
      "provider account refused the request",
      "can't be used right now",
      "plan no longer includes your own provider accounts",
      "installation no longer allows that provider",
      "own provider account",
      "own api key not working",
      "byo key",
      "key rejected",
      "provider account rejected",
    ],
  },
  {
    symptom:
      "Saving a provider account says the provider didn't accept the key",
    cause:
      "Every key is tested with the provider before it's saved, and the test failed: \"The provider didn't accept this key. Check that it's correct and still active.\" The provider turned the key down, usually because it was mistyped, was copied only in part, has been revoked, or belongs to another provider. Nothing was saved.",
    fix: "Copy the key again from the provider's console, check the provider chosen matches it, and save again. For Amazon Bedrock, check both the access key ID and the secret access key; for Google Vertex AI, choose the service account's JSON key file.",
    related: [{ surface: "glossary", title: "Provider Account" }],
    aliases: [
      "didn't accept this key",
      "invalid api key",
      "key not accepted",
      "key test failed",
    ],
  },
  {
    symptom:
      "Saving a provider account says it can't use the models this installation offers",
    cause:
      "The key works, but the test call to the provider's models was refused: \"This account can't use the models this installation offers for the provider.\" The account hasn't been given access to them; Amazon Bedrock and Google Vertex AI, for example, need each model enabled in the account and region.",
    fix: "Enable access to the provider's models in its console (for Bedrock, model access in the region you entered; for Vertex AI, the models in the location you entered), then save the key again.",
    related: [{ surface: "glossary", title: "Provider Account" }],
    aliases: ["no model access", "model access denied", "enable model access"],
  },
  {
    symptom:
      "Saving a provider account says it's out of credit or over its quota",
    cause:
      'The provider refused the test call because the account has no credit left or has hit a spending or usage limit: "The provider account is out of credit or over its quota."',
    fix: "Add credit or raise the limit in the provider's billing settings, then save the key again. A saved account that runs out later pauses the features on it until it's topped up and its key is saved again.",
    related: [{ surface: "glossary", title: "Provider Account" }],
    aliases: [
      "out of credit",
      "over its quota",
      "quota exceeded",
      "billing limit",
    ],
  },
  {
    symptom:
      "Saving a provider account says the provider is limiting requests or can't be reached",
    cause:
      '"The provider is limiting requests from this account" means the provider rate-limited the test call; "We couldn\'t reach the provider" means the test call didn\'t get an answer. Neither says anything is wrong with the key, but nothing was saved.',
    fix: "Wait a minute and save again. If the provider keeps limiting requests, check the account's rate limits in its console.",
    related: [{ surface: "glossary", title: "Provider Account" }],
    aliases: [
      "limiting requests",
      "couldn't reach the provider",
      "provider unreachable",
      "rate limited",
    ],
  },
  {
    symptom:
      "Moving a feature to a provider account says the model can't do what the feature needs",
    cause:
      "Each feature needs some abilities from its model, such as calling tools or reading long inputs. The model picked for it on that account was tested and doesn't have them: \"This model can't do what the feature needs.\" Nothing was changed.",
    fix: "Pick another of that account's models for the feature, or keep the feature on its current account.",
    related: [{ surface: "glossary", title: "Provider Account" }],
    aliases: [
      "model can't do what the feature needs",
      "capability",
      "model not capable",
    ],
  },
  {
    symptom: 'A provider account can\'t be named "Portals AI"',
    cause:
      "Each AI answer is labelled with the account it ran on, and \"Portals AI\" (or, on a self-hosted installation, the name its administrator gave the installation's own AI account) is what answers on the service's own account are labelled. An organization's account with the same name couldn't be told apart: \"…is the name of the AI account this service provides… Choose another name.\"",
    fix: 'Give the account a name of your own, such as your provider and team ("Anthropic – Data team").',
    related: [{ surface: "glossary", title: "Provider Account" }],
    aliases: [
      "name reserved",
      "can't name account Portals AI",
      "name of the AI account this service provides",
    ],
  },
  {
    symptom: "A provider account says its saved key can't be read",
    cause:
      "The stored key can't be decrypted with this installation's keys any more, for example after its encryption keys were changed without keeping the old one: \"The saved key can't be read. Replace it with a new key.\" Features on the account are paused until then, and an AI feature on it says \"its saved key can't be read\".",
    fix: "Replace the account's key in Settings → Organization → AI models. On a self-hosted installation, ask its administrator to keep the previous encryption key configured when changing keys.",
    related: [{ surface: "glossary", title: "Provider Account" }],
    aliases: [
      "key can't be read",
      "saved key can't be read",
      "undecryptable",
      "decrypt key",
    ],
  },
  {
    symptom: "I can't remove a provider account",
    cause:
      "An account a feature runs on can't be removed, since the feature would have nothing to run on: \"AI features run on this provider account. Move them to another account first.\" Removing an account also needs permission to manage the organization's AI provider accounts; without it, Provider accounts doesn't show at all.",
    fix: "Move each feature the account lists to another account, or back to Portals AI's account, and save; then remove it. Without the permission, ask someone who can manage access in your organization to grant it.",
    related: [{ surface: "glossary", title: "Provider Account" }],
    aliases: [
      "remove provider account",
      "remove api key",
      "provider accounts missing",
    ],
  },
  {
    symptom: "An AI feature says the model took too long or is busy",
    cause:
      'The assistant, chart building, spreadsheet reading and the connector and view suggestions each call an AI model. "The AI model took too long to respond" means the call ran past its time limit; "The AI service is busy right now" means the model provider was overloaded or rate-limited the request. Neither is caused by your data, and nothing was saved from the failed call.',
    fix: "Wait a moment and try again. If it keeps happening, try a shorter request (a smaller sample, fewer columns, a simpler chart), and report it with the time it happened if it persists.",
    aliases: [
      "ai took too long",
      "model took too long to respond",
      "ai service is busy",
      "ai timeout",
      "ai overloaded",
      "try again in a moment",
    ],
  },
  {
    symptom: "An AI feature says the AI service isn't set up correctly",
    cause:
      "The AI model provider refused the platform's credentials, or doesn't offer it the model it's configured to use, so no AI feature can run until that's fixed. It's a configuration problem on the platform's side, not something in your account or data.",
    fix: "Report it, with the time it happened. On a self-hosted installation, the people who run it should check the AI provider key, address and model the installation is configured with, and that the provider gives it access to that model. Features that don't use AI keep working meanwhile.",
    aliases: [
      "ai service isn't set up correctly",
      "ai not configured",
      "ai credentials refused",
      "ai model not available",
      "ai authentication error",
      "contact your administrator ai",
    ],
  },
  {
    symptom:
      "An AI feature says the AI service returned an error or an unusable response",
    cause:
      '"The AI service returned an error" means the model provider rejected or failed the request. "The AI model returned a response that couldn\'t be used" means the model answered, but not in the form the feature needs (for example a transform or filter it couldn\'t read). Neither leaves anything half-saved.',
    fix: "Try again: the next answer is often usable. For a transform or view filter suggestion, rewording your description or writing the expression by hand also works. If the same request fails every time, report it with the time it happened.",
    aliases: [
      "ai returned an error",
      "ai service error",
      "response couldn't be used",
      "suggest transform failed",
      "suggest filter failed",
      "suggestion failed",
    ],
  },
  {
    symptom: "The assistant says an entity has no column with that name",
    cause:
      "The assistant reads and edits records by each column's exact name on the entity, and refuses a name the entity doesn't have rather than guessing. A column can also be missing from what the assistant sees when the station's view of that entity leaves it out.",
    fix: "Ask the assistant which columns the entity has, or open the entity to see them, and use one of those names. If the data needs a column the entity doesn't have, add a field mapping for it first. Adding one needs permission to edit the entity. If the column exists but the assistant can't see it, add it to the view attached to the station.",
    related: [
      { surface: "faq", title: "What are field mappings?" },
      { surface: "glossary", title: "Field Mapping" },
    ],
    aliases: [
      "no column named",
      "unknown column",
      "column doesn't exist",
      "assistant can't find column",
      "record field refused",
      "nothing was written",
    ],
  },
  {
    symptom: "The assistant won't geocode into a column",
    cause:
      "Bulk geocoding writes map points into a geometry column. The assistant refuses a column the entity doesn't have, or one that isn't a geometry column, before anything is charged or started.",
    fix: "Choose one of the entity's geometry columns as the target. If the entity has none, the assistant can add one when you agree, or you can add a field mapping with a geometry column definition yourself. Adding one needs permission to edit the entity.",
    related: [
      { surface: "glossary", title: "Geocoding" },
      { surface: "glossary", title: "Geometry" },
    ],
    aliases: [
      "geocode refused",
      "no geometry column",
      "isn't a geometry column",
      "can't geocode addresses",
      "bulk geocode failed",
    ],
  },
  {
    symptom: "A record's map shape won't save",
    cause:
      "A map shape is entered as a GeoJSON geometry. The record form refuses a value that doesn't parse as one, or that has a coordinate that isn't a finite number (such as 1e999), which would otherwise be saved in the wrong place. The API refuses a shape with an empty or non-number coordinate too, and saves nothing from that request. A sync or file import skips a record that has one, so it is missing from the records list. Changing a JSON column to a geometry column is refused while any of its values has one. A transform that writes map shapes is held to the same rule, and a shape it writes must be a point, line or polygon, a multi form of one, or a collection of those: a curved shape is refused, and the transform writes nothing for that batch.",
    fix: "Enter a GeoJSON geometry whose coordinates are ordinary numbers, or correct the value at its source. For a transform, have it write straight-edged shapes, for example by converting curves to lines first. Editing a record needs permission to edit the entity's records.",
    related: [{ surface: "glossary", title: "Geometry" }],
    aliases: [
      "geometry can't be stored",
      "coordinates must be finite numbers",
      "invalid geojson",
      "shape refused",
      "curved shape refused",
    ],
  },
  {
    symptom: "An invitation email didn't arrive",
    cause:
      "The email may be in the person's spam or junk folder, held by their organization's mail filter, or still on its way. If Settings → Members shows Not delivered, the send failed. If the invitation was made without email, none was sent.",
    fix: "Ask them to check spam and any quarantine. Then resend the invitation from Settings → Members: you can email a new link, or untick the email option and send them the link yourself. Resending replaces the old link.",
    related: [
      {
        surface: "faq",
        title: "How do I invite someone to my organization?",
      },
      { surface: "glossary", title: "Invitation" },
    ],
    aliases: [
      "invitation email didn't arrive",
      "invite email not received",
      "didn't get the invite",
      "no invitation email",
      "not delivered",
    ],
  },
  {
    symptom: "An invitation shows Bounced or Marked as spam",
    cause:
      "Bounced means the recipient's mail server refused the address, usually because it's mistyped or the mailbox doesn't exist. Marked as spam means the recipient reported the email. Portals AI won't email that address again.",
    fix: "Check the address. If it was wrong, revoke the invitation and invite the right address. If it was right, resend without email and send them the link yourself.",
    related: [{ surface: "glossary", title: "Invitation" }],
    aliases: [
      "invitation bounced",
      "invite email bounced",
      "bounced",
      "marked as spam",
      "email complaint",
    ],
  },
  {
    symptom: "Invitations aren't being emailed: the daily limit was reached",
    cause:
      "Each organization can send a limited number of invitation emails in any 24 hours, to protect everyone's email delivery. Over the limit, the invitation is still created; only the email is skipped.",
    fix: "Copy the invitation link Settings → Members shows you and send it yourself, or resend with email once the 24 hours have passed.",
    related: [
      {
        surface: "faq",
        title: "How do I invite someone to my organization?",
      },
    ],
    aliases: [
      "email limit",
      "invitation email limit",
      "too many invitations",
      "daily invitation limit",
    ],
  },
  {
    symptom: "A bulk action skipped some rows",
    cause:
      "A bulk action changes each row as the same action on that one row would, and leaves a row it may not change. Records skip when they were already deleted or changed by someone else first; members skip when changing them isn't allowed, such as removing yourself or the last owner, giving a role you may not give, or a role they already have; invitations skip when they were already accepted or revoked. An edit that leaves a record failing its fields' rules still saves it, marked invalid.",
    fix: "Open the job from the notice's View job link: it lists how many rows were skipped for each reason, with some of their ids. Act on those rows one by one, or ask for the permission the reason names.",
    related: [{ surface: "glossary", title: "Bulk Action" }],
    aliases: [
      "bulk action skipped",
      "rows were skipped",
      "bulk delete didn't delete everything",
      "some members weren't removed",
    ],
  },
  // #1489: a started bulk job ends the assistant's turn.
  {
    symptom: "The assistant stopped after starting a bulk job",
    cause:
      "A bulk transform, bulk geocode or bulk action runs in the background, and its result isn't known until it ends. The assistant stops once it starts one, so it never answers from data that is still changing. Anything else you asked for in the same message waits.",
    fix: "Watch the job's card in the portal. When it ends, ask for the next step.",
    related: [{ surface: "glossary", title: "Job" }],
    aliases: [
      "assistant only did the first step",
      "assistant stopped halfway",
      "didn't finish my request after a transform",
      "no answer after a bulk job",
    ],
  },
  // #1417: a transform computes a window over every source record, but a
  // bare aggregate has no record to write to.
  {
    symptom:
      "The assistant won't fill a column with a sum, median or count across records",
    cause:
      "A column holds one value per record, and a sum or median across records on its own is a single value with no record to go in. The assistant is refused until it says which records each value is computed over.",
    fix: 'Ask for it per group of records ("each region\'s median, on every record in the region"), over all records ("each record\'s share of the total"), or as a running figure ("a running total by date" or "a 3-month moving average"). Each is computed over every record the job selects, so a filter narrows what it\'s computed over. For a single figure rather than a column, ask for a query result such as a table or chart.',
    related: [{ surface: "glossary", title: "Function Library" }],
    aliases: [
      "can't add a running total column",
      "moving average column",
      "fill a column with a median",
      "computes over many rows",
      "add OVER to compute it per group",
    ],
  },
  // #1418: a transform onto its own entity used to add a record per row.
  {
    symptom:
      "A transform added new records instead of filling a column on my records",
    cause:
      "Before a fix to how the assistant fills a column, asking it to fill a new column on an entity's own records added a new record for each one, holding only the new column, and left the original records' column empty.",
    fix: "Ask the assistant to fill the column again: it now fills the records themselves. Then delete the extra records, which have only that column set (filter the records list to them and delete them in one bulk action), or sync or re-import the entity, which removes them. Deleting records needs permission to edit the entity.",
    related: [{ surface: "glossary", title: "Bulk Action" }],
    aliases: [
      "duplicate records after transform",
      "transform created records",
      "filled column on new rows",
    ],
  },
  // #1422: a write to another entity matches its records by id and adds a
  // record for each key none holds.
  {
    symptom:
      "A transform to another entity added records instead of filling the ones it has",
    cause:
      "A transform that writes to another entity finds each record by its id, and a key that matches no record's id adds a new record. A file import that uses position-based ids gives its records ids like row-2, which no value in your data matches, so every key adds a record. The transform's report says, for each entity, how many records it filled and how many it added.",
    fix: "Delete the added records: they have only the transform's columns set, so filter the records list to them and delete them in one bulk action. To fill records by a column's value, ask the assistant to fill them by that column: it matches your values against that column, fills every record that matches, never adds a record, and reports the values that matched none. Deleting records needs permission to edit the entity.",
    related: [{ surface: "glossary", title: "Bulk Action" }],
    aliases: [
      "transform added records to another entity",
      "key matched no records",
      "records added instead of matched",
      "position-based ids",
      "fill records by a column",
      "match records by a column",
    ],
  },
  // #1441: filling by a number column compares numbers.
  {
    symptom:
      "A transform filling records by a number column reported keys that aren't numbers as failed",
    cause:
      "When the assistant fills another entity's records by one of its number columns, it compares your values as numbers. A value that isn't a number can't match one, so the transform writes nothing for that record and lists it as failed. Values that are numbers but match no record aren't failures: the report counts them as matched no record.",
    fix: "Each failure names its record. Correct those values to numbers, then ask the assistant to retry them, or ask it to fill the records by a text column instead. Editing records needs permission to edit their entity.",
    related: [{ surface: "glossary", title: "Bulk Action" }],
    aliases: [
      "key isn't a number",
      "number column match failed",
      "keys matched no record",
    ],
  },
  // #1443: a source record with no key value matches no target record.
  {
    symptom:
      "A transform to another entity reported records with no key as failed",
    cause:
      "A transform that writes to another entity finds each record by a key column of yours. A record with nothing in that column, or only spaces, matches no record, so the transform writes nothing for it and lists it as failed. Before this was fixed, such records added one record to the other entity whose id was blank or the word null, and each later one overwrote it.",
    fix: "Each failure names its record. Fill in the key for those records, then ask the assistant to retry them. If an earlier transform added a record to the other entity whose id is blank or the word null, delete it: it has only the transform's columns set. Editing records and deleting them each need permission to edit their entity.",
    related: [{ surface: "glossary", title: "Bulk Action" }],
    aliases: [
      "transform failed records with no key",
      "blank key transform",
      "record with empty id",
      "record with id null",
      "missing key value",
    ],
  },
  // #1370: Postgres's run-time refusals of a query's own values.
  {
    symptom:
      'A query or pinned result fails with "the query failed on a value"',
    cause:
      "A value in the query is one the calculation can't take: a division by zero, a date or number too large for its type, or text that can't be read as a number or date. It can come from the records themselves, so a pinned result that worked before can fail when new records arrive.",
    fix: 'Read the message after "the query failed on a value": it names the problem. Ask the assistant to guard the value, for example to skip rows whose divisor is zero or to limit the dates it uses, then pin the corrected result.',
    related: [{ surface: "glossary", title: "Function Library" }],
    aliases: ["division by zero", "out of range", "timestamp out of range"],
  },
  {
    symptom: "The bulk action buttons are unavailable",
    cause:
      "Record actions need permission to edit the entity, a connector that allows writes, and no job running on the entity. Member actions need member.role.assign or member.remove, and invitation actions member.invite. Ticking more than 500 rows one by one also disables them.",
    fix: "Hover the disabled button to see which applies. Wait for the running job to finish, ask for the permission it names, turn on writes for the connector, or select every matching record by filter instead of ticking more than 500.",
    related: [
      { surface: "glossary", title: "Bulk Action" },
      { surface: "glossary", title: "Data Lock" },
    ],
    aliases: [
      "can't bulk delete",
      "bulk actions disabled",
      "no checkboxes on records",
      "select rows greyed out",
    ],
  },
  // #1350: Settings → Calendar.
  {
    symptom: "A period set can't be deleted",
    cause:
      "Something uses it: a pin or view whose query names the set, or another period set that follows it as the fiscal year. Deleting it would break them, so the delete is refused, and the dialog lists what uses the set, naming what you can see and counting the rest.",
    fix: "Open each pin or view the dialog links to and stop it using the set. Give sets that follow the fiscal year a start of their own. Then delete again. Uses you can't see need someone who can see them to make the same change.",
    related: [{ surface: "glossary", title: "Period Set" }],
    aliases: [
      "can't delete period set",
      "period set in use",
      "delete fiscal year",
      "used by",
    ],
  },
  {
    symptom: "A period set can't be made the fiscal year",
    cause:
      "Only a set of whole years with a start of its own can be the fiscal year: 12 months from a fixed day, or 52 weeks ending near one. Sets that follow the fiscal year must also match it, months with months and weeks with weeks, so a choice that would strand them is shown but unavailable, saying which sets hold it back. Marking needs permission to change organization settings.",
    fix: "Edit the set into 12 months, or a 52-week year, with its own start. If sets that follow the fiscal year are in the way, give them a start of their own first. Without the permission, ask someone who can manage access in your organization for it.",
    related: [
      { surface: "faq", title: "How do I set my fiscal year?" },
      { surface: "glossary", title: "Fiscal Year" },
    ],
    aliases: [
      "can't mark fiscal year",
      "fiscal year option greyed out",
      "not a whole year",
      "can't change fiscal year",
    ],
  },
  {
    symptom: "I can't add another period set",
    cause:
      "An organization can have up to 50 period sets, and a set that lists its periods up to 500 of them. Each set needs a name no other set uses, built-in sets such as Calendar year included. Adding or editing period sets also needs permission to change organization settings; without it, Settings → Calendar is read-only.",
    fix: "Delete a set you no longer use, split a long list into sets by year, or give the set a name of its own. Without the permission, ask someone who can manage access in your organization for it.",
    related: [{ surface: "glossary", title: "Period Set" }],
    aliases: [
      "period set limit",
      "too many period sets",
      "calendar read only",
      "period set name taken",
    ],
  },
];

/**
 * Entries whose symptom, cause, fix or aliases contain the query, case
 * insensitively. Help's Troubleshooting tab falls back to it while a word is
 * still being typed (help search ranks whole words), like `filterFAQ` and
 * `filterGlossary` for the other tabs.
 */
export function filterTroubleshooting(
  entries: readonly TroubleshootingEntry[],
  opts: { query?: string } = {}
): TroubleshootingEntry[] {
  const q = opts.query?.trim().toLowerCase();
  if (!q) return [...entries];
  return entries.filter((e) =>
    [e.symptom, e.cause, e.fix, ...(e.aliases ?? [])].some((t) =>
      t.toLowerCase().includes(q)
    )
  );
}
