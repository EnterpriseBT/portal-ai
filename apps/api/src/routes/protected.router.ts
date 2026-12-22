import { Router } from "express";
import { jwtCheck } from "../middleware/auth.middleware.js";
import { authenticatedRateLimit } from "../middleware/authenticated-rate-limit.middleware.js";
import { environment } from "../environment.js";
import { requireOrgWritable } from "../middleware/require-org-writable.middleware.js";
import { connectorConfigRouter } from "./connector-config.router.js";
import { profileRouter } from "./profile.router.js";
import { organizationAiModelsRouter } from "./organization-ai-models.router.js";
import { organizationAiCredentialsRouter } from "./organization-ai-credentials.router.js";
import { periodSetsRouter } from "./period-sets.router.js";
import { unitsRouter } from "./units.router.js";
import { organizationRouter } from "./organization.router.js";
import { billingRouter } from "./billing.router.js";
import { grantRouter } from "./grant.router.js";
import { policyRouter } from "./policy.router.js";
import { roleRouter } from "./role.router.js";
import { groupRouter } from "./group.router.js";
import { rbacObjectSearchRouter } from "./rbac-object-search.router.js";
import { searchRouter } from "./search.router.js";
import { connectorDefinitionRouter } from "./connector-definition.router.js";
import { connectorInstanceRouter } from "./connector-instance.router.js";
import { jobsRouter } from "./jobs.router.js";
import { columnDefinitionRouter } from "./column-definition.router.js";
import { connectorEntityRouter } from "./connector-entity.router.js";
import { fieldMappingRouter } from "./field-mapping.router.js";
import { fileUploadsRouter } from "./file-uploads.router.js";
import { entityTagRouter } from "./entity-tag.router.js";
import { favoriteRouter } from "./favorite.router.js";
import { entityGroupRouter } from "./entity-group.router.js";
import { curatedViewRouter } from "./curated-view.router.js";
import { stationRouter } from "./station.router.js";
import { portalRouter } from "./portal.router.js";
import { portalResultsRouter } from "./portal-results.router.js";
import { toolpacksRouter } from "./toolpacks.router.js";
import { connectorInstanceLayoutPlansRouter } from "./connector-instance-layout-plans.router.js";
import { apiEndpointsRouter } from "./api-endpoints.router.js";
import { layoutPlansRouter } from "./layout-plans.router.js";
import { googleSheetsConnectorRouter } from "./google-sheets-connector.router.js";
import { microsoftExcelConnectorRouter } from "./microsoft-excel-connector.router.js";
import { portalSqlHandleRouter } from "./portal-sql-handle.router.js";
import { portalMapRouter } from "./portal-map.router.js";
import { bulkActionRouter } from "./bulk-action.router.js";

export const protectedRouter = Router();

// All routes in this router require a valid JWT
protectedRouter.use(jwtCheck);

// Map tiles have their own per-user bucket (#705): a pan fans out dozens of
// tile requests, which on the shared bucket throttled the whole app. Mounted
// BEFORE the API limiter so a tile request never reaches it — keep it here.
// Every route on portalMapRouter counts against the tile bucket, and the
// router ends in a 404 so no /portal-map request falls through to the API
// bucket. It carries requireOrgWritable itself, since it is mounted ahead of
// the router-wide one below.
protectedRouter.use(
  "/portal-map",
  authenticatedRateLimit({
    bucket: "tiles",
    limitPerMinute: environment.AUTH_TILE_RATE_LIMIT_PER_MIN,
  }),
  requireOrgWritable,
  portalMapRouter
);

// Per-user fixed-window rate limit on the authenticated API (#574). Mounted
// here so it covers every other authenticated route and nothing else — SSE,
// health, and the anonymous public router are mounted outside this router.
// Fail-open on a Redis outage; keyed by the Auth0 subject.
protectedRouter.use(
  authenticatedRateLimit({
    bucket: "api",
    limitPerMinute: environment.AUTH_API_RATE_LIMIT_PER_MIN,
  })
);
// Read-only degradation for a lapsed marketplace entitlement (#568): mutating
// methods are gated when the org's term has expired; reads always pass.
protectedRouter.use(requireOrgWritable);

// Mount routers
protectedRouter.use("/connector-config", connectorConfigRouter);
protectedRouter.use("/profile", profileRouter);
// #1179: before /organization, whose /:id routes would read "ai-models" as an id.
protectedRouter.use("/organization/ai-models", organizationAiModelsRouter);
protectedRouter.use(
  "/organization/ai-credentials",
  organizationAiCredentialsRouter
);
// #1350: before /organization, like the AI settings routers.
protectedRouter.use("/organization/period-sets", periodSetsRouter);
protectedRouter.use("/organization", organizationRouter);
protectedRouter.use("/units", unitsRouter);
protectedRouter.use("/billing", billingRouter);
protectedRouter.use("/grants", grantRouter);
protectedRouter.use("/bulk-actions", bulkActionRouter);
protectedRouter.use("/policies", policyRouter);
protectedRouter.use("/roles", roleRouter);
protectedRouter.use("/groups", groupRouter);
protectedRouter.use("/rbac", rbacObjectSearchRouter);
protectedRouter.use("/search", searchRouter);
protectedRouter.use("/connector-definitions", connectorDefinitionRouter);
protectedRouter.use("/connector-instances", connectorInstanceRouter);
protectedRouter.use("/connector-instances", connectorInstanceLayoutPlansRouter);
protectedRouter.use(
  "/connector-instances/:instanceId/api-endpoints",
  apiEndpointsRouter
);
protectedRouter.use("/layout-plans", layoutPlansRouter);
protectedRouter.use("/jobs", jobsRouter);
protectedRouter.use("/column-definitions", columnDefinitionRouter);
protectedRouter.use("/connector-entities", connectorEntityRouter);
protectedRouter.use("/field-mappings", fieldMappingRouter);
protectedRouter.use("/file-uploads", fileUploadsRouter);
protectedRouter.use("/entity-tags", entityTagRouter);
protectedRouter.use("/favorites", favoriteRouter);
protectedRouter.use("/entity-groups", entityGroupRouter);
protectedRouter.use("/curated-views", curatedViewRouter);
protectedRouter.use("/stations", stationRouter);
protectedRouter.use("/portals", portalRouter);
protectedRouter.use("/portal-results", portalResultsRouter);
protectedRouter.use("/portal-sql", portalSqlHandleRouter);
protectedRouter.use("/toolpacks", toolpacksRouter);
protectedRouter.use("/connectors/google-sheets", googleSheetsConnectorRouter);
protectedRouter.use(
  "/connectors/microsoft-excel",
  microsoftExcelConnectorRouter
);
