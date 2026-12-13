import { describe, it, expect } from "@jest/globals";

import {
  AiCredentialFieldsError,
  credentialFieldsFromBody,
} from "../../utils/ai-credential-fields.util.js";

const SERVICE_ACCOUNT = JSON.stringify({
  type: "service_account",
  project_id: "acme-ai",
  client_email: "portals@acme-ai.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
});

describe("credentialFieldsFromBody (#1181)", () => {
  it("splits an API-key provider into the secret and a last-4 hint", () => {
    expect(
      credentialFieldsFromBody({
        provider: "openai",
        apiKey: "sk-proj-abcdef9876",
      })
    ).toEqual({
      secrets: { apiKey: "sk-proj-abcdef9876" },
      keyHint: "…9876",
      settings: {
        region: null,
        resourceName: null,
        location: null,
        project: null,
      },
    });
  });

  it("keeps Azure's resource name as a setting", () => {
    const fields = credentialFieldsFromBody({
      provider: "azure",
      apiKey: "az-key-0001",
      resourceName: "acme-openai",
    });
    expect(fields.secrets).toEqual({ apiKey: "az-key-0001" });
    expect(fields.settings.resourceName).toBe("acme-openai");
  });

  it("hints Bedrock by the access key id and keeps the region", () => {
    const fields = credentialFieldsFromBody({
      provider: "bedrock",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG",
      region: "eu-west-1",
    });
    expect(fields).toMatchObject({
      secrets: {
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG",
      },
      keyHint: "…MPLE",
      settings: { region: "eu-west-1" },
    });
  });

  it("reads Vertex's project and hint from the service account file", () => {
    const fields = credentialFieldsFromBody({
      provider: "vertex",
      serviceAccountJson: SERVICE_ACCOUNT,
      location: "us-central1",
    });
    expect(fields).toMatchObject({
      secrets: { serviceAccountJson: SERVICE_ACCOUNT },
      keyHint: "portals@acme-ai.iam.gserviceaccount.com",
      settings: { project: "acme-ai", location: "us-central1" },
    });
  });

  it("refuses a Vertex file that isn't a service account key, without echoing it", () => {
    for (const serviceAccountJson of [
      "not json",
      "[]",
      JSON.stringify({ project_id: "p", client_email: "e@x" }),
      JSON.stringify({
        type: "authorized_user",
        project_id: "p",
        client_email: "e@x",
        private_key: "k",
      }),
    ]) {
      let error: unknown;
      try {
        credentialFieldsFromBody({
          provider: "vertex",
          serviceAccountJson,
          location: "us-central1",
        });
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(AiCredentialFieldsError);
      expect((error as Error).message).not.toContain(serviceAccountJson);
    }
  });

  it("shows no tail of a key shorter than 16 characters (code review #7)", () => {
    for (const apiKey of ["abcd", "abcdefgh", "abcdefghijklmno"]) {
      expect(
        credentialFieldsFromBody({ provider: "anthropic", apiKey }).keyHint
      ).toBe("…");
    }
    expect(
      credentialFieldsFromBody({
        provider: "anthropic",
        apiKey: "abcdefghijklmnop",
      }).keyHint
    ).toBe("…mnop");
  });
});
