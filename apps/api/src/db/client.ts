import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { environment } from "../environment.js";
import { createLogger } from "../utils/logger.util.js";
import { instrumentSqlForRequests } from "./request-cancellation.util.js";
import {
  createDbPasswordResolver,
  fallbackPasswordFromUrl,
} from "./credentials.util.js";
import * as schema from "./schema/index.js";

const logger = createLogger({ module: "database" });

/** #500: password resolved per NEW connection from the RDS-managed master
 *  secret (TTL-cached, fail-open), so the weekly managed rotation is
 *  absorbed by running tasks instead of breaking every fresh connection.
 *  Without DB_MASTER_SECRET_ARN (local/dev/test) this is a constant equal
 *  to the URL's own password — behavior identical to a plain URL pool. */
const passwordResolver = createDbPasswordResolver({
  masterSecretArn: environment.DB_MASTER_SECRET_ARN,
  fallbackPassword: fallbackPasswordFromUrl(environment.DATABASE_URL),
  ttlMs: environment.DB_PASSWORD_CACHE_TTL_MS,
});

/**
 * Postgres.js connection instance.
 *
 * Uses the DATABASE_URL from environment. The connection is lazy —
 * no actual TCP connection is made until the first query. The `password`
 * option overrides the URL's embedded password per new connection (#500).
 */
const connection = postgres(environment.DATABASE_URL, {
  max: 10,
  idle_timeout: 20,
  connect_timeout: 10,
  password: () => passwordResolver.resolve(),
});

/**
 * Drizzle ORM instance with full schema for relational queries.
 *
 * #698: request-scoped cancellation is enabled on the pool, so a request whose
 * client disconnected — or whose first query can't get a connection within
 * `DB_ADMISSION_MAX_WAIT_MS` — never starts its DB work late. Outside a request
 * (workers, scripts) queries are untouched. See `request-cancellation.util.ts`.
 */
export const db = drizzle(instrumentSqlForRequests(connection), { schema });

/**
 * Reserve a dedicated connection from the pool. **The caller must release
 * it** — a reserved connection that is never released is permanently gone.
 *
 * Only for brief work: a reserved connection whose backend is terminated
 * can't be discarded, and released, it carries the killed session's error into
 * the pool (#1429). Hold a session advisory lock on
 * {@link openLockConnection}, and a long statement on
 * {@link openDedicatedConnection}.
 */
export const reserveConnection = () => connection.reserve();

/**
 * #1417: a one-connection client of its own, outside the pool, for a long
 * statement or session an operator, a failover or an idle timeout may
 * terminate: a whole-source transform's compute. A session advisory lock
 * uses {@link openLockConnection}. postgres.js keeps a terminated session's
 * error on the connection object and hands it to the next query that
 * reconnects it, so a pooled connection would fail an unrelated request
 * later. Ending this client discards the connection however it ended. It
 * also keeps the statement from holding one of the pool's connections for
 * up to its time limit. The caller must `end()` it.
 */
export const openDedicatedConnection = () =>
  postgres(environment.DATABASE_URL, {
    max: 1,
    idle_timeout: 0,
    connect_timeout: 10,
    password: () => passwordResolver.resolve(),
    onnotice: () => undefined,
  });

/**
 * #1429: a one-connection client for a session advisory lock. Like
 * {@link openDedicatedConnection}, but with no lifetime: postgres.js closes an
 * idle connection whose `max_lifetime` (30–60 minutes by default) has run out,
 * and a lock's connection sits idle for the whole of the work it guards, so a
 * long sync would lose its lock silently while still writing. `0` turns the
 * timer off. The caller must `end()` it; ending it releases the lock.
 */
export const openLockConnection = () =>
  postgres(environment.DATABASE_URL, {
    max: 1,
    idle_timeout: 0,
    max_lifetime: 0,
    connect_timeout: 10,
    password: () => passwordResolver.resolve(),
    onnotice: () => undefined,
  });

/**
 * Verify database connectivity by executing a trivial query.
 * Call this at application startup to fail fast if the DB is unreachable.
 */
export async function connectDatabase(): Promise<void> {
  logger.info("Connecting to database…");
  try {
    await connection`SELECT 1`;
  } catch (err) {
    // A boot-time auth failure may be a rotation the cache hasn't seen —
    // drop it so the caller's retry (or the next task) fetches fresh (#500).
    passwordResolver.invalidate();
    throw err;
  }
  logger.info("Database connection established");
}

/**
 * Gracefully close the database connection pool.
 * Call this on process shutdown.
 */
export async function closeDatabase(): Promise<void> {
  logger.info("Closing database connection pool");
  await connection.end();
}
