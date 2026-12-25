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
 * platform's notes. A row is marked only when the job it reports is found
 * (same portal and creator, the template's status, ended within 10 s before
 * it): a model reply saved before 0151 has no model either, and one that
 * copied a report must stay the model's own words. A second run changes
 * nothing.
 */
describe("0172 mark-job-report-messages (#1423)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;
  let orgId: string;
  let portalId: string;
  let userId: string;

  const migration = readFileSync(
    join(process.cwd(), "drizzle/0172_mark-job-report-messages.sql"),
    "utf8"
  );
  const runMigration = () => connection.unsafe(migration);

  const T = 1_800_000_000_000;

  async function message(
    blocks: unknown[],
    { model = null, created = T }: { model?: unknown; created?: number } = {}
  ) {
    const id = generateId();
    await db.insert(schema.portalMessages).values({
      id,
      organizationId: orgId,
      portalId,
      role: "assistant",
      blocks,
      model,
      created,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    return id;
  }

  /** A portal job that ended at `endedAt`: a cancel sets only `updated`. */
  async function job(status: string, endedAt: number) {
    const id = generateId();
    await db.insert(schema.jobs).values({
      id,
      organizationId: orgId,
      type: "bulk_transform",
      status,
      progress: 100,
      metadata: { portalId },
      attempts: 1,
      maxAttempts: 3,
      lockScopes: [],
      completedAt: status === "cancelled" ? null : endedAt,
      created: endedAt - 5_000,
      createdBy: userId,
      updated: endedAt,
      updatedBy: userId,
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

  it("marks each kind of report with its job, found by portal, creator, status and time", async () => {
    const doneJob = await job("completed", T - 400);
    const done = await message([
      { type: "text", content: "Done — 1500 records written in 1s." },
    ]);
    const cancelJob = await job("cancelled", T + 59_900);
    const cancelled = await message(
      [
        {
          type: "text",
          content:
            "Cancelled at 47 records. Already-committed batches are preserved.",
        },
      ],
      { created: T + 60_000 }
    );
    const failJob = await job("failed", T + 119_000);
    const failed = await message(
      [
        { type: "text", content: "Failed: syntax error at AS." },
        {
          type: "bulk-failures-table",
          content: { jobId: "ignored", failures: [] },
        },
      ],
      { created: T + 120_000 }
    );

    await runMigration();

    expect((await firstBlock(done)).jobReport).toEqual({
      jobId: doneJob,
      status: "completed",
    });
    expect((await firstBlock(cancelled)).jobReport).toEqual({
      jobId: cancelJob,
      status: "cancelled",
    });
    expect((await firstBlock(failed)).jobReport).toEqual({
      jobId: failJob,
      status: "failed",
    });
    // The text the transcript renders is unchanged.
    expect((await firstBlock(done)).content).toBe(
      "Done — 1500 records written in 1s."
    );
  });

  it("leaves a model's copied report unmarked when no job ended just before it", async () => {
    await job("completed", T - 30_000);
    const copied = await message([
      { type: "text", content: "Done — 1500 records written in 1s." },
    ]);
    // A job that ended in time, but with another status than the text's.
    await job("failed", T + 999_500);
    const wrongStatus = await message(
      [{ type: "text", content: "Done — 3 records written in 1s." }],
      { created: T + 1_000_000 }
    );

    await runMigration();

    expect((await firstBlock(copied)).jobReport).toBeUndefined();
    expect((await firstBlock(wrongStatus)).jobReport).toBeUndefined();
  });

  it("leaves a cancelled turn, a model's reply and a tool-calling reply unmarked", async () => {
    await job("completed", T - 100);
    const cancelledTurn = await message([
      { type: "text", content: "Done — partial answer" },
      {
        type: "turn-cancelled",
        content: { cancelledAt: 1, cancelledBy: "u" },
      },
    ]);
    const modelReply = await message(
      [{ type: "text", content: "Done — 3 records written in 1s." }],
      { model: { provider: "anthropic", modelId: "m" } }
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
    await job("completed", T - 100);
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
