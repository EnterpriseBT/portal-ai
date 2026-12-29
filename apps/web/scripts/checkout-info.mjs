import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * `GET /__checkout` on the Vite dev server (#1237): the git checkout it serves,
 * so a browser walk can tell one worktree's stack from another's. Dev server
 * only; no build has it.
 */
export function checkoutInfo(root) {
  const git = async (...args) => (await run("git", args, { cwd: root })).stdout.trim();

  return {
    name: "checkout-info",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__checkout", async (_req, res, next) => {
        try {
          const body = {
            path: await git("rev-parse", "--show-toplevel"),
            // Fails on a detached HEAD.
            branch: await git("symbolic-ref", "--short", "-q", "HEAD").catch(() => null),
          };
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-store");
          res.end(JSON.stringify(body));
        } catch (error) {
          next(error);
        }
      });
    },
  };
}
