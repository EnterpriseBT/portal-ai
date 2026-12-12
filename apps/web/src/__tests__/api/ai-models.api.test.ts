import { jest, describe, it, expect } from "@jest/globals";

type MutationConfig = {
  url: string;
  method: string;
  onPermissionDenied: { invalidate: (vars: unknown) => unknown[] };
};

const useAuthQuery = jest.fn((...args: unknown[]) => args);
jest.unstable_mockModule("../../utils/api.util", () => ({
  useAuthQuery,
  useAuthMutation: jest.fn((config: MutationConfig) => config),
}));

const { queryKeys } = await import("../../api/keys");
const { aiModels, aiModelSaveKeys } = await import("../../api/ai-models.api");

describe("sdk.aiModels (#1179)", () => {
  it("reads the settings under the aiModels key", () => {
    aiModels.get();
    expect(useAuthQuery).toHaveBeenCalledWith(
      queryKeys.aiModels.get(),
      "/api/organization/ai-models",
      undefined,
      undefined
    );
    const root = queryKeys.aiModels.root;
    expect(queryKeys.aiModels.get().slice(0, root.length)).toEqual(root);
  });

  it("a save refreshes the settings query, the provider accounts and the activity log (case 56)", () => {
    // The key a caller passes as the call's `invalidate` prefix-matches the
    // settings read. The accounts list the features on them (#1181).
    expect(aiModelSaveKeys()).toEqual([
      queryKeys.aiModels.root,
      queryKeys.aiCredentials.root,
      queryKeys.auditLog.root,
    ]);
    const [key] = aiModelSaveKeys() as unknown[][];
    expect(queryKeys.aiModels.get().slice(0, key.length)).toEqual(key);
  });

  it("PATCHes the settings, and a refusal refetches them and the caller's capabilities", () => {
    const config = aiModels.update() as unknown as MutationConfig;
    expect(config.url).toBe("/api/organization/ai-models");
    expect(config.method).toBe("PATCH");
    expect(config.onPermissionDenied.invalidate({})).toEqual([
      queryKeys.aiModels.root,
      queryKeys.organizations.current(),
    ]);
  });
});
