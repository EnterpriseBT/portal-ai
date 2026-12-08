import { jest } from "@jest/globals";

// ── Mock the AWS SDK clients (no live AWS in unit tests) ─────────────

const secretsSend = jest.fn<(cmd: unknown) => Promise<unknown>>();
const ssmSend = jest.fn<(cmd: unknown) => Promise<unknown>>();
// #1238: the SDK default chain, as an SSM client resolves it.
const ssmCredentials = jest.fn<() => Promise<unknown>>();
const clientConfigs: unknown[] = [];

jest.unstable_mockModule("@aws-sdk/client-secrets-manager", () => ({
  SecretsManagerClient: class {
    constructor(cfg: unknown) {
      clientConfigs.push(cfg);
    }
    send = secretsSend;
  },
  GetSecretValueCommand: class {
    constructor(public readonly input: unknown) {}
  },
  PutSecretValueCommand: class {
    constructor(public readonly input: unknown) {}
  },
  CreateSecretCommand: class {
    constructor(public readonly input: unknown) {}
  },
}));

jest.unstable_mockModule("@aws-sdk/client-ssm", () => ({
  SSMClient: class {
    constructor(cfg: unknown) {
      clientConfigs.push(cfg);
    }
    send = ssmSend;
    config = { credentials: ssmCredentials };
  },
  GetParameterCommand: class {
    constructor(public readonly input: unknown) {}
  },
  PutParameterCommand: class {
    constructor(public readonly input: unknown) {}
  },
}));

const {
  getSecret,
  getSecretByArn,
  getParam,
  putSecret,
  putParam,
  isAwsNotFound,
  costEnvTag,
  operatorAwsEnv,
} = await import("../aws.js");
const { BUILTIN_ENVIRONMENTS } = await import("../registry.js");
const { EnvNotAuthorizedError, EnvInfraError, EnvNotConfiguredError } =
  await import("../errors.js");

const appDev = BUILTIN_ENVIRONMENTS["app-dev"];
const local = BUILTIN_ENVIRONMENTS["local"];
const prod = BUILTIN_ENVIRONMENTS["prod"];

beforeEach(() => {
  secretsSend.mockReset();
  ssmSend.mockReset();
  ssmCredentials.mockReset();
  clientConfigs.length = 0;
});

describe("getSecret", () => {
  it("reads exactly portalai/dev/<name> for app-dev, in the env's region", async () => {
    secretsSend.mockResolvedValue({ SecretString: "postgres://real" });
    await expect(getSecret(appDev, "database-url")).resolves.toBe(
      "postgres://real"
    );
    const cmd = secretsSend.mock.calls[0][0] as { input: { SecretId: string } };
    expect(cmd.input.SecretId).toBe("portalai/dev/database-url");
    expect(clientConfigs[0]).toMatchObject({ region: "us-east-1" });
  });

  it("maps a credential-shaped failure to ENV_NOT_AUTHORIZED", async () => {
    const err = new Error(
      "The security token included in the request is expired"
    );
    err.name = "ExpiredTokenException";
    secretsSend.mockRejectedValue(err);
    await expect(getSecret(appDev, "database-url")).rejects.toBeInstanceOf(
      EnvNotAuthorizedError
    );
  });

  it("maps a transport failure to ENV_INFRA_ERROR (cause preserved)", async () => {
    secretsSend.mockRejectedValue(new Error("socket hang up"));
    const p = getSecret(appDev, "database-url");
    await expect(p).rejects.toBeInstanceOf(EnvInfraError);
    await expect(p).rejects.toMatchObject({ code: "ENV_INFRA_ERROR" });
  });

  it("throws ENV_NOT_CONFIGURED for an env without AWS config", async () => {
    await expect(getSecret(local, "database-url")).rejects.toBeInstanceOf(
      EnvNotConfiguredError
    );
    expect(secretsSend).not.toHaveBeenCalled();
  });
});

// #384: secrets OUTSIDE our naming convention — specifically the RDS-managed
// `rds!db-…` master credential, whose name AWS chooses. `db url` composes the
// database connection string from it.
describe("getSecretByArn", () => {
  const RDS_ARN =
    "arn:aws:secretsmanager:us-east-1:028987315524:secret:rds!db-d9ee21aa-y2Ev1F";

  it("passes the ARN through verbatim — no prefix composition", async () => {
    secretsSend.mockResolvedValue({
      SecretString: '{"username":"portalai","password":"p"}',
    });
    await expect(getSecretByArn(appDev, RDS_ARN)).resolves.toBe(
      '{"username":"portalai","password":"p"}'
    );
    const cmd = secretsSend.mock.calls[0][0] as { input: { SecretId: string } };
    // The bug this pins: composing `portalai/dev/<arn>` would 404 confusingly.
    expect(cmd.input.SecretId).toBe(RDS_ARN);
  });

  it("classifies failures exactly as getSecret does", async () => {
    secretsSend.mockRejectedValue(new Error("socket hang up"));
    await expect(getSecretByArn(appDev, RDS_ARN)).rejects.toBeInstanceOf(
      EnvInfraError
    );
  });

  it("throws ENV_NOT_CONFIGURED for an env without AWS config", async () => {
    await expect(getSecretByArn(local, RDS_ARN)).rejects.toBeInstanceOf(
      EnvNotConfiguredError
    );
  });
});

