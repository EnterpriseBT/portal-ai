import { describe, it, expect, jest } from "@jest/globals";

import {
  ALL_TOOL_CAPABILITIES,
  BUILTIN_TOOLPACKS,
  TOOL_AUTHORIZATION,
} from "@portalai/core/registries";

import { BulkActionStartTool } from "../../tools/bulk-action-start.tool.js";
import type { BulkActionStartToolDeps } from "../../tools/bulk-action-start.tool.js";
import { ApiError } from "../../services/http.service.js";
import { ApiCode } from "../../constants/api-codes.constants.js";
import type { PermissionContext } from "../../services/permission.service.js";

type Built = { execute: (input: unknown) => Promise<Record<string, unknown>> };
const run = (t: unknown, input: unknown) => (t as Built).execute(input);

const caller = {
  organizationId: "org-1",
  userId: "user-1",
} as unknown as PermissionContext;

const BOTH = new Set(["entity_management", "member_management"]);

function build(
  deps: BulkActionStartToolDeps = {},
  portalId: string | null = "portal-1",
  packs: ReadonlySet<string> = BOTH
) {
  const start = jest.fn(async () => ({ jobId: "job-1", expectedRows: 42 }));
  const assertEntityInScope = jest.fn(async () => {});
  const t = new BulkActionStartTool().build(
    portalId,
    "station-1",
    caller,
    packs,
    {
      start,
      assertEntityInScope,
      isQueued: async () => false,
      ...deps,
    }
  );
  return { t, start, assertEntityInScope };
}

const records = { kind: "entity_record", connectorEntityId: "ce-1" };

