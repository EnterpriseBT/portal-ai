import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

import { readCheckout } from "../../utils/checkout.util.js";

const ON = { DEV_CHECKOUT: "1" };

describe("readCheckout (#1237)", () => {
  let dir: string;
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: dir, stdio: "ignore" }
    );

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "checkout-")));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports nothing unless DEV_CHECKOUT is 1", async () => {
    git("init", "-b", "feat/1-x");
    expect(await readCheckout({}, dir)).toBeUndefined();
    expect(
      await readCheckout({ NODE_ENV: "development" }, dir)
    ).toBeUndefined();
  });

  it("names the checkout's root and its current branch", async () => {
    git("init", "-b", "feat/1-x");
    git("commit", "--allow-empty", "-m", "one");
    expect(await readCheckout(ON, dir)).toEqual({
      path: dir,
      branch: "feat/1-x",
    });
    git("checkout", "-b", "fix/2-y");
    expect((await readCheckout(ON, dir))?.branch).toBe("fix/2-y");
  });

  it("has a null branch on a detached HEAD", async () => {
    git("init", "-b", "main");
    git("commit", "--allow-empty", "-m", "one");
    git("checkout", "--detach");
    expect(await readCheckout(ON, dir)).toEqual({ path: dir, branch: null });
  });

  it("reports nothing when git fails", async () => {
    expect(await readCheckout(ON, dir)).toBeUndefined();
  });
});