describe("getParam", () => {
  it("reads exactly /portalai/dev/<name> for app-dev, WITH decryption (parity with the bash)", async () => {
    ssmSend.mockResolvedValue({
      Parameter: { Value: "dev-tenant.us.auth0.com" },
    });
    await expect(getParam(appDev, "auth0-domain")).resolves.toBe(
      "dev-tenant.us.auth0.com"
    );
    const cmd = ssmSend.mock.calls[0][0] as {
      input: { Name: string; WithDecryption?: boolean };
    };
    expect(cmd.input.Name).toBe("/portalai/dev/auth0-domain");
    expect(cmd.input.WithDecryption).toBe(true);
  });
});

describe("isAwsNotFound (#1035)", () => {
  const named = (name: string) =>
    Object.assign(new Error(name), { name }) as Error;

  it.each(["ParameterNotFound", "ResourceNotFoundException"])(
    "is true for a %s error, directly and as an EnvInfraError's cause",
    (name) => {
      expect(isAwsNotFound(named(name))).toBe(true);
      expect(
        isAwsNotFound(
          new EnvInfraError("Failed to read", { cause: named(name) })
        )
      ).toBe(true);
    }
  );

  it("is false for any other failure or a non-error", () => {
    expect(isAwsNotFound(named("AccessDeniedException"))).toBe(false);
    expect(
      isAwsNotFound(
        new EnvInfraError("x", { cause: named("ThrottlingException") })
      )
    ).toBe(false);
    expect(isAwsNotFound(undefined)).toBe(false);
    expect(isAwsNotFound("ParameterNotFound")).toBe(false);
  });

  it("recognizes what getParam throws for a missing parameter", async () => {
    ssmSend.mockRejectedValue(named("ParameterNotFound"));
    const err = await getParam(appDev, "demo-toolpack-url").catch((e) => e);
    expect(err).toBeInstanceOf(EnvInfraError);
    expect(isAwsNotFound(err)).toBe(true);
  });
});

describe("putSecret (#192)", () => {
  it("updates an existing secret via PutSecretValue → { created: false }", async () => {
    secretsSend.mockResolvedValue({});
    await expect(
      putSecret(appDev, "tavily-api-key", "tvly-new")
    ).resolves.toEqual({ created: false });
    const cmd = secretsSend.mock.calls[0][0] as {
      constructor: { name: string };
      input: { SecretId: string; SecretString: string };
    };
    expect(cmd.constructor.name).toBe("PutSecretValueCommand");
    expect(cmd.input.SecretId).toBe("portalai/dev/tavily-api-key");
    expect(cmd.input.SecretString).toBe("tvly-new");
  });

  it("creates on ResourceNotFound → { created: true } (caller warns re: deploy ARNs)", async () => {
    const notFound = new Error(
      "Secrets Manager can't find the specified secret."
    );
    notFound.name = "ResourceNotFoundException";
    secretsSend.mockRejectedValueOnce(notFound).mockResolvedValueOnce({});
    await expect(putSecret(appDev, "brand-new-key", "v")).resolves.toEqual({
      created: true,
    });
    const create = secretsSend.mock.calls[1][0] as {
      constructor: { name: string };
      input: { Name: string; SecretString: string };
    };
    expect(create.constructor.name).toBe("CreateSecretCommand");
    expect(create.input.Name).toBe("portalai/dev/brand-new-key");
  });

  // #1160: Cost Explorer splits spend by these tags, and secrets aren't
  // stack resources, so stack tags never reach them.
  it.each([
    ["app-dev", "dev", appDev],
    ["prod", "prod", prod],
  ] as const)(
    "tags a secret it creates in %s with Project and Env=%s (#1160)",
    async (_name, env, def) => {
      const notFound = new Error("not found");
      notFound.name = "ResourceNotFoundException";
      secretsSend.mockRejectedValueOnce(notFound).mockResolvedValueOnce({});
      await putSecret(def, "brand-new-key", "v");
      const create = secretsSend.mock.calls[1][0] as {
        input: { Tags?: Array<{ Key: string; Value: string }> };
      };
      expect(create.input.Tags).toEqual([
        { Key: "Project", Value: "portalai" },
        { Key: "Env", Value: env },
      ]);
    }
  );

  it("sends no tags when it updates an existing secret (#1160)", async () => {
    secretsSend.mockResolvedValue({});
    await putSecret(appDev, "tavily-api-key", "v");
    expect(secretsSend).toHaveBeenCalledTimes(1);
    const cmd = secretsSend.mock.calls[0][0] as { input: object };
    expect(cmd.input).not.toHaveProperty("Tags");
  });

  it("maps write credential failures to ENV_NOT_AUTHORIZED", async () => {
    const err = new Error("denied");
    err.name = "AccessDeniedException";
    secretsSend.mockRejectedValue(err);
    await expect(
      putSecret(appDev, "tavily-api-key", "v")
    ).rejects.toBeInstanceOf(EnvNotAuthorizedError);
  });
});

