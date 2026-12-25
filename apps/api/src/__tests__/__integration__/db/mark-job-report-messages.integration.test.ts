import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

/**
 * #1423: 0172 marks the job reports stored before notifyJobTerminal wrote
 * `jobReport`, so the history replay gives them to the model as the
 * platform's notes. Only reports are marked: not a cancelled turn, not a
 * reply without a model that called tools. A second run changes nothing.
 */
describe("0172 mark-job-report-messages (#1423)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;
  let orgId: string;
  let portalId: string;

  const migration = readFileSync(
    join(process.cwd(), "drizzle/0172_mark-job-report-messages.sql"),
    "utf8"
  );
  const runMigration = () => connection.unsafe(migration);

  async function message(blocks: unknown[], model: unknown = null) {
    const id = generateId();
    await db.insert(schema.portalMessages).values({
      id,
      organizationId: orgId,
      portalId,
      role: "assistant",
      blocks,
      model,
      created: Date.now(),
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    return id;
  }

  async function firstBlock(id: string) {
    const [row] = await db
      .select()
      .from(schema.portalMessages)
      .where(eq(schema.portalMessages.id, id));
    return (row.blocks as Record<string, unknown>[])[0];
  }

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
    let userId: string;
    ({ organizationId: orgId, userId } = await seedUserAndOrg(
      db,
      "auth0|mark-job-report-messages"
    ));
    const stationId = generateId();
    await db.insert(schema.stations).values({
      id: stationId,
      organizationId: orgId,
      name: "Station",
      description: null,
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    portalId = generateId();
    await db.insert(schema.portals).values({
      id: portalId,
      organizationId: orgId,
      stationId,
      name: "Portal",
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
  });

  afterEach(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  it("marks each kind of report with its status, and its job id when a failures table names it", async () => {
    const done = await message([
      { type: "text", content: "Done — 1500 records written in 1s." },
    ]);
    const partial = await message([
      { type: "text", content: "Done — 3 of 5 records written in 2s." },
      {
        type: "bulk-failures-table",
        content: { jobId: "job-7", failures: [] },
      },
    ]);
    const cancelled = await message([
      {
        type: "text",
        content:
          "Cancelled at 47 records. Already-committed batches are preserved.",
      },
    ]);
    const failed = await message([
      { type: "text", content: "Failed: syntax error at AS." },
    ]);

    await runMigration();

    expect((await firstBlock(done)).jobReport).toEqual({
      status: "completed",
    });
    expect((await firstBlock(partial)).jobReport).toEqual({
      jobId: "job-7",
      status: "completed",
    });
    expect((await firstBlock(cancelled)).jobReport).toEqual({
      status: "cancelled",
    });
    expect((await firstBlock(failed)).jobReport).toEqual({
      status: "failed",
    });
    // The text the transcript renders is unchanged.
    expect((await firstBlock(done)).content).toBe(
      "Done — 1500 records written in 1s."
    );
  });

  it("leaves a cancelled turn, a model's reply and a tool-calling reply unmarked", async () => {
    const cancelledTurn = await message([
      { type: "text", content: "Done — partial answer" },
      {
        type: "turn-cancelled",
        content: { cancelledAt: 1, cancelledBy: "u" },
      },
    ]);
    const modelReply = await message(
      [{ type: "text", content: "Done — 3 records written in 1s." }],
      { provider: "anthropic", modelId: "m" }
    );
    const toolReply = await message([
      { type: "text", content: "Done — checking." },
      {
        type: "tool-call",
        toolCallId: "tc-1",
        toolName: "sql_query",
        input: {},
      },
      {
        type: "tool-result",
        toolCallId: "tc-1",
        toolName: "sql_query",
        content: {},
      },
    ]);
    const other = await message([{ type: "text", content: "Here you go." }]);

    await runMigration();

    for (const id of [cancelledTurn, modelReply, toolReply, other]) {
      expect((await firstBlock(id)).jobReport).toBeUndefined();
    }
  });

  it("a second run keeps an existing marker", async () => {
    const id = await message([
      {
        type: "text",
        content: "Done — 5 records written in 1s.",
        jobReport: { jobId: "job-1", status: "completed" },
      },
    ]);

    await runMigration();
    await runMigration();

    expect((await firstBlock(id)).jobReport).toEqual({
      jobId: "job-1",
      status: "completed",
    });
  });
});
