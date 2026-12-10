import { describe, it, expect } from "@jest/globals";
import { PortalMessageSchema } from "../../models/portal-message.model.js";

const base = {
  id: "m1",
  created: 1,
  createdBy: "u1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  portalId: "p1",
  organizationId: "o1",
  role: "assistant" as const,
  blocks: [],
};

describe("PortalMessageSchema model attribution (#1179)", () => {
  it("parses with no model, a null model, and a model snapshot (case 10)", () => {
    expect(PortalMessageSchema.safeParse(base).success).toBe(true);
    expect(
      PortalMessageSchema.safeParse({ ...base, model: null }).success
    ).toBe(true);
    const model = {
      modelId: "claude-sonnet-4-6",
      displayName: "Claude Sonnet 4.6",
      account: "platform" as const,
    };
    const parsed = PortalMessageSchema.parse({ ...base, model });
    expect(parsed.model).toEqual(model);
    expect(
      PortalMessageSchema.safeParse({ ...base, model: { modelId: "x" } })
        .success
    ).toBe(false);
  });
});
