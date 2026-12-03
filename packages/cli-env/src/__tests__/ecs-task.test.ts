/**
 * `runApiTask` (#192, #581, #852; moved here from devops-cli in #1088): the
 * ECS one-off against an env's API service.
 */

import { jest } from "@jest/globals";

const ecsSend =
  jest.fn<
    (cmd: { constructor: { name: string }; input: unknown }) => Promise<unknown>
  >();
const waitMock = jest
  .fn<() => Promise<unknown>>()
  .mockResolvedValue({ state: "SUCCESS" });
jest.unstable_mockModule("@aws-sdk/client-ecs", () => ({
  ECSClient: class {
    send = ecsSend;
  },
  DescribeServicesCommand: class {
    constructor(public readonly input: unknown) {}
  },
  DescribeTaskDefinitionCommand: class {
    constructor(public readonly input: unknown) {}
  },
  RunTaskCommand: class {
    constructor(public readonly input: unknown) {}
  },
  DescribeTasksCommand: class {
    constructor(public readonly input: unknown) {}
  },
  waitUntilTasksStopped: waitMock,
}));

const { runApiTask, apiServiceName, scriptErrorLines } =
  await import("../ecs-task.js");
const { EnvInfraError, EnvNotAuthorizedError, EnvNotConfiguredError } =
  await import("../errors.js");
const { BUILTIN_ENVIRONMENTS } = await import("../registry.js");

const appDev = BUILTIN_ENVIRONMENTS["app-dev"]!;
const local = BUILTIN_ENVIRONMENTS["local"]!;

const NETWORK = { awsvpcConfiguration: { subnets: ["s-1"] } };
const SPEC = {
  command: ["node", "dist/db/org-delete.js", "--org", "o-1"],
  label: "Org delete",
  localHint: "run it locally",
};
const AWSLOGS = {
  logDriver: "awslogs",
  options: {
    "awslogs-group": "/ecs/portalai-api-dev",
    "awslogs-region": "us-east-1",
    "awslogs-stream-prefix": "api",
  },
};
const LOG = {
  region: "us-east-1",
  group: "/ecs/portalai-api-dev",
  stream: "api/api/abc",
};

const ecsReturns = (exitCode: number, logConfiguration?: unknown) => {
  ecsSend.mockImplementation(async (cmd) => {
    switch (cmd.constructor.name) {
      case "DescribeServicesCommand":
        return {
          services: [
            {
              networkConfiguration: NETWORK,
              taskDefinition: "portalai-api:42",
            },
          ],
        };
      case "DescribeTaskDefinitionCommand":
        return {
          taskDefinition: {
            containerDefinitions: [{ name: "api", logConfiguration }],
          },
        };
      case "RunTaskCommand":
        return { tasks: [{ taskArn: "arn:aws:ecs:task/abc" }] };
      case "DescribeTasksCommand":
        return { tasks: [{ containers: [{ exitCode }] }] };
      default:
        throw new Error(`unexpected ${cmd.constructor.name}`);
    }
  });
};

const noLog = jest.fn(async () => "");

/** ecsReturns(0), but RunTask answers with `onRun` (call index from 0). */
const runTaskAnswers = (onRun: (call: number, input: unknown) => unknown) => {
  ecsReturns(0);
  const base = ecsSend.getMockImplementation()!;
  let call = 0;
  ecsSend.mockImplementation(async (cmd) =>
    cmd.constructor.name === "RunTaskCommand"
      ? onRun(call++, cmd.input)
      : base(cmd)
  );
};
const awsError = (name: string, message: string) =>
  Object.assign(new Error(message), { name });
const runTaskInputs = () =>
  ecsSend.mock.calls
    .map((c) => c[0])
    .filter((c) => c.constructor.name === "RunTaskCommand")
    .map((c) => c.input as { tags?: unknown });

beforeEach(() => {
  ecsSend.mockReset();
  waitMock.mockClear();
  noLog.mockClear();
});

