import { describe, it, expect } from "@jest/globals";

import {
  BulkActionStartRequestSchema,
  BulkActionStartResponseSchema,
} from "../../contracts/bulk-action.contract";
import {
  BULK_ACTION_MAX_IDS,
  BulkActionIdSchema,
} from "../../models/bulk-action.model";
import {
  BULK_ACTIONS,
  parseBulkActionInput,
} from "../../registries/bulk-actions";

const records = { kind: "entity_record" as const, connectorEntityId: "ce-1" };
const ids = (n: number) => ({
  kind: "ids" as const,
  ids: Array.from({ length: n }, (_, i) => `r-${i}`),
});

describe("BulkActionStartRequestSchema (#1304)", () => {
  const ok = {
    actionId: "entity_record.delete",
    target: records,
    selection: ids(2),
    input: {},
  };

  it("accepts ids and a record filter", () => {
    expect(BulkActionStartRequestSchema.safeParse(ok).success).toBe(true);
    expect(
      BulkActionStartRequestSchema.safeParse({
        ...ok,
        selection: {
          kind: "filter",
          search: "acme",
          filters: "e30=",
          isValid: true,
        },
      }).success
    ).toBe(true);
  });

  it("is strict, top level and nested", () => {
    for (const body of [
      { ...ok, extra: 1 },
      { ...ok, target: { ...records, extra: 1 } },
      { ...ok, selection: { ...ids(1), extra: 1 } },
    ])
      expect(BulkActionStartRequestSchema.safeParse(body).success).toBe(false);
  });

  it("takes 1 to the id cap, and no duplicates", () => {
    expect(
      BulkActionStartRequestSchema.safeParse({
        ...ok,
        selection: ids(BULK_ACTION_MAX_IDS),
      }).success
    ).toBe(true);
    for (const selection of [
      ids(0),
      ids(BULK_ACTION_MAX_IDS + 1),
      { kind: "ids", ids: ["a", "a"] },
    ])
      expect(
        BulkActionStartRequestSchema.safeParse({ ...ok, selection }).success
      ).toBe(false);
  });

  it("selects by filter only for records", () => {
    const r = BulkActionStartRequestSchema.safeParse({
      actionId: "member.remove",
      target: { kind: "member" },
      selection: { kind: "filter" },
      input: {},
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].path).toEqual(["selection"]);
  });

  it("refuses an action on the wrong target, and an unknown action", () => {
    const wrong = BulkActionStartRequestSchema.safeParse({
      ...ok,
      actionId: "member.remove",
    });
    expect(wrong.success).toBe(false);
    expect(wrong.error?.issues[0].path).toEqual(["actionId"]);
    expect(
      BulkActionStartRequestSchema.safeParse({
        ...ok,
        actionId: "entity_record.export",
      }).success
    ).toBe(false);
  });

  it("answers a job id and the expected rows", () => {
    expect(
      BulkActionStartResponseSchema.safeParse({
        jobId: "j-1",
        expectedRows: 12,
      }).success
    ).toBe(true);
  });
});

describe("BULK_ACTIONS registry (#1304)", () => {
  it("defines every action id, on its target", () => {
    for (const id of BulkActionIdSchema.options) {
      expect(BULK_ACTIONS[id].id).toBe(id);
      expect(id.startsWith(`${BULK_ACTIONS[id].target}.`)).toBe(true);
    }
  });

  it("confirms destructive actions, typed for a record delete over a filter", () => {
    expect(BULK_ACTIONS["entity_record.delete"]).toMatchObject({
      destructive: true,
      confirm: "typed-for-filter",
    });
    expect(BULK_ACTIONS["member.remove"]).toMatchObject({
      destructive: true,
      confirm: "count",
    });
    expect(BULK_ACTIONS["invitation.revoke"]).toMatchObject({
      destructive: true,
      confirm: "count",
    });
    expect(BULK_ACTIONS["entity_record.edit"].destructive).toBe(false);
  });

  it("parses each action's input strictly", () => {
    const good: Record<string, unknown> = {
      "entity_record.delete": {},
      "entity_record.edit": { data: { region: "EMEA" } },
      "member.add_role": { roleSlug: "analyst" },
      "member.remove_role": { roleSlug: "analyst" },
      "member.remove": {},
      "invitation.revoke": {},
      "invitation.resend": { sendEmail: true },
    };
    for (const id of BulkActionIdSchema.options) {
      expect(parseBulkActionInput(id, good[id]).success).toBe(true);
      expect(
        parseBulkActionInput(id, { ...(good[id] as object), extra: 1 }).success
      ).toBe(false);
    }
  });

  it("refuses an edit with no fields and a role change with no role", () => {
    expect(
      parseBulkActionInput("entity_record.edit", { data: {} }).success
    ).toBe(false);
    expect(
      parseBulkActionInput("member.add_role", { roleSlug: "" }).success
    ).toBe(false);
    expect(parseBulkActionInput("invitation.resend", {}).success).toBe(false);
  });

  it("names a permission for each action, never a role", () => {
    for (const id of BulkActionIdSchema.options)
      expect(BULK_ACTIONS[id].permission).toMatch(
        /^(entity\.write|member\.[a-z.]+)$/
      );
  });
});
