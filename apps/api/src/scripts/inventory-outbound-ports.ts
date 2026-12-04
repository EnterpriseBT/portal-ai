/**
 * #1163: inventory every stored org URL that uses a port other than 80/443,
 * before the security groups drop all other ports. Read-only.
 *
 * Rows come from the env's database, either directly:
 *   DATABASE_URL=… npx tsx src/scripts/inventory-outbound-ports.ts
 * or, for an AWS env reached through the bastion, as JSON from psql:
 *   npx portalops db psql --env app-dev -- -tAc "$(npx tsx src/scripts/inventory-outbound-ports.ts --print-sql)" \
 *     | npx tsx src/scripts/inventory-outbound-ports.ts --stdin
 *
 * Prints a JSON array of { orgId, kind, id, url, port }: ids only, no org
 * or connection names, so the result can be recorded on the public issue.
 * Production semantics: loopback isn't exempt, since production refuses it.
 */
import postgres from "postgres";

export interface StoredUrl {
  orgId: string;
  kind: "toolpack" | "rest";
  id: string;
  url: string;
}

export interface DisallowedUrl extends StoredUrl {
  port: number;
}

const ALLOWED = new Set([80, 443]);

function effectivePort(raw: string): number | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.port !== "") return Number(url.port);
  return url.protocol === "http:" ? 80 : 443;
}

/** The stored URLs whose port isn't 80 or 443 (malformed URLs skipped). */
export function pickDisallowed(rows: StoredUrl[]): DisallowedUrl[] {
  return rows.flatMap((row) => {
    const port = effectivePort(row.url);
    return port === null || ALLOWED.has(port) ? [] : [{ ...row, port }];
  });
}

/** Every live toolpack endpoint and REST base URL, as one JSON array. */
export const INVENTORY_SQL = `
select coalesce(json_agg(r), '[]'::json) from (
  select t.organization_id as "orgId", 'toolpack' as kind, t.id, e.value as url
    from organization_toolpacks t,
         jsonb_each_text(t.endpoints) e
   where t.deleted is null
  union all
  select c.organization_id, 'rest', c.id, c.config->>'baseUrl'
    from connector_instances c
   where c.deleted is null and c.config ? 'baseUrl'
) r`.trim();

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--print-sql")) {
    process.stdout.write(INVENTORY_SQL.replace(/\s+/g, " ") + "\n");
    return;
  }
  let rows: StoredUrl[];
  if (args.includes("--stdin")) {
    rows = JSON.parse((await readStdin()).trim() || "[]") as StoredUrl[];
  } else {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL not set (or pass --stdin)");
    const sql = postgres(url, { max: 1 });
    try {
      const [first] = await sql.unsafe(INVENTORY_SQL);
      rows = Object.values(first)[0] as StoredUrl[];
    } finally {
      await sql.end();
    }
  }
  const hits = pickDisallowed(rows);
  process.stdout.write(
    JSON.stringify({ scanned: rows.length, disallowed: hits }, null, 2) + "\n"
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  });
}