describe("runApiTask", () => {
  it("service config → task def → run-task override → wait → exit code", async () => {
    ecsReturns(0);
    const out = await runApiTask(appDev, SPEC, noLog);
    expect(out).toEqual({ taskArn: "arn:aws:ecs:task/abc", exitCode: 0 });

    const calls = ecsSend.mock.calls.map((c) => c[0]);
    expect(calls[0]!.constructor.name).toBe("DescribeServicesCommand");
    expect(calls[0]!.input).toMatchObject({
      cluster: "portalai-dev",
      services: ["portalai-api-dev"],
    });
    const runTask = calls.find((c) => c.constructor.name === "RunTaskCommand")!;
    expect(runTask.input).toMatchObject({
      cluster: "portalai-dev",
      taskDefinition: "portalai-api:42",
      launchType: "FARGATE",
      networkConfiguration: NETWORK,
      overrides: {
        containerOverrides: [{ name: "api", command: SPEC.command }],
      },
    });
    expect(waitMock).toHaveBeenCalled();
    expect(noLog).not.toHaveBeenCalled();
  });

  // #1167: one-offs carry the cost-allocation tags #1160 put on everything
  // else, so their Fargate time isn't in Cost Explorer's untagged bucket.
  it.each([
    ["app-dev", "dev"],
    ["prod", "prod"],
  ])("tags a %s one-off Project=portalai, Env=%s", async (name, env) => {
    ecsReturns(0);
    await runApiTask(BUILTIN_ENVIRONMENTS[name]!, SPEC, noLog);
    const runTask = ecsSend.mock.calls
      .map((c) => c[0])
      .find((c) => c.constructor.name === "RunTaskCommand")!;
    expect(runTask.input).toMatchObject({
      tags: [
        { key: "Project", value: "portalai" },
        { key: "Env", value: env },
      ],
    });
    expect((runTask.input as { tags: unknown[] }).tags).toHaveLength(2);
  });

  // #1167 code review: until both IAM stacks are applied, the operator role
  // can't tag; the one-off still has to run, and say why it isn't tagged.
  it("starts the task untagged, with a warning, when only the tagging is refused", async () => {
    runTaskAnswers((call) => {
      if (call === 0)
        throw awsError(
          "AccessDeniedException",
          "User: arn:aws:sts::1:assumed-role/portalai-dev-operator-write/x is not authorized to perform: ecs:TagResource on resource: arn:aws:ecs:us-east-1:1:task/portalai-dev/*"
        );
      return { tasks: [{ taskArn: "arn:aws:ecs:task/abc" }] };
    });
    const stderr = jest
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    let warned = "";
    try {
      const out = await runApiTask(appDev, SPEC, noLog);
      expect(out.exitCode).toBe(0);
      warned = stderr.mock.calls.map((c) => String(c[0])).join("");
    } finally {
      stderr.mockRestore();
    }
    const inputs = runTaskInputs();
    expect(inputs).toHaveLength(2);
    expect(inputs[0]!.tags).toBeDefined();
    expect(inputs[1]!.tags).toBeUndefined();
    expect(warned).toContain("untagged");
    expect(warned).toContain("portalai-dev-operator-tagging");
  });

  it("any other refusal is not-authorized, naming the task, with no retry", async () => {
    runTaskAnswers(() => {
      throw awsError(
        "AccessDeniedException",
        "User: x is not authorized to perform: ecs:RunTask"
      );
    });
    const err = await runApiTask(appDev, SPEC, noLog).catch((e) => e);
    expect(err).toBeInstanceOf(EnvNotAuthorizedError);
    expect(err.message).toContain("ecs:RunTask");
    expect(err.message).toContain("portalai-dev");
    expect(runTaskInputs()).toHaveLength(1);
  });

  it("any other RunTask failure is an infra error carrying AWS's message", async () => {
    runTaskAnswers(() => {
      throw awsError("ClusterNotFoundException", "Cluster not found.");
    });
    const err = await runApiTask(appDev, SPEC, noLog).catch((e) => e);
    expect(err).toBeInstanceOf(EnvInfraError);
    expect(err.message).toContain("Cluster not found.");
  });

  it("a launch ECS reports as failed carries ECS's reason", async () => {
    runTaskAnswers(() => ({
      tasks: [],
      failures: [{ arn: "arn:aws:ecs:x", reason: "RESOURCE:MEMORY" }],
    }));
    const err = await runApiTask(appDev, SPEC, noLog).catch((e) => e);
    expect(err).toBeInstanceOf(EnvInfraError);
    expect(err.message).toContain("RESOURCE:MEMORY");
  });

  it("returns the task's awslogs stream so its output can be read back", async () => {
    ecsReturns(0, AWSLOGS);
    const out = await runApiTask(appDev, SPEC, noLog);
    expect(out.log).toEqual(LOG);
  });

  it("a non-zero exit carries the script's own error lines from the log", async () => {
    ecsReturns(1, AWSLOGS);
    const readLog = jest.fn(async () =>
      [
        '{"level":30,"msg":"Deleting organization"}',
        "Organization is locked by an in-flight job:",
        "  sync j-1 (active)",
        '{"level":30,"msg":"pool closed"}',
      ].join("\n")
    );
    const p = runApiTask(appDev, SPEC, readLog);
    await expect(p).rejects.toBeInstanceOf(EnvInfraError);
    await expect(p).rejects.toThrow(
      "Org delete task exited with code 1: Organization is locked by an in-flight job:\nsync j-1 (active) (CloudWatch /ecs/portalai-api-dev/api/api/abc)"
    );
    expect(readLog).toHaveBeenCalledWith(LOG);
  });

  it("a non-zero exit whose log can't be read still points at CloudWatch", async () => {
    ecsReturns(1, AWSLOGS);
    const readLog = jest.fn(async () => {
      throw new Error("AccessDenied");
    });
    const p = runApiTask(appDev, SPEC, readLog);
    await expect(p).rejects.toBeInstanceOf(EnvInfraError);
    await expect(p).rejects.toThrow(
      /exited with code 1\. Check CloudWatch \/ecs\/portalai-api-dev/
    );
  });

  it("a non-zero exit with no awslogs names the task", async () => {
    ecsReturns(1);
    const p = runApiTask(appDev, SPEC, noLog);
    await expect(p).rejects.toThrow(
      /Check CloudWatch logs for task arn:aws:ecs:task\/abc/
    );
    expect(noLog).not.toHaveBeenCalled();
  });

  it("an env with no AWS is not configured, with the local hint", async () => {
    const p = runApiTask(local, SPEC, noLog);
    await expect(p).rejects.toBeInstanceOf(EnvNotConfiguredError);
    await expect(p).rejects.toThrow(/run it locally/);
    expect(ecsSend).not.toHaveBeenCalled();
  });

  it("an undeployed service is an infra error", async () => {
    ecsSend.mockResolvedValue({ services: [] });
    await expect(runApiTask(appDev, SPEC, noLog)).rejects.toThrow(
      /is the service deployed/
    );
  });
});

