#!/usr/bin/env node
/**
 * Measure the portal agent's prompt prefix in tokens (#1232).
 *
 *   npm run measure:agent-prefix            # table
 *   npm run measure:agent-prefix -- --json  # JSON
 *
 * The npm script first runs the "agent prompt prefix budget" block of
 * `tools.service.test.ts` with AGENT_PREFIX_DUMP set, which writes every
 * built-in tool definition (the widest surface, all 13 packs) and the system
 * prompt for the Playground fixture to `.agent-prefix.json`. This script
 * reads that file and asks Anthropic's free `count_tokens` endpoint how many
 * input tokens each part costs on the agent role's model (its default, or
 * AI_MODEL_AGENT), through ANTHROPIC_BASE_URL when that is set.
 *
 * This is developer tooling. It calls the Anthropic API with the developer's
 * own ANTHROPIC_API_KEY, never runs in CI or in an install, and so needs no
 * subprocessor or egress entry: the app's own Anthropic egress is already
 * listed. CI's offline guard is the character budgets in
 * `__tests__/services/agent-prefix.budgets.ts`.
 *
 * The per-tool rows leave out the tool-use overhead every request with tools
 * pays once; it is reported as its own row, so the rows add up to the block.
 *
 * Exit codes: 0 measured · 1 API, input or model error · 2 the agent connection's key variable (ANTHROPIC_API_KEY by default) unset.
 */
import { readFileSync } from "node:fs";

import { entryConnection, roleEntry } from "../config/ai-catalog.config.js";

const DEFAULT_BASE_URL = "https://api.anthropic.com/v1";

interface DumpedTool {
  name: string;
  description: string;
  input_schema: unknown;
}

interface Dump {
  tools: DumpedTool[];
  /** One prompt before the stable/variable split, two parts after. */
  system: Record<string, string>;
}

/** The smallest tool the API accepts: what a one-tool request costs with
 *  no definition to speak of. Subtracting it leaves a tool's own tokens. */
const MINIMAL_TOOL: DumpedTool = {
  name: "x",
  description: "",
  input_schema: { type: "object", properties: {} },
};

const MESSAGES = [{ role: "user", content: "hi" }];

let MODEL = "";
let COUNT_TOKENS_URL = "";

async function countTokens(
  apiKey: string,
  body: { tools?: DumpedTool[]; system?: string }
): Promise<number> {
  const res = await fetch(COUNT_TOKENS_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({ model: MODEL, messages: MESSAGES, ...body }),
  });
  if (!res.ok) {
    throw new Error(`count_tokens ${res.status}: ${await res.text()}`);
  }
  const json = (await res.json()) as { input_tokens: number };
  return json.input_tokens;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const dumpPath = args.find((a) => !a.startsWith("--"));
  if (!dumpPath) {
    console.error("usage: measure-agent-prefix <dump.json> [--json]");
    process.exit(1);
  }

  const agentModel = roleEntry("agent");
  const connection = entryConnection(agentModel);
  if (connection.type !== "anthropic") {
    console.error(
      `The agent role's model (${agentModel.id}) is not an Anthropic model; count_tokens can't measure it.`
    );
    process.exit(1);
  }
  // The agent's own connection: its key variable and base URL (#1176). The
  // implicit one reads ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL.
  const apiKey = process.env[connection.apiKeyEnv];
  if (!apiKey) {
    console.error(`${connection.apiKeyEnv} is not set (apps/api/.env).`);
    process.exit(2);
  }
  MODEL = agentModel.model;
  const baseUrl = (connection.baseURL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  COUNT_TOKENS_URL = `${baseUrl}/messages/count_tokens`;

  const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Dump;

  const baseline = await countTokens(apiKey, {});
  const minimal = await countTokens(apiKey, { tools: [MINIMAL_TOOL] });
  const toolBlock =
    (await countTokens(apiKey, { tools: dump.tools })) - baseline;

  const perTool: { name: string; tokens: number }[] = [];
  for (const t of dump.tools) {
    const tokens = (await countTokens(apiKey, { tools: [t] })) - minimal;
    perTool.push({ name: t.name, tokens });
  }
  perTool.sort((a, b) => b.tokens - a.tokens);
  // What the block costs beyond its tools' own tokens: the tool-use preamble
  // and per-tool framing, which the per-tool rows subtract.
  const toolOverhead =
    toolBlock - perTool.reduce((sum, t) => sum + t.tokens, 0);

  const system: Record<string, number> = {};
  for (const [part, text] of Object.entries(dump.system)) {
    system[part] = (await countTokens(apiKey, { system: text })) - baseline;
  }
  const systemTotal = Object.values(system).reduce((a, b) => a + b, 0);

  const result = {
    model: MODEL,
    toolCount: dump.tools.length,
    toolBlock,
    toolOverhead,
    system,
    total: toolBlock + systemTotal,
    perTool,
  };

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const row = (label: string, n: number) =>
    console.log(`${label.padEnd(34)}${String(n).padStart(8)}`);
  console.log(`Agent prompt prefix on ${MODEL} (input tokens)\n`);
  row(`Tool block (${dump.tools.length} tools)`, toolBlock);
  row("  of which tool-use overhead", toolOverhead);
  for (const [part, n] of Object.entries(system)) row(`System: ${part}`, n);
  row("Total", result.total);
  console.log("\nPer tool, largest first (tokens over a minimal tool):\n");
  for (const t of perTool) row(`  ${t.name}`, t.tokens);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
