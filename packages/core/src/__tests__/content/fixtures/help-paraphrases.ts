/**
 * The paraphrase eval for help search (#1049): how real users word questions
 * the help content answers, mapped to the entry that answers them. Each must
 * rank in the top 3. Seeded from portal walk transcripts; add a phrasing
 * whenever a walk or a user finds one that misses, then fix it with an alias
 * (a content edit), not a code change.
 *
 * `expect` is `<surface>:<slug>`, slugged by `contentEntrySlug`.
 */
export const HELP_PARAPHRASES: readonly { query: string; expect: string }[] = [
  // #1418: a transform onto its own entity used to add records.
  {
    query: "transform created duplicate records",
    expect:
      "troubleshooting:a-transform-added-new-records-instead-of-filling-a-column-on-my-records",
  },
  {
    query: "new column filled on new rows instead of my records",
    expect:
      "troubleshooting:a-transform-added-new-records-instead-of-filling-a-column-on-my-records",
  },
  // #1422: a keyed write to another entity added records it didn't match.
  {
    query: "transform added records to another entity instead of matching",
    expect:
      "troubleshooting:a-transform-to-another-entity-added-records-instead-of-filling-the-ones-it-has",
  },
  {
    query: "key matched no records",
    expect:
      "troubleshooting:a-transform-to-another-entity-added-records-instead-of-filling-the-ones-it-has",
  },
  // #1470: a map shape refused for its coordinates.
  {
    query: "geometry can't be stored",
    expect: "troubleshooting:a-record-s-map-shape-won-t-save",
  },
  {
    query: "coordinates must be finite numbers",
    expect: "troubleshooting:a-record-s-map-shape-won-t-save",
  },
  // #1370: the SQL function library, by what a function is for.
  { query: "debt service coverage", expect: "function:dscr" },
  { query: "cap rate", expect: "function:cap-rate" },
  { query: "loan payment", expect: "function:pmt" },
  { query: "internal rate of return", expect: "function:irr" },
  { query: "value at risk", expect: "function:percentile" },
  { query: "fiscal quarter of a date", expect: "function:period-of" },
  // #1349: exact numbers, decimal places and units.
  { query: "how do I set a currency", expect: "glossary:unit" },
  { query: "square feet", expect: "glossary:unit" },
  { query: "rounding", expect: "glossary:decimal-places" },
  { query: "precision", expect: "glossary:decimal-places" },
  {
    query: "my spreadsheet has dollars and euros",
    expect: "faq:my-data-mixes-currencies-how-do-i-total-it",
  },
  {
    query: "exchange rate conversion",
    expect: "faq:my-data-mixes-currencies-how-do-i-total-it",
  },
  {
    query: "currency format not allowed",
    expect:
      "troubleshooting:a-number-field-mapping-says-set-decimal-places-on-the-column-instead",
  },
  {
    query: "total has no currency",
    expect: "troubleshooting:a-total-or-chart-shows-no-unit",
  },
  {
    query: "number too big",
    expect:
      "troubleshooting:a-number-has-more-than-28-digits-before-the-decimal-point",
  },
  // #1407: which time zone a time is in.
  { query: "timezone", expect: "glossary:time-zone" },
  {
    query: "what timezone are times in",
    expect: "faq:which-time-zone-are-times-shown-in",
  },
  {
    query: "change the organization timezone",
    expect: "faq:which-time-zone-are-times-shown-in",
  },
  {
    query: "time is off by a few hours",
    expect: "troubleshooting:a-time-looks-wrong",
  },
  {
    query: "everything shows UTC",
    expect: "troubleshooting:a-time-looks-wrong",
  },
  // #1350: the fiscal calendar and period sets.
  { query: "financial year", expect: "glossary:fiscal-year" },
  {
    query: "our year doesn't start in january",
    expect: "faq:how-do-i-set-my-fiscal-year",
  },
  {
    query: "change the fiscal year start",
    expect: "faq:how-do-i-set-my-fiscal-year",
  },
  {
    query: "retail calendar",
    expect: "faq:can-i-define-my-own-quarters-a-4-4-5-calendar-or-sprints",
  },
  {
    query: "two week sprints",
    expect: "faq:can-i-define-my-own-quarters-a-4-4-5-calendar-or-sprints",
  },
  {
    query: "period set in use",
    expect: "troubleshooting:a-period-set-can-t-be-deleted",
  },
  {
    query: "fiscal year option greyed out",
    expect: "troubleshooting:a-period-set-can-t-be-made-the-fiscal-year",
  },
  {
    query: "too many period sets",
    expect: "troubleshooting:i-can-t-add-another-period-set",
  },
  // #1304: bulk actions on tables.
  {
    query: "delete many records at once",
    expect: "faq:how-do-i-change-many-records-members-or-invitations-at-once",
  },
  {
    query: "remove several members",
    expect: "faq:how-do-i-change-many-records-members-or-invitations-at-once",
  },
  {
    query: "bulk delete skipped some records",
    expect: "troubleshooting:a-bulk-action-skipped-some-rows",
  },
  {
    query: "can't select records to delete",
    expect: "troubleshooting:the-bulk-action-buttons-are-unavailable",
  },
  // #845: sharing with a group or a role, and its two refusal paths.
  {
    query: "share with a group",
    expect: "faq:can-i-share-with-a-group-or-a-role",
  },
  {
    query: "share with a role",
    expect: "faq:can-i-share-with-a-group-or-a-role",
  },
  {
    query: "can't find a group to share with",
    expect: "troubleshooting:a-group-or-role-isn-t-offered-when-i-share",
  },
  {
    query: "lost access after leaving a group",
    expect:
      "troubleshooting:i-lost-access-to-an-item-after-leaving-a-group-or-role",
  },
  // #1276: a connector type the install doesn't offer.
  {
    query: "connector inactive",
    expect:
      "troubleshooting:a-connector-shows-inactive-or-its-sync-and-edits-are-paused",
  },
  // #1308: rows sharing an ID were merged during a sync.
  {
    query: "sync kept fewer records than fetched",
    expect: "troubleshooting:an-api-sync-keeps-fewer-records-than-it-fetched",
  },
  {
    query: "duplicate ids in api",
    expect: "troubleshooting:an-api-sync-keeps-fewer-records-than-it-fetched",
  },
  {
    query: "rows merged during sync",
    expect: "troubleshooting:an-api-sync-keeps-fewer-records-than-it-fetched",
  },
  {
    query: "why are records missing after sync",
    expect: "troubleshooting:an-api-sync-keeps-fewer-records-than-it-fetched",
  },
  {
    query: "id field not unique",
    expect: "troubleshooting:an-api-sync-keeps-fewer-records-than-it-fetched",
  },
  // #1310: an upstream API rate-limited a sync.
  {
    query: "sync rate limited",
    expect:
      "troubleshooting:an-api-sync-fails-because-the-api-s-request-limit-was-reached",
  },
  {
    query: "429 too many requests",
    expect:
      "troubleshooting:an-api-sync-fails-because-the-api-s-request-limit-was-reached",
  },
  {
    query: "api says too many requests",
    expect:
      "troubleshooting:an-api-sync-fails-because-the-api-s-request-limit-was-reached",
  },
  {
    query: "REST_API_RATE_LIMITED",
    expect:
      "troubleshooting:an-api-sync-fails-because-the-api-s-request-limit-was-reached",
  },
  {
    query: "sync hit the api request limit",
    expect:
      "troubleshooting:an-api-sync-fails-because-the-api-s-request-limit-was-reached",
  },
  // #1180: choosing a feature's AI model in Settings.
  {
    query: "change ai model",
    expect: "faq:how-do-i-choose-the-ai-model-a-feature-uses",
  },
  {
    query: "how do i switch the assistant to opus",
    expect: "faq:how-do-i-choose-the-ai-model-a-feature-uses",
  },
  {
    query: "using the default model",
    expect:
      "troubleshooting:settings-says-a-feature-is-using-the-default-model",
  },
  {
    query: "my model choice went back to default",
    expect:
      "troubleshooting:settings-says-a-feature-is-using-the-default-model",
  },
  {
    query: "can't change model",
    expect: "troubleshooting:i-can-t-change-the-ai-models",
  },
  {
    query: "ai model picker is read only",
    expect: "troubleshooting:i-can-t-change-the-ai-models",
  },
  {
    query: "what is an ai model",
    expect: "glossary:ai-model",
  },
  // #1177: which AI models a plan includes.
  {
    query: "what ai models are on the pro plan",
    expect: "faq:which-ai-models-does-my-plan-include",
  },
  {
    query: "can i use opus",
    expect: "faq:which-ai-models-does-my-plan-include",
  },
  // #1244: a cancelled answer.
  {
    query: "cancelled answer",
    expect: "troubleshooting:an-answer-in-a-portal-says-it-was-cancelled",
  },
  {
    query: "i cancelled but the records still changed",
    expect: "troubleshooting:an-answer-in-a-portal-says-it-was-cancelled",
  },
  // #1172: the AI service's fixed error messages.
  {
    query: "the ai took too long to respond",
    expect:
      "troubleshooting:an-ai-feature-says-the-model-took-too-long-or-is-busy",
  },
  {
    query: "assistant says the ai service is busy",
    expect:
      "troubleshooting:an-ai-feature-says-the-model-took-too-long-or-is-busy",
  },
  {
    query: "ai service isn't set up correctly",
    expect:
      "troubleshooting:an-ai-feature-says-the-ai-service-isn-t-set-up-correctly",
  },
  {
    query: "suggest transform returned an error",
    expect:
      "troubleshooting:an-ai-feature-says-the-ai-service-returned-an-error-or-an-unusable-response",
  },
  // #1131: a chart or map whose code failed to download.
  {
    query: "my map couldn't load in the portal",
    expect: "troubleshooting:a-chart-or-map-in-a-portal-says-it-couldn-t-load",
  },
  // #1163: an org URL refused for its port.
  {
    query: "my toolpack url port isn't allowed",
    expect:
      "troubleshooting:a-toolpack-or-connection-url-is-refused-because-of-its-port",
  },
  {
    query: "rest api connection on port 8443 refused",
    expect:
      "troubleshooting:a-toolpack-or-connection-url-is-refused-because-of-its-port",
  },
  // #1164: the API connector (REST or GraphQL), its limits and failures.
  {
    query: "can I connect a graphql api",
    expect: "faq:can-i-connect-a-rest-or-graphql-api",
  },
  {
    query: "rest api connector",
    expect: "faq:can-i-connect-a-rest-or-graphql-api",
  },
  {
    query: "my sync stopped early and only imported some records",
    expect: "troubleshooting:an-api-sync-stopped-before-importing-everything",
  },
  {
    query: "pagination exceeded 1000 pages",
    expect: "troubleshooting:an-api-sync-fails-at-the-1-000-page-limit",
  },
  {
    query: "graphql errors in my sync",
    expect:
      "troubleshooting:an-api-sync-fails-because-the-api-returned-graphql-errors",
  },
  {
    query: "the api returned the same cursor twice",
    expect: "troubleshooting:an-api-sync-fails-because-a-page-repeats",
  },
  // #1173: a conditional undo the server refused.
  {
    query: "undo share refused",
    expect: "troubleshooting:the-assistant-wouldn-t-undo-a-share",
  },
  {
    query: "the assistant won't undo my share",
    expect: "troubleshooting:the-assistant-wouldn-t-undo-a-share",
  },
  {
    query: "How do I bring in a spreadsheet?",
    expect: "faq:how-do-i-connect-my-first-data-source",
  },
  {
    query: "upload a csv file",
    expect: "faq:how-do-i-connect-my-first-data-source",
  },
  { query: "What is a portal?", expect: "glossary:portal" },
  // #1248: a pin's data access.
  { query: "publish pin as group", expect: "glossary:data-access" },
  {
    query: "pin shows each person their own data",
    expect: "glossary:each-viewer",
  },
  {
    query: "pin group was deleted",
    expect: "troubleshooting:a-pin-says-its-group-was-deleted",
  },
  // #1139: the start entry, however a new portal is named.
  {
    query: "new portal",
    expect: "faq:how-do-i-start-asking-questions-about-my-data",
  },
  {
    query: "start a portal",
    expect: "faq:how-do-i-start-asking-questions-about-my-data",
  },
  {
    query: "launch a portal",
    expect: "faq:how-do-i-start-asking-questions-about-my-data",
  },
  { query: "How do I create a station?", expect: "glossary:station" },
  {
    query: "why can't I see any data",
    expect: "faq:why-are-the-assistant-s-answers-vague-or-missing-my-data",
  },
  {
    // #1049 slice 2: the troubleshooting entry is the more specific answer.
    query: "my sync failed",
    expect: "troubleshooting:a-sync-or-import-job-failed",
  },
  { query: "what made my job fail", expect: "faq:why-did-my-job-fail" },
  {
    query: "how do I add a teammate",
    expect: "faq:how-do-i-invite-someone-to-my-organization",
  },
  {
    query: "how much does it cost to upgrade",
    expect: "faq:how-do-i-upgrade-my-plan",
  },
  {
    query: "save a chart for later",
    expect: "faq:how-do-i-save-results-from-a-portal-session",
  },
  { query: "pin a result", expect: "glossary:pinned-result" },
  { query: "put my data on a map", expect: "faq:can-i-show-my-data-on-a-map" },
  {
    query: "who can see my stuff",
    expect: "faq:how-do-i-control-who-can-see-and-change-things",
  },
  {
    query: "the button is greyed out",
    expect: "faq:why-is-an-action-missing-or-greyed-out-for-me",
  },
  { query: "audit log", expect: "faq:where-can-i-see-who-changed-what" },
  { query: "what's a tool pack", expect: "faq:what-are-tool-packs" },
  {
    query: "message limit",
    expect: "faq:is-there-a-limit-on-how-many-messages-i-can-send",
  },
  {
    query: "refresh my chart with new data",
    expect: "faq:how-do-i-refresh-a-chart-map-or-table-with-the-latest-data",
  },
  {
    query: "what does pending mean for a job",
    expect: "faq:what-do-job-statuses-mean",
  },
  { query: "rename my company", expect: "faq:how-do-i-rename-my-organization" },
  { query: "delete my account", expect: "faq:how-do-i-delete-my-organization" },
  { query: "single sign-on", expect: "glossary:sso" },
  { query: "what is a view", expect: "faq:what-is-a-view" },
  {
    query: "difference between connector and entity",
    expect: "faq:what-s-the-difference-between-a-connector-and-an-entity",
  },
  { query: "how do tags work", expect: "faq:how-do-tags-work" },
  // #1072
  { query: "how do favorites work", expect: "faq:how-do-favorites-work" },
  { query: "star a station", expect: "faq:how-do-favorites-work" },
  { query: "what is a favorite", expect: "glossary:favorite" },
  { query: "write my own tool", expect: "glossary:custom-toolpack" },
  { query: "convert addresses to coordinates", expect: "glossary:geocoding" },
  { query: "who manages billing", expect: "faq:who-can-manage-billing" },
  {
    query: "how should I phrase questions",
    expect: "faq:how-should-i-word-my-questions-to-get-better-answers",
  },
  { query: "what is a role", expect: "glossary:role" },
  {
    query: "share a pinned chart with someone",
    expect: "faq:what-do-people-see-when-i-share-a-pinned-result",
  },
  // #1049 slice 2: troubleshooting
  {
    query: "it says permission denied",
    expect: "troubleshooting:it-says-you-don-t-have-permission-to",
  },
  {
    query: "the import worked but nothing showed up",
    expect: "troubleshooting:an-import-finished-but-no-records-appeared",
  },
  // #1458: an upload with no data is refused by name.
  {
    query: "empty file",
    expect: "troubleshooting:a-file-upload-says-the-file-has-no-data",
  },
  {
    query: "file has no data",
    expect: "troubleshooting:a-file-upload-says-the-file-has-no-data",
  },
  // #1121: the browser's raw text, which the app used to show.
  {
    query: "it says failed to fetch",
    expect: "troubleshooting:something-couldn-t-reach-the-server",
  },
  {
    query: "network error when saving",
    expect: "troubleshooting:something-couldn-t-reach-the-server",
  },
  {
    query: "entity is locked by a job",
    expect: "troubleshooting:actions-are-paused-because-a-job-is-running",
  },
  {
    query: "tool pack not included in my plan",
    expect: "troubleshooting:a-tool-pack-shows-not-included-in-your-plan",
  },
  {
    query: "I hit my turn limit",
    expect: "troubleshooting:the-assistant-says-i-ve-reached-my-turn-limit",
  },
  {
    query: "the sync job failed",
    expect: "troubleshooting:a-sync-or-import-job-failed",
  },
  // #1076: the command palette.
  { query: "keyboard shortcut to search", expect: "glossary:command-palette" },
  { query: "what does ctrl k do", expect: "glossary:command-palette" },
  {
    query: "How do I find something quickly?",
    expect: "faq:how-do-i-find-something-quickly",
  },
  {
    query: "search doesn't find my view",
    expect: "troubleshooting:the-command-palette-doesn-t-find-something",
  },
  {
    query: "invitation email didn't arrive",
    expect: "troubleshooting:an-invitation-email-didn-t-arrive",
  },
  {
    query: "bounced",
    expect: "troubleshooting:an-invitation-shows-bounced-or-marked-as-spam",
  },
  // #1181: the org's own AI provider accounts.
  {
    query: "can we use our own openai key",
    expect: "faq:can-we-use-our-own-ai-provider-account",
  },
  {
    query: "AI is paused for the portal agent",
    expect:
      "troubleshooting:ai-is-paused-for-a-feature-that-runs-on-our-own-provider-account",
  },
  {
    query: "provider account refused the request",
    expect:
      "troubleshooting:ai-is-paused-for-a-feature-that-runs-on-our-own-provider-account",
  },
  {
    query: "my api key test failed",
    expect:
      "troubleshooting:saving-a-provider-account-says-the-provider-didn-t-accept-the-key",
  },
  {
    query: "email limit",
    expect:
      "troubleshooting:invitations-aren-t-being-emailed-the-daily-limit-was-reached",
  },
  // #1389: pinning a view or an entity without the assistant.
  { query: "pin a view", expect: "faq:how-do-i-pin-a-saved-view-or-an-entity" },
  {
    query: "save a table to my dashboard",
    expect: "faq:how-do-i-pin-a-saved-view-or-an-entity",
  },
  {
    query: "my pinned view was deleted",
    expect: "troubleshooting:a-pin-says-its-source-was-deleted",
  },
  // #1459: a job waiting for its organization's running job, or for a worker.
  {
    query: "job pending not started",
    expect: "troubleshooting:my-job-says-pending-and-hasn-t-started",
  },
  {
    query: "my bulk job is queued",
    expect: "troubleshooting:my-job-says-pending-and-hasn-t-started",
  },
  {
    query: "waiting to start",
    expect: "troubleshooting:my-job-says-pending-and-hasn-t-started",
  },
  {
    query: "job stuck in pending",
    expect: "troubleshooting:my-job-says-pending-and-hasn-t-started",
  },
  // #1480: the commit's refusal, in its own words and the user's.
  {
    query: 'The key "contacts" is already used by the connector "Sales 2024"',
    expect:
      "troubleshooting:commit-says-an-entity-key-is-already-used-by-another-connector",
  },
  {
    query: "import fails because the entity key is taken",
    expect:
      "troubleshooting:commit-says-an-entity-key-is-already-used-by-another-connector",
  },
  {
    query: "duplicate entity key when importing a second spreadsheet",
    expect:
      "troubleshooting:commit-says-an-entity-key-is-already-used-by-another-connector",
  },
  // #1484: the create dialogs' refusal, in its own words and the user's.
  {
    query: "key already exists",
    expect:
      "troubleshooting:creating-an-entity-or-column-definition-says-the-key-is-already-used",
  },
  {
    query:
      'Your organization already has a column definition with the key "customer_name"',
    expect:
      "troubleshooting:creating-an-entity-or-column-definition-says-the-key-is-already-used",
  },
  {
    query: "can't create a column definition, key taken",
    expect:
      "troubleshooting:creating-an-entity-or-column-definition-says-the-key-is-already-used",
  },
];

/** Queries nothing in the help content covers: each must return no match. */
export const HELP_NONSENSE: readonly string[] = [
  "zzzz qqqq",
  "weather in paris",
  "best pizza recipe",
  "asdf jkl",
  "football scores tonight",
  "translate hello to french",
];
