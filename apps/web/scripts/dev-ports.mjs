/**
 * Where the dev server listens and where it proxies `/api` (#1237), from
 * `apps/web/.env`. A worktree's file names its own ports, so several checkouts
 * can run at once.
 */
function portFrom(env, key, fallback) {
  const raw = env[key];
  if (!raw) return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${key} must be a port number (got "${raw}")`);
  }
  return port;
}

export function devPorts(env) {
  return {
    webPort: portFrom(env, "WEB_PORT", 3000),
    apiTarget: `http://localhost:${portFrom(env, "API_PORT", 3001)}`,
  };
}