describe("apiServiceName", () => {
  it("names the env's API service; local has none", () => {
    expect(apiServiceName(appDev)).toBe("portalai-api-dev");
    expect(() => apiServiceName(local)).toThrow(EnvNotConfiguredError);
  });
});

describe("scriptErrorLines", () => {
  it("drops pino JSON and blank lines, keeping the last five", () => {
    const text = ["{}", "a", "", "b", "c", "d", "e", "f", '{"x":1}'].join("\n");
    expect(scriptErrorLines(text)).toEqual(["b", "c", "d", "e", "f"]);
  });

  // The CloudWatch output of a task whose script was missing from the image
  // (#1088 adversarial review): the last five lines were only the stack's tail.
  it("starts a crash's reason at its Error line, not the stack's tail", () => {
    const text = [
      "node:internal/modules/cjs/loader:1433",
      "  throw err;",
      "  ^",
      "Error: Cannot find module '/app/dist/db/org-delete.js'",
      "    at Function._resolveFilename (node:internal/modules/cjs/loader:1430:15)",
      "    at defaultResolveImpl (node:internal/modules/cjs/loader:1040:19)",
      "    at resolveForCJSWithHooks (node:internal/modules/cjs/loader:1045:22)",
      "    at Function._load (node:internal/modules/cjs/loader:1211:37)",
      "    at node:internal/main/run_main_module:36:49 {",
      "  code: 'MODULE_NOT_FOUND',",
      "  requireStack: []",
      "}",
      "Node.js v22.23.5",
    ].join("\n");
    expect(scriptErrorLines(text)).toEqual([
      "Error: Cannot find module '/app/dist/db/org-delete.js'",
      "at Function._resolveFilename (node:internal/modules/cjs/loader:1430:15)",
      "at defaultResolveImpl (node:internal/modules/cjs/loader:1040:19)",
      "at resolveForCJSWithHooks (node:internal/modules/cjs/loader:1045:22)",
      "at Function._load (node:internal/modules/cjs/loader:1211:37)",
    ]);
  });

  it("picks a named error type too (TypeError: …)", () => {
    const text = ["noise", "TypeError: x is not a function", "    at y"].join(
      "\n"
    );
    expect(scriptErrorLines(text)).toEqual([
      "TypeError: x is not a function",
      "at y",
    ]);
  });

  it("a script's own refusal (no Error line) keeps its last lines", () => {
    const text = [
      "Organization is locked by an in-flight job:",
      "  connector_sync j-1 (active)",
    ].join("\n");
    expect(scriptErrorLines(text)).toEqual([
      "Organization is locked by an in-flight job:",
      "connector_sync j-1 (active)",
    ]);
  });
});
