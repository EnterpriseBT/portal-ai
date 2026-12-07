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
 * input tokens each part costs on the agent's default model.
 *
 * This is developer tooling. It calls the Anthropic API with the developer's
 * own ANTHROPIC_API_KEY, never runs in CI or in an install, and so needs no
 * subprocessor or egress entry: the app's own Anthropic egress is already
 * listed. CI's offline guard is the character budgets in
 * `__tests__/services/agent-prefix.budgets.ts`.
 *
 * Exit codes: 0 measured · 1 API or input error · 2 no ANTHROPIC_API_KEY.
 */
import { readFileSync } from "node:fs";

const MODEL = "claude-sonnet-4-6";
const COUNT_TOKENS_URL = "https://api.anthropic.com/v1/messages/count_tokens";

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

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error("ANTHROPIC_API_KEY is not set (apps/api/.env).");
    process.exit(2);
  }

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

  const system: Record<string, number> = {};
  for (const [part, text] of Object.entries(dump.system)) {
    system[part] = (await countTokens(apiKey, { system: text })) - baseline;
  }
  const systemTotal = Object.values(system).reduce((a, b) => a + b, 0);

  const result = {
    model: MODEL,
    toolCount: dump.tools.length,
    toolBlock,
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
  for (const [part, n] of Object.entries(system)) row(`System: ${part}`, n);
  row("Total", result.total);
  console.log("\nPer tool, largest first (tokens over a minimal tool):\n");
  for (const t of perTool) row(`  ${t.name}`, t.tokens);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
