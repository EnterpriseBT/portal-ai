import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The git checkout this dev server runs from (#1237), so a browser walk can
 * tell one worktree's stack from another's. Undefined unless `DEV_CHECKOUT` is
 * `1`, which only `nodemon.json` sets: a deployed response must never carry a
 * path. Asked per call, so switching branches shows without a restart.
 */
export async function readCheckout(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd()
): Promise<{ path: string; branch: string | null } | undefined> {
  if (env.DEV_CHECKOUT !== "1") return undefined;
  const git = async (...args: string[]) =>
    (await run("git", args, { cwd })).stdout.trim();
  try {
    return {
      path: await git("rev-parse", "--show-toplevel"),
      // Fails on a detached HEAD.
      branch: await git("symbolic-ref", "--short", "-q", "HEAD").catch(
        () => null
      ),
    };
  } catch {
    return undefined;
  }
}