describe("BulkActionStartTool (#1304)", () => {
  it("starts the route's job with the session's portal and returns a progress block", async () => {
    const { t, start, assertEntityInScope } = build();
    const out = await run(t, {
      actionId: "entity_record.delete",
      target: records,
      selection: { kind: "ids", ids: ["r1", "r2"] },
    });
    expect(assertEntityInScope).toHaveBeenCalledWith("station-1", "ce-1");
    expect(start).toHaveBeenCalledWith(
      caller,
      {
        actionId: "entity_record.delete",
        target: records,
        selection: { kind: "ids", ids: ["r1", "r2"] },
        input: {},
      },
      { portalId: "portal-1" }
    );
    expect(out).toMatchObject({
      jobId: "job-1",
      expectedRows: 42,
      blockKind: "bulk-job-progress",
      blockContent: { jobId: "job-1", expectedRecords: 42 },
    });
  });

  // #1459: a job started while the organization already runs its cap of
  // bulk jobs waits; the result says so, so the agent doesn't say it started.
  // The route's response is unchanged: `queued` is the tool's alone.
  it.each([
    [false, /^Started on 42 rows\./],
    [
      true,
      /^Queued: it starts by itself when your organization's running bulk job finishes\. It runs on 42 rows\./,
    ],
  ])(
    "reports queued: %s from the organization's running jobs",
    async (queued, message) => {
      const isQueued = jest.fn(async () => queued);
      const { t } = build({ isQueued });
      const out = await run(t, {
        actionId: "entity_record.delete",
        target: records,
        selection: { kind: "ids", ids: ["r1", "r2"] },
      });
      expect(isQueued).toHaveBeenCalledWith("job-1");
      expect(out).toMatchObject({ jobId: "job-1", queued });
      expect(out.message).toMatch(message);
    }
  );

  // #1459 code review: the job has started when this check runs, so its
  // failure mustn't read as "couldn't start".
  it("reports a started job when the queued check fails", async () => {
    const { t } = build({
      isQueued: async () => {
        throw new Error("db down");
      },
    });
    const out = await run(t, {
      actionId: "entity_record.delete",
      target: records,
      selection: { kind: "ids", ids: ["r1", "r2"] },
    });
    expect(out).toMatchObject({
      jobId: "job-1",
      queued: false,
      message: "Started on 42 rows.",
    });
    expect(out.success).toBeUndefined();
  });

  it("sends a filter object as the records list's base64 filters", async () => {
    const { t, start } = build();
    const filter = {
      combinator: "and",
      conditions: [{ field: "region", operator: "eq", value: "EMEA" }],
    };
    await run(t, {
      actionId: "entity_record.edit",
      target: records,
      selection: { kind: "filter", filter, isValid: true },
      input: { data: { region: "APAC" } },
    });
    const body = (start.mock.calls[0] as unknown[])[1] as {
      selection: { filters: string; isValid: boolean };
    };
    expect(body.selection.isValid).toBe(true);
    expect(
      JSON.parse(
        Buffer.from(body.selection.filters, "base64").toString("utf-8")
      )
    ).toEqual(filter);
  });

  it("checks no station scope for member actions", async () => {
    const { t, start, assertEntityInScope } = build({}, null);
    await run(t, {
      actionId: "member.add_role",
      target: { kind: "member" },
      selection: { kind: "ids", ids: ["u1"] },
      input: { roleSlug: "admin" },
    });
    expect(assertEntityInScope).not.toHaveBeenCalled();
    expect((start.mock.calls[0] as unknown[])[2]).toEqual({ portalId: null });
  });

  it.each([
    [
      "an action that doesn't fit its target",
      {
        actionId: "member.remove",
        target: records,
        selection: { kind: "ids", ids: ["r1"] },
      },
    ],
    [
      "a filter over members",
      {
        actionId: "member.remove",
        target: { kind: "member" },
        selection: { kind: "filter" },
      },
    ],
  ])("refuses %s as the route does, starting nothing", async (_l, input) => {
    const { t, start } = build();
    const out = await run(t, input);
    expect(out).toMatchObject({
      success: false,
      code: ApiCode.BULK_ACTION_INVALID_PAYLOAD,
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("relays the service's refusal: a running job, a missing permission", async () => {
    for (const err of [
      new ApiError(
        409,
        ApiCode.ENTITY_LOCKED_BY_JOB,
        "Revalidation is running on this entity.",
        {
          details: { runningJobs: [] },
        }
      ),
      new ApiError(
        403,
        ApiCode.PERMISSION_DENIED,
        "You don't have permission to remove members."
      ),
    ]) {
      const { t } = build({ start: async () => Promise.reject(err) });
      const out = await run(t, {
        actionId: "member.remove",
        target: { kind: "member" },
        selection: { kind: "ids", ids: ["u1"] },
      });
      expect(out).toMatchObject({
        success: false,
        code: err.code,
        message: err.message,
      });
    }
  });

  // Code review: one pack must not bring the other's actions.
  it.each([
    [
      "a record action without Entity Management",
      new Set(["member_management"]),
      {
        actionId: "entity_record.delete",
        target: records,
        selection: { kind: "filter" },
      },
    ],
    [
      "a member action without Members",
      new Set(["entity_management"]),
      {
        actionId: "member.remove",
        target: { kind: "member" },
        selection: { kind: "ids", ids: ["u1"] },
      },
    ],
  ])("refuses %s, starting nothing", async (_l, packs, input) => {
    const { t, start } = build({}, "portal-1", packs);
    const out = await run(t, input);
    expect(out).toMatchObject({
      success: false,
      code: ApiCode.STATION_TOOLPACK_NOT_ENTITLED,
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("hides an unexpected failure's text", async () => {
    const { t } = build({
      start: async () => Promise.reject(new Error("connection reset")),
    });
    const out = await run(t, {
      actionId: "invitation.revoke",
      target: { kind: "invitation" },
      selection: { kind: "ids", ids: ["i1"] },
    });
    expect(out).toMatchObject({
      success: false,
      code: "BULK_JOB_PREFLIGHT_FAILED",
    });
    expect(JSON.stringify(out)).not.toContain("connection reset");
  });

  it("is listed once in each of entity_management and member_management, free, service-authorized", () => {
    for (const slug of ["entity_management", "member_management"]) {
      const pack = BUILTIN_TOOLPACKS.find((p) => p.slug === slug)!;
      expect(
        pack.tools.filter((tool) => tool.name === "bulk_action_start")
      ).toHaveLength(1);
    }
    expect(ALL_TOOL_CAPABILITIES.bulk_action_start).toMatchObject({
      costHint: "free",
      resultKind: "progress",
      writes: [],
    });
    expect(TOOL_AUTHORIZATION.bulk_action_start).toBeUndefined();
  });
});
