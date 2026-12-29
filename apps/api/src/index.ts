import type { Worker } from "bullmq";

import { AI_MODEL_ROLES } from "@portalai/core/registries";

import { app } from "./app.js";
import { environment } from "./environment.js";
import { connectDatabase, closeDatabase } from "./db/index.js";
import { reserveConnection } from "./db/client.js";
import {
  ensureSystemPrincipal,
  hasSystemPrincipalTable,
  SystemPrincipalMismatchError,
  type SqlRunner,
} from "./db/system-principal.util.js";
import { logger } from "./utils/logger.util.js";
import { closeRedis } from "./utils/redis.util.js";
import { gracefulShutdown } from "./utils/shutdown.util.js";
import { BULK_JOBS_QUEUE_NAME, closeJobsQueue } from "./queues/jobs.queue.js";
import { createJobsWorker } from "./queues/jobs.worker.js";
import {
  closeMaintenanceQueue,
  registerMaintenanceSchedulers,
} from "./queues/maintenance.queue.js";
import { createMaintenanceWorker } from "./queues/maintenance.worker.js";
import { processors } from "./queues/processors/index.js";
import {
  FileUploadSessionService,
  STALE_UPLOAD_SWEEP_INTERVAL_MS,
} from "./services/file-upload-session.service.js";
import { JobReconciliationService } from "./services/job-reconciliation.service.js";
import { TierFreshnessService } from "./services/tier-freshness.service.js";
import { PortalSqlReaderRoleService } from "./services/portal-sql-reader-role.service.js";
import { SpatialPredicateCheckService } from "./services/spatial-predicate-check.service.js";
import { wideTableReconcilerService } from "./services/wide-table-reconciler.service.js";
import { ApiCode } from "./constants/api-codes.constants.js";
import { SsoConfig } from "./config/sso.config.js";
import {
  ConnectorTypesConfig,
  assertOfferedTypesConfigured,
} from "./config/connector-types.config.js";
import { OutboundAllowlist } from "./config/outbound-allowlist.config.js";
import { ConnectorTypePolicy } from "./services/connector-type-policy.service.js";
import { assertEmailConfig } from "./config/email.config.js";
import { classifyEmailError } from "./services/mailer.service.js";
import { createSmtpTransporter } from "./services/transports/smtp.transport.js";
import { initAiConfig, roleEntry } from "./config/ai-catalog.config.js";
import { ProviderRegistry } from "./services/ai-providers/provider-registry.js";
import {
  assertDeployModeConsistency,
  deployMode,
  isResidency,
} from "./config/deploy-mode.js";
import { publicUrlWarnings } from "./utils/public-url.util.js";
import { requireSystemId } from "./utils/system.util.js";
import { assertKeyRing } from "./utils/crypto.util.js";
import { assertJobSchedulingConfig } from "./config/job-scheduling.config.js";

// Created in start() after the boot guards (#956 review): a BullMQ worker
// starts pulling jobs as soon as it's constructed, so one built at module load
// would run jobs (writing createdBy) in a task about to refuse to boot.
let jobsWorker: Worker | null = null;
let bulkJobsWorker: Worker | null = null;
let maintenanceWorker: Worker | null = null;

// #391: an unhandled promise rejection crashes Node by default, and the
// job pipeline has legitimate fire-and-forget promises (e.g.
// `void bullJob.updateProgress(...)`) that reject when a job's Redis keys
// vanish mid-run (measured: `Missing key for job N. updateProgress` after a
// FLUSHALL took the whole API down WITH the executions it stranded —
// bypassing every worker/queue "error" handler, because a rejection is not
// an EventEmitter event). Log loudly and stay up: one job's async noise
// must not become a full multi-tenant outage, and the reconciliation sweep
// repairs the job rows. `uncaughtException` deliberately keeps Node's
// default crash — a synchronous escape means unknown process state, and
// the orchestrator restart + boot sweep is the designed recovery there.
process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "Unhandled promise rejection (staying up)");
});

