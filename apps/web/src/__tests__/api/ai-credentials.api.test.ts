import { jest, describe, it, expect } from "@jest/globals";

type MutationConfig = {
  url: string | ((vars: unknown) => string);
  method?: string;
  body?: (vars: unknown) => unknown;
  timeoutMs?: number;
  onPermissionDenied?: { invalidate: (vars: unknown) => unknown[] };
};

const useAuthQuery = jest.fn((...args: unknown[]) => args);
jest.unstable_mockModule("../../utils/api.util", () => ({
  useAuthQuery,
  useAuthMutation: jest.fn((config: MutationConfig) => config),
  LONG_WRITE_TIMEOUT_MS: 300_000,
}));

const { queryKeys } = await import("../../api/keys");
const { aiCredentials, aiCredentialSaveKeys } =
  await import("../../api/ai-credentials.api");

const URL = "/api/organization/ai-credentials";

describe("sdk.aiCredentials (#1181)", () => {
  it("lists the provider accounts under their own key", () => {
    aiCredentials.list();
    expect(useAuthQuery).toHaveBeenCalledWith(
      queryKeys.aiCredentials.list(),
      URL,
      undefined,
      undefined
    );
    const root = queryKeys.aiCredentials.root;
    expect(queryKeys.aiCredentials.list().slice(0, root.length)).toEqual(root);
  });

  it("a write refreshes the credentials, the AI model settings and the activity log", () => {
    expect(aiCredentialSaveKeys()).toEqual([
      queryKeys.aiCredentials.root,
      queryKeys.aiModels.root,
      queryKeys.auditLog.root,
    ]);
  });

  it("POSTs, PUTs and DELETEs by id, with the slow key test allowed for on writes", () => {
    const create = aiCredentials.create() as unknown as MutationConfig;
    expect(create.url).toBe(URL);
    expect(create.method).toBeUndefined();
    expect(create.timeoutMs).toBe(300_000);

    const replace = aiCredentials.replace() as unknown as MutationConfig;
    const vars = {
      id: "cred/1",
      body: { provider: "anthropic", apiKey: "sk" },
    };
    expect(replace.method).toBe("PUT");
    expect((replace.url as (v: unknown) => string)(vars)).toBe(
      `${URL}/cred%2F1`
    );
    expect(replace.body!(vars)).toEqual(vars.body);
    expect(replace.timeoutMs).toBe(300_000);

    const remove = aiCredentials.remove() as unknown as MutationConfig;
    expect(remove.method).toBe("DELETE");
    expect((remove.url as (v: unknown) => string)({ id: "c2" })).toBe(
      `${URL}/c2`
    );
    for (const config of [replace, remove]) {
      expect(config.onPermissionDenied!.invalidate({})).toEqual([
        queryKeys.aiCredentials.root,
        queryKeys.aiModels.root,
        queryKeys.organizations.current(),
      ]);
    }
  });
});