describe("putParam (#192)", () => {
  it("upserts with Overwrite + Type at the exact SSM path", async () => {
    ssmSend.mockResolvedValue({});
    await putParam(appDev, "auth0-cli-client-id", "abc123", "String");
    const cmd = ssmSend.mock.calls[0][0] as {
      constructor: { name: string };
      input: { Name: string; Value: string; Type: string; Overwrite: boolean };
    };
    expect(cmd.constructor.name).toBe("PutParameterCommand");
    expect(cmd.input).toMatchObject({
      Name: "/portalai/dev/auth0-cli-client-id",
      Value: "abc123",
      Type: "String",
      Overwrite: true,
    });
  });

  it("defaults the type to String", async () => {
    ssmSend.mockResolvedValue({});
    await putParam(appDev, "namespace", "portal");
    const cmd = ssmSend.mock.calls[0][0] as { input: { Type: string } };
    expect(cmd.input.Type).toBe("String");
  });
});

describe("costEnvTag (#1160)", () => {
  it("is prod for the production env and dev otherwise", () => {
    expect(costEnvTag(prod)).toBe("prod");
    expect(costEnvTag(appDev)).toBe("dev");
  });

  it("follows the env's AWS name, not its kind (#1167 code review)", () => {
    // An override env always has kind "development", whatever it targets;
    // its envName is what picks the cluster, so it picks the tag too.
    const override = {
      ...appDev,
      kind: "development" as const,
      aws: { region: "us-east-1", envName: "prod" },
    };
    expect(costEnvTag(override)).toBe("prod");
  });
});

describe("operatorAwsEnv (#1238)", () => {
  it("hands over the operator's resolved credentials and the env's region", async () => {
    ssmCredentials.mockResolvedValue({
      accessKeyId: "AKIA-op",
      secretAccessKey: "secret-op",
      sessionToken: "session-op",
    });
    await expect(operatorAwsEnv(appDev)).resolves.toEqual({
      AWS_ACCESS_KEY_ID: "AKIA-op",
      AWS_SECRET_ACCESS_KEY: "secret-op",
      AWS_SESSION_TOKEN: "session-op",
      AWS_REGION: "us-east-1",
    });
    expect(clientConfigs[0]).toMatchObject({ region: "us-east-1" });
  });

  it("blanks the session token for long-lived keys, so a stale one can't pair with them", async () => {
    ssmCredentials.mockResolvedValue({
      accessKeyId: "AKIA-op",
      secretAccessKey: "secret-op",
    });
    const env = await operatorAwsEnv(appDev);
    // Present and empty: it overrides a token in the shell, dotenv won't
    // fill it from .env, and the SDK reads an empty token as none.
    expect(env.AWS_SESSION_TOKEN).toBe("");
    expect(env.AWS_ACCESS_KEY_ID).toBe("AKIA-op");
  });

  it("refuses as not authorized when no credentials resolve", async () => {
    const err = new Error("Could not load credentials from any providers");
    err.name = "CredentialsProviderError";
    ssmCredentials.mockRejectedValue(err);
    await expect(operatorAwsEnv(appDev)).rejects.toBeInstanceOf(
      EnvNotAuthorizedError
    );
  });

  it("reports any other failure as infrastructure, not credentials", async () => {
    const err = new Error("connect ETIMEDOUT");
    err.name = "TimeoutError";
    ssmCredentials.mockRejectedValue(err);
    await expect(operatorAwsEnv(appDev)).rejects.toBeInstanceOf(EnvInfraError);
  });

  it("throws ENV_NOT_CONFIGURED for an env without AWS config", async () => {
    await expect(operatorAwsEnv(local)).rejects.toBeInstanceOf(
      EnvNotConfiguredError
    );
    expect(ssmCredentials).not.toHaveBeenCalled();
  });
});