async function start() {
  // Deploy-mode consistency guard (#579) — runs before anything else so a
  // misconfigured install (e.g. residency still carrying central Stripe
  // credentials, or missing its OIDC config) refuses to boot rather than run
  // and silently phone home. Fail-closed, mirroring the wide-table check.
  try {
    assertDeployModeConsistency();
    // Fail-fast on a malformed SSO_ISSUERS at boot (#616): the multi-issuer
    // validator (auth.middleware) is built lazily on first request, so without
    // this a bad SSO_ISSUERS would surface as a per-request 500 instead of a
    // clean boot refusal. Runs AFTER the deploy-mode guard so residency reports
    // its own config errors first.
    SsoConfig.issuers();
    // #916: same fail-fast for SSO_ENTERPRISE_CONNECTIONS. A malformed value
    // refuses to boot, since a silently ignored typo would ungate an
    // enterprise connection.
    // SaaS only: residency ignores the setting, so a leftover value
    // mustn't stop a residency install.
    logger.info({ deployMode }, "Deploy mode resolved");
    if (!isResidency()) {
      const enterpriseConnections = SsoConfig.enterpriseConnections();
      logger.info(
        { enterpriseConnections: [...enterpriseConnections] },
        "Enterprise SSO connections resolved"
      );
    }
  } catch (err) {
    logger.fatal(
      { err, code: ApiCode.DEPLOY_MODE_CONFIG_INVALID },
      "Deploy-mode config is inconsistent — refusing to start"
    );
    process.exit(1);
  }

  // #1276: an empty or misspelled CONNECTOR_TYPES refuses boot, so a typo
  // never offers a type the install meant to leave out, or none at all.
  // #1362: so does an offered type missing a setting it needs.
  try {
    const connectorTypes = ConnectorTypesConfig.active();
    // #1362: every offered type has the settings its flow needs.
    assertOfferedTypesConfigured(connectorTypes);
    logger.info(
      { connectorTypes: [...connectorTypes] },
      "Connector types resolved"
    );
  } catch (err) {
    logger.fatal(
      { err, code: ApiCode.CONNECTOR_TYPES_CONFIG_INVALID },
      "Connector types config is invalid — refusing to start"
    );
    process.exit(1);
  }

  // #1275: a malformed or too-broad private-host entry refuses boot, so a
  // typo never opens more of the network than the operator meant.
  try {
    const entries = OutboundAllowlist.entries();
    logger.info(
      { outboundAllowedPrivateHosts: entries.map((e) => e.raw) },
      "Outbound private-host allow-list resolved"
    );
  } catch (err) {
    logger.fatal(
      { err, code: ApiCode.OUTBOUND_ALLOWLIST_CONFIG_INVALID },
      "Outbound private-host allow-list is invalid — refusing to start"
    );
    process.exit(1);
  }

  // #1459: a bulk worker concurrency the worker can't run with refuses boot
  // rather than starting a worker that takes no jobs.
  try {
    assertJobSchedulingConfig();
  } catch (err) {
    logger.fatal(
      { err },
      "Job scheduling config is invalid — refusing to start"
    );
    process.exit(1);
  }

  // #1181: a malformed key ring refuses boot rather than failing on the first
  // secret read (a wrong version would leave every stored secret unreadable).
  try {
    assertKeyRing();
  } catch (err) {
    logger.fatal({ err }, "Encryption key ring is invalid — refusing to start");
    process.exit(1);
  }

  // AI model config (#1172, #1176): connections, catalog, role defaults,
  // BYO policy and caching are checked together; any problem refuses to boot
  // rather than failing on the first model call.
  try {
    const { config, warnings } = initAiConfig(process.env);
    for (const warning of [
      ...warnings,
      ...ProviderRegistry.dropWarnings(config),
    ]) {
      logger.warn(warning);
    }
    logger.info(
      {
        aiModels: Object.fromEntries(
          AI_MODEL_ROLES.map((role) => [role, roleEntry(role, config).id])
        ),
        connections: Object.fromEntries(
          [...config.connections.values()].map((c) => [c.id, c.type])
        ),
        catalog: config.catalog.length,
        promptCaching: config.promptCaching ? "on" : "off",
      },
      "AI model roles resolved"
    );
  } catch (err) {
    logger.fatal(
      { err, code: ApiCode.AI_MODEL_CONFIG_INVALID },
      "AI model config is invalid — refusing to start"
    );
    process.exit(1);
  }

  // Email settings (#1184): a sending provider with a bad config refuses to
  // boot, and an SMTP relay is connected to (with bounded retries) so wrong
  // credentials fail here rather than at the first invitation.
  try {
    const { config, warnings } = await assertEmailConfig({
      verifySmtp: async (smtp) => {
        const transporter = createSmtpTransporter(smtp);
        try {
          await transporter.verify();
        } finally {
          transporter.close();
        }
      },
      classify: classifyEmailError,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    for (const warning of warnings) logger.warn(warning);
    logger.info({ emailProvider: config.provider }, "Email provider resolved");
  } catch (err) {
    logger.fatal(
      { err, code: ApiCode.EMAIL_CONFIG_INVALID },
      "Email config is invalid — refusing to start"
    );
    process.exit(1);
  }

  // #891: a missing public URL doesn't stop the API (an install may never use
  // what it serves), but production says so once, naming what it breaks.
  for (const warning of publicUrlWarnings(environment)) {
    logger.warn(
      {
        code: ApiCode.PUBLIC_URL_UNCONFIGURED,
        setting: warning.setting,
        value: warning.value,
      },
      warning.message
    );
  }

  await connectDatabase();

  // #956: SYSTEM_ID is write-once. Under any other principal than the one the
  // database recorded, every platform row would read as no one's, so refuse to
  // boot, naming both. Records it first when nothing is recorded yet. A
  // database that predates 0134 (a local `npm run dev` before `db:migrate`)
  // has nothing to check against: warn, and boot.
  const systemId = requireSystemId(environment.SYSTEM_ID);
  try {
    const conn = await reserveConnection();
    try {
      const run: SqlRunner = (text, params) =>
        conn.unsafe(text, params as never[]);
      if (await hasSystemPrincipalTable(run)) {
        await ensureSystemPrincipal(run, systemId);
      } else {
        logger.warn(
          { code: ApiCode.SYSTEM_PRINCIPAL_UNRECORDED },
          "system_principal is missing (run db:migrate): SYSTEM_ID is unchecked until it exists"
        );
      }
    } finally {
      conn.release();
    }
  } catch (err) {
    const mismatch = err instanceof SystemPrincipalMismatchError;
    logger.fatal(
      {
        err,
        code: mismatch
          ? ApiCode.SYSTEM_ID_MISMATCH
          : ApiCode.SYSTEM_PRINCIPAL_CHECK_FAILED,
      },
      mismatch
        ? "SYSTEM_ID doesn't match the database's system principal — refusing to start"
        : "Couldn't check SYSTEM_ID against the database — refusing to start"
    );
    process.exit(1);
  }

  // #1276: every type check reads connector_definitions.is_active, which the
  // seed writes from CONNECTOR_TYPES. A setting changed without db:upgrade /
  // db:seed would keep offering a type it leaves out, so refuse to boot until
  // the rows match.
  try {
    await ConnectorTypePolicy.assertCatalogMatchesConfig();
  } catch (err) {
    logger.fatal(
      { err, code: ApiCode.CONNECTOR_TYPES_OUT_OF_SYNC },
      "Connector catalog doesn't match CONNECTOR_TYPES — refusing to start"
    );
    process.exit(1);
  }

  // Wide-table boot drift check — guarantees every live connector_entity
  // has a correctly-shaped `er__<id>` table before the HTTP listener
  // accepts traffic. Throws on the first unfixable drift; we exit non-
  // zero so the operator sees the failure immediately.
  logger.info("Starting wide-table boot drift check…");
  try {
    const result = await wideTableReconcilerService.reconcileAll();
    logger.info({ ...result }, "Wide-table boot drift check complete");
  } catch (err) {
    logger.fatal(
      { err, code: ApiCode.WIDE_TABLE_DRIFT_AT_BOOT },
      "Wide-table boot drift check failed — refusing to start"
    );
    process.exit(1);
  }

  // Every boot guard has passed: only now take jobs.
  jobsWorker = createJobsWorker(processors);
  // #1459: bulk work on a worker of its own, so it never fills the slots
  // syncs, imports and system jobs run in.
  bulkJobsWorker = createJobsWorker(processors, {
    queueName: BULK_JOBS_QUEUE_NAME,
    concurrency: environment.JOBS_BULK_WORKER_CONCURRENCY,
  });
  maintenanceWorker = createMaintenanceWorker();

  // #897: Express 5 hands the server's 'error' event (EADDRINUSE, EACCES) to
  // this callback; Express 4 let it crash the process. Exit either way.
  const server = app.listen(environment.PORT, (err?: Error) => {
    if (err) {
      logger.fatal(
        { err, port: environment.PORT },
        "API server failed to bind"
      );
      process.exit(1);
    }
    logger.info(
      {
        port: environment.PORT,
        env: environment.NODE_ENV,
      },
      "API server started"
    );
  });

  // Maintenance schedulers (#179 D5) — upsert-by-id, so multi-instance
  // boots are idempotent. A registration failure degrades to "no purge
  // until next boot", never a refused start.
  registerMaintenanceSchedulers()
    .then(() => logger.info("Maintenance schedulers registered"))
    .catch((err) => {
      logger.warn({ err }, "Failed to register maintenance schedulers");
    });

  // Fire-and-forget sweep of stale upload rows, at startup and hourly
  // (#1198) — the S3 bucket lifecycle rule (UploadBucket in
  // infra/cloudformation/backend.yml) is the durability guarantee; the
  // sweep removes abandoned rows well before the rule expires their files.
  FileUploadSessionService.sweepStaleUploads()
    .then(({ swept }) => {
      if (swept > 0) {
        logger.info({ swept }, "Stale file_uploads swept at startup");
      }
    })
    .catch((err) => {
      logger.warn({ err }, "Startup file_uploads sweep failed");
    });
  setInterval(() => {
    FileUploadSessionService.sweepStaleUploads()
      .then(({ swept }) => {
        if (swept > 0) logger.info({ swept }, "Stale file_uploads swept");
      })
      .catch((err) => {
        logger.warn({ err }, "Periodic file_uploads sweep failed");
      });
  }, STALE_UPLOAD_SWEEP_INTERVAL_MS).unref();

  // #660: probe the restricted role agent SQL runs under. It never blocks
  // boot: an unusable role makes the SQL tools refuse (PORTAL_SQL_UNAVAILABLE)
  // and is re-probed on the next SQL call, so provisioning it needs no restart.
  void PortalSqlReaderRoleService.checkAtBoot();
  // #1470: decide whether a spatial join of filtered views may run without
  // the views' barriers. Never blocks boot; until it passes they keep them.
  void SpatialPredicateCheckService.checkAtBoot();

  // Stranded-job reconciliation (#391): once at boot (covers "Redis died,
  // then we deployed"), then every interval tick (covers a mid-life loss —
  // deliberately an in-process timer, NOT a maintenance-queue job, because
  // the repeatable scheduler lives in the very keyspace whose loss this
  // repairs). Fail-open: a failed pass degrades to today's behavior.
  // Multi-instance safety comes from the guarded transition, not
  // coordination.
  JobReconciliationService.sweepStrandedJobs()
    .then((summary) => {
      if (summary.reaped > 0 || summary.skipped > 0) {
        logger.warn({ ...summary }, "Startup stranded-job sweep reaped jobs");
      } else {
        logger.info({ ...summary }, "Startup stranded-job sweep clean");
      }
    })
    .catch((err) => {
      logger.warn({ err }, "Startup stranded-job sweep failed");
    });
  setInterval(() => {
    JobReconciliationService.sweepStrandedJobs().catch((err) => {
      logger.warn({ err }, "Periodic stranded-job sweep failed");
    });
  }, environment.JOB_STRANDED_SWEEP_INTERVAL_MS).unref();

  // #1252: a tier write from outside the API (portalops, psql, the seed)
  // reaches this instance's tier caches within one probe interval. Never
  // blocks boot; a failing probe falls back to the caches' 60 s TTL.
  TierFreshnessService.start();

  return server;
}

const serverPromise = start().catch((err) => {
  logger.fatal(err, "Failed to start server");
  process.exit(1);
});

async function shutdown() {
  const server = await serverPromise;
  // Let a probe in progress finish before the pool closes.
  await TierFreshnessService.stop();
  await gracefulShutdown({
    server: server || undefined,
    closeWorker: async () => {
      await Promise.all([
        jobsWorker?.close(),
        bulkJobsWorker?.close(),
        maintenanceWorker?.close(),
      ]);
    },
    closeQueue: async () => {
      await Promise.all([closeJobsQueue(), closeMaintenanceQueue()]);
    },
    closeRedis,
    closeDatabase,
  });
  process.exit(server ? 0 : 1);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
