/**
 * `.env.test` (#1237): how a worktree's suite gets its own database and Redis,
 * so two worktrees can run it at once. CI and the main checkout have no file.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

import { loadTestEnv } from "./setup.js";

const KEYS = ["WT_TEST_DATABASE_URL", "WT_TEST_REDIS_URL"] as const;

describe("loadTestEnv (#1237)", () => {
  let dir: string;
  let file: string;

  const clear = () => {
    for (const key of KEYS) delete process.env[key];
  };

  beforeEach(() => {
    clear();
    dir = mkdtempSync(path.join(tmpdir(), "test-env-"));
    file = path.join(dir, ".env.test");
  });

  afterEach(() => {
    clear();
    rmSync(dir, { recursive: true, force: true });
  });

  it("does nothing when the file is missing", () => {
    expect(() => loadTestEnv(file)).not.toThrow();
    expect(process.env.WT_TEST_DATABASE_URL).toBeUndefined();
  });

  it("sets what the file names, and leaves a variable already set", () => {
    writeFileSync(
      file,
      "WT_TEST_DATABASE_URL=from-file\nWT_TEST_REDIS_URL=from-file\n"
    );
    process.env.WT_TEST_REDIS_URL = "from-shell";

    loadTestEnv(file);

    expect(process.env.WT_TEST_DATABASE_URL).toBe("from-file");
    expect(process.env.WT_TEST_REDIS_URL).toBe("from-shell");
  });
});
