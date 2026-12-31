import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";

import {
  Box,
  Button,
  Icon,
  IconName,
  PageHeader,
  Stack,
  Typography,
} from "@portalai/core/ui";
import type { StepConfig } from "@portalai/core/ui";
import Alert from "@mui/material/Alert";

import type {
  LayoutPlanEditContextResponsePayload,
  LayoutPlanEditContextWorkbookPreview,
} from "@portalai/core/contracts";

import { sdk, queryKeys } from "../api/sdk";
import { useToast } from "../utils/toast.context";
import { toServerError } from "../utils/api.util";
import type { ApiError, ServerError } from "../utils/api.util";
import { FormAlert } from "../components/FormAlert.component";
import { OrphanedRegionsNoticeUI } from "../components/OrphanedRegionsNotice.component";
import { jobLockReason } from "../utils/running-job-label.util";
import { useRunningJobSubscriptions } from "../utils/use-running-job-subscriptions.util";
import { RegionEditorUI } from "../modules/RegionEditor";
import { patchBinding } from "../workflows/_shared/spreadsheet/use-spreadsheet-workflow.util";
import { useBindingEditorResolvers } from "../workflows/_shared/spreadsheet/use-binding-editor-resolvers.util";
import { useEntityKeyAvailability } from "../workflows/_shared/spreadsheet/use-entity-key-availability.util";
import { serverErrorMessage } from "../utils/permission-denied.util";
import type {
  CellBounds,
  ColumnBindingDraft,
  EntityOption,
  LoadSliceFn,
  RegionDraft,
  Workbook,
} from "../modules/RegionEditor";
import {
  buildIdentityUpdater,
  resolveLocatorOptionsFor,
} from "../modules/RegionEditor/utils/identity-panel-wiring.util";
import {
  draftsToRegions,
  entityLabelsForRegions,
  entityOptionsFromWorkbook,
  mergeStagedEntityOptions,
  orphanToDraft,
  planRegionsToDrafts,
  preserveUserRegionConfig,
  regionDraftsToHints,
  remapSelectedRegionId,
  splitPlanRegionsBySheet,
} from "../workflows/FileUploadConnector/utils/layout-plan-mapping.util";
import type { OrphanedRegion } from "../workflows/FileUploadConnector/utils/layout-plan-mapping.util";
import { modelAttributionLabels } from "../utils/model-attribution.util";
import type { AiModelAttribution } from "@portalai/core/registries";

const STEP_CONFIGS: StepConfig[] = [
  { label: "Draw regions", description: "Outline the data on each sheet" },
  { label: "Review", description: "Confirm bindings and recommit" },
];

/**
 * The persisted region carries no display labels, so hydration backfills the
 * picker chip and heading from the entity catalog, falling back to the
 * region's entity key (a commit that failed before entities were created).
 */
function withEntityLabel(
  draft: RegionDraft,
  catalogById: Map<string, string>
): RegionDraft {
  const entityId = draft.targetEntityDefinitionId;
  if (!entityId) return draft;
  const entityLabel = catalogById.get(entityId) ?? entityId;
  return {
    ...draft,
    targetEntityLabel: entityLabel,
    proposedLabel: draft.proposedLabel ?? entityLabel,
  };
}

/**
 * #1480: the import's advice for a key another connector holds ("Pick another
 * entity for this region, or create a new one") can't be followed here: each
 * region's entity is locked and saved regions can't be deleted. So this view
 * words the refusal from its details, pointing outside the editor.
 */
function toCommitServerError(
  error: ApiError | null | undefined
): ServerError | null {
  if (error?.code !== "CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR") {
    return toServerError(error);
  }
  const { key, conflictingConnectorName } = error.details ?? {};
  if (typeof conflictingConnectorName !== "string") return toServerError(error);
  const subject =
    typeof key === "string" ? `The key "${key}"` : "This region's key";
  return {
    code: error.code,
    message: `${subject} is already used by the connector "${conflictingConnectorName}", so this layout plan can't be committed. Free the key on that connector, or re-import this spreadsheet as a new connector.`,
  };
}

/**
 * Convert the backend's preview envelope (`{ id, name, dimensions, cells }`)
 * into the editor's `Workbook` shape (`{ sheets: [{ id, name, rowCount,
 * colCount, cells }] }`). The dimensions key flattening is the only
 * meaningful translation; cell values come through unchanged.
 */
function previewToEditorWorkbook(
  preview: LayoutPlanEditContextWorkbookPreview
): Workbook {
  return {
    sheets: preview.sheets.map((sheet) => ({
      id: sheet.id,
      name: sheet.name,
      rowCount: sheet.dimensions.rows,
      colCount: sheet.dimensions.cols,
      cells: sheet.cells,
    })),
  };
}

// ── UI (pure) ────────────────────────────────────────────────────────────

export interface EditLayoutPlanViewUIProps {
  /** Current edit-context payload, or `null` while the query is loading. */
  editContext: LayoutPlanEditContextResponsePayload | null;
  loading: boolean;
  loadError: ReturnType<typeof toServerError>;
  commitError: ReturnType<typeof toServerError>;
  isCommitting: boolean;
  /** The caller has write on the connector instance (#689). Without it the
   *  editor isn't offered: every save and commit would be refused. */
  canWrite: boolean;
  /** A running job holds the instance: Commit is blocked with this reason. */
  commitBlockedReason: string | null;

  /**
   * Connector instance id (for the breadcrumb back-link) and the
   * resolved instance name (or `null` while the sibling query is in
   * flight — in which case the breadcrumb falls back to a generic
   * "Connector" label).
   */
  connectorInstanceId: string;
  connectorInstanceName: string | null;

  /**
   * Slice 3c — entity-picker catalog. Sheet-derived options merged
   * with user-staged extras (whatever the editor's "Create new entity"
   * affordance has produced this session). The picker is keyed on
   * `EntityOption.value`, which is the same id we ship as
   * `targetEntityDefinitionId` on save.
   */
  entityOptions: EntityOption[];
  onCreateEntity: (key: string, label: string) => string;

  /**
   * #1009: plan regions whose sheet is gone from the workbook, held aside by
   * hydration. Listed above the editor with Move to sheet / Delete; Interpret
   * waits until none remain.
   */
  orphans?: OrphanedRegion[];
  onMoveOrphan?: (regionId: string, sheetId: string) => void;
  onDeleteOrphan?: (regionId: string) => void;

  /**
   * Slice 3c — per-rectangle slice loader for sheets too large to ship
   * inline in the edit-context preview. Routed by connector slug
   * inside the container; `undefined` for unsupported slugs.
   */
  loadSlice?: LoadSliceFn;

  // Editor state (only meaningful when editContext.editable is true).
  regions: RegionDraft[];
  activeSheetId: string;
  selectedRegionId: string | null;
  step: 0 | 1;

  // Editor callbacks — all close over local container state.
  onActiveSheetChange: (sheetId: string) => void;
  onSelectRegion: (id: string | null) => void;
  onRegionDraft: (draft: { sheetId: string; bounds: CellBounds }) => void;
  onRegionUpdate: (regionId: string, updates: Partial<RegionDraft>) => void;
  onRegionDelete: (regionId: string) => void;
  onRegionResize: (regionId: string, nextBounds: CellBounds) => void;
  onJumpToRegion: (regionId: string) => void;
  /**
   * The review step's binding editor (#795): a chip opens it, and a save
   * patches the region's binding in the page's draft.
   */
  bindingEditor?: Pick<
    React.ComponentProps<typeof RegionEditorUI>,
    | "onUpdateBinding"
    | "onToggleBindingExcluded"
    | "columnDefinitionSearch"
    | "resolveReferenceOptions"
    | "resolveReferenceFieldOptions"
    | "resolveColumnDefinitionType"
    | "resolveColumnDefinitionDescription"
    | "resolveColumnLabel"
  >;
  onCommit: () => void;
  /**
   * Wired to the ReviewStep's "Back to regions" button — steps from
   * review (step 1) back to draw-regions (step 0). Does NOT navigate
   * out of the view; that's `onLeaveView`'s job.
   */
  onBack: () => void;
  /**
   * Wired to the "Back" button on the placeholder branches
   * (load-error, SOURCE_REMOVED). The editor isn't mounted on those
   * branches so a step-back would be a no-op — leave the view
   * entirely and return to the connector detail page instead.
   */
  onLeaveView: () => void;
  /**
   * Re-runs the queries behind a `loadError` (#1480). While they run, the
   * view shows its loading screen; a reload that fails again puts focus back
   * on Retry if Retry had it and nothing else has taken it since.
   */
  onRetry?: () => void;
  onNavigate: (href: string) => void;
  /**
   * Runs the AI interpret pipeline against the current rectangles +
   * rehydrated workbook, then advances to Review. Critical when the
   * source spreadsheet has been reshaped (renamed columns, added
   * rows) between commits — without re-running interpret the
   * Review step shows column bindings from the persisted plan that
   * may reference cells which no longer exist.
   */
  onInterpret: () => void;
  isInterpreting?: boolean;
  /** #1180: the lines naming the models the last interpret ran on. */
  reviewAttribution?: React.ReactNode;

  /**
   * Per-region IdentityPanel dropdown options + change handler. The
   * panel's "Identity field" Select reads the picked column's display
   * label from these options — without them the label silently falls
   * back to empty and the panel looks like the region "never had" an
   * identity.
   */
  resolveIdentityLocatorOptions?: React.ComponentProps<
    typeof RegionEditorUI
  >["resolveIdentityLocatorOptions"];
  onIdentityUpdate?: React.ComponentProps<
    typeof RegionEditorUI
  >["onIdentityUpdate"];
}

export const EditLayoutPlanViewUI: React.FC<EditLayoutPlanViewUIProps> = ({
  editContext,
  loading,
  loadError,
  commitError,
  isCommitting,
  canWrite,
  commitBlockedReason,
  connectorInstanceId,
  connectorInstanceName,
  entityOptions,
  onCreateEntity,
  loadSlice,
  regions,
  activeSheetId,
  selectedRegionId,
  step,
  onActiveSheetChange,
  onSelectRegion,
  onRegionDraft,
  onRegionUpdate,
  onRegionDelete,
  onRegionResize,
  onJumpToRegion,
  bindingEditor,
  onCommit,
  onBack,
  onLeaveView,
  onRetry,
  onNavigate,
  onInterpret,
  isInterpreting,
  reviewAttribution,
  resolveIdentityLocatorOptions,
  onIdentityUpdate,
  orphans = [],
  onMoveOrphan,
  onDeleteOrphan,
}) => {
  // #1009: an Interpret refused because regions' sheets are missing; the
  // notice says so and takes focus. Cleared once none remain.
  const [orphanInterpretAttempted, setOrphanInterpretAttempted] =
    useState(false);
  const hasOrphans = orphans.length > 0;
  React.useEffect(() => {
    if (!hasOrphans) setOrphanInterpretAttempted(false);
  }, [hasOrphans]);
  // #1480: a reload swaps the error screen for the loading screen, which
  // unmounts Retry. When the error screen comes back, focus returns to Retry
  // only if Retry had it when it went (pressed, or simply focused through a
  // refetch the user didn't start: a window refocus, an invalidation) and
  // nothing else has taken it since. A first load error leaves focus alone.
  // The flag waits for the error screen itself: one of two reloading queries
  // can fail while the other is still loading.
  const retryButtonRef = useRef<HTMLButtonElement | null>(null);
  const retryHadFocusRef = useRef(false);
  const setRetryButton = useCallback((node: HTMLButtonElement | null) => {
    if (node === null && document.activeElement === retryButtonRef.current) {
      retryHadFocusRef.current = true;
    }
    retryButtonRef.current = node;
  }, []);
  useEffect(() => {
    if (loading) return;
    const retryHadFocus = retryHadFocusRef.current;
    retryHadFocusRef.current = false;
    if (!loadError || !retryHadFocus) return;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      retryButtonRef.current?.focus();
    }
  }, [loadError, loading]);
  const handleRetryClick = () => {
    retryHadFocusRef.current = true;
    onRetry?.();
  };
  const handleInterpretClick = () => {
    if (hasOrphans) {
      setOrphanInterpretAttempted(true);
      return;
    }
    onInterpret();
  };
  // Breadcrumb shared by every branch (loading, error, not-editable, editor)
  // so the user always has a one-click path back to the detail view. The
  // third crumb falls back to a generic label while the connector-name
  // query is still in flight. There is no "Save draft" button: Commit
  // saves first (see `handleCommit`'s leading PATCH).
  const header = (
    <PageHeader
      breadcrumbs={[
        { label: "Dashboard", href: "/" },
        { label: "Connectors", href: "/connectors" },
        {
          label: connectorInstanceName ?? "Connector",
          href: `/connectors/${connectorInstanceId}`,
        },
        { label: "Modify Layout Plan" },
      ]}
      onNavigate={onNavigate}
      title="Modify Layout Plan"
      icon={<Icon name={IconName.MemoryChip} />}
    />
  );

  if (loading) {
    return (
      <Box>
        <Stack spacing={4}>
          {header}
          <Typography>Loading layout plan…</Typography>
        </Stack>
      </Box>
    );
  }
  if (loadError) {
    return (
      <Box>
        <Stack spacing={4}>
          {header}
          <FormAlert serverError={loadError} />
          <Stack direction="row" spacing={1}>
            {onRetry ? (
              <Button
                ref={setRetryButton}
                onClick={handleRetryClick}
                variant="contained"
              >
                Retry
              </Button>
            ) : null}
            <Button onClick={onLeaveView} variant="outlined">
              Back
            </Button>
          </Stack>
        </Stack>
      </Box>
    );
  }
  if (!editContext) return null;

  if (!canWrite) {
    return (
      <Box>
        <Stack spacing={4}>
          {header}
          <Box sx={{ maxWidth: 720 }}>
            <Alert severity="info" sx={{ mb: 2 }}>
              <Typography component="div" sx={{ fontWeight: 500, mb: 0.5 }}>
                This layout plan can&rsquo;t be edited.
              </Typography>
              <Typography component="div">
                You don&rsquo;t have write access to this connector.
              </Typography>
            </Alert>
            <Button onClick={onLeaveView} variant="outlined">
              Back
            </Button>
          </Box>
        </Stack>
      </Box>
    );
  }

  if (!editContext.editable) {
    return (
      <Box>
        <Stack spacing={4}>
          {header}
          <Box sx={{ maxWidth: 720 }}>
            <Alert severity="info" sx={{ mb: 2 }}>
              <Typography component="div" sx={{ fontWeight: 500, mb: 0.5 }}>
                This layout plan can&rsquo;t be edited.
              </Typography>
              <Typography component="div">
                {editContext.reason?.message ??
                  "The workbook source for this connector is no longer available."}
              </Typography>
            </Alert>
            <Stack direction="row" spacing={1}>
              <Button
                href="/connectors"
                data-testid="reupload-link"
                variant="contained"
              >
                Re-upload to create a new connector
              </Button>
              <Button onClick={onLeaveView} variant="outlined">
                Back
              </Button>
            </Stack>
          </Box>
        </Stack>
      </Box>
    );
  }

  const workbook = previewToEditorWorkbook(editContext.workbookPreview!);

  return (
    <Box>
      <Stack spacing={4}>
        {header}
        {commitError ? <FormAlert serverError={commitError} /> : null}
        <OrphanedRegionsNoticeUI
          orphans={orphans}
          sheets={workbook.sheets.map((s) => ({ id: s.id, name: s.name }))}
          attempted={orphanInterpretAttempted}
          onMove={(regionId, sheetId) => onMoveOrphan?.(regionId, sheetId)}
          onDelete={(regionId) => onDeleteOrphan?.(regionId)}
        />
        <RegionEditorUI
          step={step}
          stepConfigs={STEP_CONFIGS}
          workbook={workbook}
          regions={regions}
          activeSheetId={activeSheetId}
          onActiveSheetChange={onActiveSheetChange}
          selectedRegionId={selectedRegionId}
          onSelectRegion={onSelectRegion}
          onRegionDraft={onRegionDraft}
          onRegionUpdate={onRegionUpdate}
          onRegionDelete={onRegionDelete}
          onRegionResize={onRegionResize}
          entityOptions={entityOptions}
          onCreateEntity={onCreateEntity}
          // Edit-mode locks: post-commit edits can change shape +
          // extent rules but not which entity a region populates,
          // and they can't delete a region either — rebinding or
          // removing would require record migration / cascade
          // soft-delete that the wide-table pipeline doesn't support
          // today.
          entityAssociationLocked={true}
          regionDeletionLocked={true}
          loadSlice={loadSlice}
          // Edit mode runs interpret against the rehydrated workbook
          // before advancing to Review, so column bindings refresh
          // against the current spreadsheet shape. The container's
          // handler closes over `interpretMutate` + the helpers that
          // preserve user overrides; this prop just plumbs it.
          onInterpret={handleInterpretClick}
          isInterpreting={isInterpreting}
          reviewAttribution={reviewAttribution}
          onJumpToRegion={onJumpToRegion}
          {...bindingEditor}
          onCommit={onCommit}
          onBack={onBack}
          isCommitting={isCommitting}
          commitDisabledReason={commitBlockedReason}
          resolveIdentityLocatorOptions={resolveIdentityLocatorOptions}
          onIdentityUpdate={onIdentityUpdate}
        />
      </Stack>
    </Box>
  );
};

// ── Container ────────────────────────────────────────────────────────────

export interface EditLayoutPlanViewProps {
  connectorInstanceId: string;
}

export const EditLayoutPlanView: React.FC<EditLayoutPlanViewProps> = ({
  connectorInstanceId,
}) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const editContextQuery =
    sdk.connectorInstanceLayoutPlans.getEditContext(connectorInstanceId);
  const editContext = editContextQuery.data ?? null;

  // Lookup the connector instance's display name for the breadcrumb.
  // React Query dedups with the detail view's cache hit, so this is
  // typically a no-op extra round-trip in practice.
  const instanceQuery = sdk.connectorInstances.get(connectorInstanceId);
  const connectorInstanceName =
    instanceQuery.data?.connectorInstance.name ?? null;
  const canWrite =
    instanceQuery.data?.connectorInstance.capabilities.write ?? false;

  // #689: the same lock the connector page shows. The server refuses the
  // auto-PATCH while a job holds the instance, so Commit says why up front,
  // and the job's SSE stream lifts the lock when it ends.
  const runningJobsQuery =
    sdk.connectorInstances.runningJobs(connectorInstanceId);
  const runningJobs = useMemo(
    () => runningJobsQuery.data?.runningJobs ?? [],
    [runningJobsQuery.data?.runningJobs]
  );
  useRunningJobSubscriptions(
    runningJobs,
    useCallback(() => {
      // The root covers the running-jobs list and the instance row.
      queryClient.invalidateQueries({
        queryKey: queryKeys.connectorInstances.root,
      });
    }, [queryClient])
  );
  const commitBlockedReason = jobLockReason(runningJobs, {
    kind: "connectorInstance",
    id: connectorInstanceId,
  });

  const {
    mutateAsync: recommitMutate,
    isPending: isRecommitting,
    error: commitMutationError,
  } = sdk.connectorInstanceLayoutPlans.commit(
    connectorInstanceId,
    editContext?.planId ?? ""
  );

  const { mutateAsync: patchPlanMutate, isPending: isAutoSaving } =
    sdk.connectorInstanceLayoutPlans.patch(
      connectorInstanceId,
      editContext?.planId ?? ""
    );

  // Real interpret call for the edit-plan view. The button labeled
  // "Interpret" used to be a step-only advancer, but if the source
  // spreadsheet has been reshaped between commits (renamed columns,
  // added rows) the persisted column bindings reference cells that
  // no longer exist — and the only fix was deleting the connector
  // and starting over. Re-running interpret now produces fresh
  // bindings against the rehydrated workbook, with the user's
  // explicit overrides preserved via `preserveUserRegionConfig`.
  const { mutateAsync: interpretMutate, isPending: isInterpreting } =
    sdk.layoutPlans.interpret();

  // The Commit button stays disabled across both phases of the
  // commit flow — the leading auto-PATCH AND the recommit POST —
  // so users can't double-click between phases.
  const isCommitting = isRecommitting || isAutoSaving;

  // Slice 3c — sheet-slice loaders for big workbooks. All three SDK
  // hooks are invoked unconditionally so React Query's rules-of-hooks
  // contract holds across re-renders; the dispatcher below picks the
  // right one when `loadSlice` actually fires.
  const { mutateAsync: gsSheetSliceMutate } = sdk.googleSheets.sheetSlice();
  const { mutateAsync: msExcelSheetSliceMutate } =
    sdk.microsoftExcel.sheetSlice();
  const { mutateAsync: fileUploadSheetSliceMutate } =
    sdk.fileUploads.sheetSlice();

  const toast = useToast();

  // Local editor state — initialized from the edit-context plan and the
  // preview workbook on first render after the query resolves.
  const [regions, setRegions] = useState<RegionDraft[]>([]);

  // The review step's binding editor (#795): the same resolvers the
  // spreadsheet workflows use, and saves that patch the page's draft.
  const {
    regionsWithResolvedLabels,
    columnDefinitionSearch,
    resolveReferenceOptions,
    resolveReferenceFieldOptions,
    resolveColumnDefinitionType,
    resolveColumnDefinitionDescription,
    resolveColumnLabel,
  } = useBindingEditorResolvers(regions);
  const onUpdateBinding = useCallback(
    (
      regionId: string,
      sourceLocator: string,
      patch: Partial<ColumnBindingDraft>
    ) =>
      setRegions(
        (prev) =>
          patchBinding(
            { regions: prev, plan: null },
            regionId,
            sourceLocator,
            patch
          ).regions
      ),
    []
  );
  const onToggleBindingExcluded = useCallback(
    (regionId: string, sourceLocator: string, excluded: boolean) =>
      onUpdateBinding(regionId, sourceLocator, { excluded }),
    [onUpdateBinding]
  );
  // #1009: plan regions whose sheet is gone from the workbook.
  const [orphans, setOrphans] = useState<OrphanedRegion[]>([]);
  // The editor-shaped workbook and entity labels, built once per edit
  // context rather than on each orphan move.
  const workbookPreview = editContext?.workbookPreview;
  const editorWorkbook = useMemo(
    () => (workbookPreview ? previewToEditorWorkbook(workbookPreview) : null),
    [workbookPreview]
  );
  const entityCatalog = editContext?.entityCatalog;
  const entityLabelById = useMemo(
    () =>
      new Map<string, string>(
        (entityCatalog ?? []).map((e) => [e.id, e.label] as const)
      ),
    [entityCatalog]
  );
  const [activeSheetId, setActiveSheetId] = useState<string>("");
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
  const [step, setStep] = useState<0 | 1>(0);
  // #1180: the models the last interpret ran on, for the review label. A
  // plan reopened from storage has none: the label names this session's
  // suggestions only.
  const [interpretModels, setInterpretModels] = useState<AiModelAttribution[]>(
    []
  );
  const [hydratedFromContextId, setHydratedFromContextId] = useState<
    string | null
  >(null);

  // Slice 3c — entity-picker catalog. Sheet-derived options come from
  // the preview workbook; user-staged entries persist for the lifetime
  // of the mount (sheet options drop them on every re-derive otherwise).
  const [stagedEntities, setStagedEntities] = useState<EntityOption[]>([]);
  const handleCreateEntity = useCallback(
    (key: string, label: string): string => {
      setStagedEntities((prev) => {
        if (prev.some((e) => e.value === key)) return prev;
        return [...prev, { value: key, label, source: "staged" as const }];
      });
      return key;
    },
    []
  );

  // Hydrate local state once the editable payload arrives. Also seed
  // `stagedEntities` from the existing plan's region targets so the
  // editor's entity-picker has a matching option for every region the
  // user is editing — otherwise `regionDraftsToHints` reads the
  // `targetEntityDefinitionId` from the draft and the picker can't
  // find it in `entityOptionsFromWorkbook(workbook)` (keys derived from
  // the tab names), so the field renders empty and the region looks "new".
  React.useEffect(() => {
    if (!editContext?.editable || !editContext.workbookPreview) return;
    if (hydratedFromContextId === editContext.planId) return;
    const workbook = previewToEditorWorkbook(editContext.workbookPreview);
    // Build the catalog map first — used both to seed the picker's
    // option list AND to populate each region draft's display labels.
    const catalogById = new Map<string, string>(
      editContext.entityCatalog.map((e) => [e.id, e.label] as const)
    );
    // Hydrate region drafts. `planRegionsToDrafts` recovers everything
    // the backend persists — bounds, bindings, identity, terminators —
    // but the persisted Region schema does NOT carry `proposedLabel`
    // (the AI-proposed display name from interpret) or
    // `targetEntityLabel` (a denormalized convenience the editor uses
    // to render the picker chip without a second lookup). Both are
    // session-scoped fields on the draft. Without backfilling them
    // here, every region renders as "New region" with an empty Label
    // field, which makes the edit view look like it forgot the user's
    // prior work.
    //
    // Two-tier fallback:
    //   1. Catalog hit — the entity was persisted (commit succeeded),
    //      so we have the user's chosen label. Use it directly.
    //   2. Catalog miss — the commit failed before
    //      `connector_entities` rows were created (e.g. the drift
    //      gate halted it), so the only thing we have is the
    //      region's `targetEntityDefinitionId`, which is the key the
    //      user typed in the workflow. Use it verbatim so the chip
    //      and heading say "testtt" instead of "New region" — the
    //      user picked that key and will recognize it.
    // #1009: a region whose sheet was deleted or renamed at the source is
    // held aside rather than thrown on, so the view opens and offers to
    // move or delete it.
    const split = splitPlanRegionsBySheet(editContext.plan, workbook);
    const hydratedDrafts = split.drafts.map((draft) =>
      withEntityLabel(draft, catalogById)
    );
    setRegions(hydratedDrafts);
    setOrphans(
      split.orphans.map((orphan) => ({
        ...orphan,
        targetEntityLabel:
          catalogById.get(orphan.region.targetEntityDefinitionId) ??
          orphan.region.targetEntityDefinitionId,
      }))
    );
    // Auto-select the first region on the first sheet so the
    // configuration panel opens with real content instead of the
    // "no region selected" empty state. Without this, every edit-plan
    // mount looks blank until the user clicks a region in the canvas.
    const firstSheetId = workbook.sheets[0]?.id;
    const firstRegion = firstSheetId
      ? hydratedDrafts.find((r) => r.sheetId === firstSheetId)
      : hydratedDrafts[0];
    if (firstRegion) setSelectedRegionId(firstRegion.id);
    // Seed `stagedEntities` from the real `connector_entities`
    // catalog the backend returned. Falls back to the region's
    // targetEntityDefinitionId-as-label only if some region
    // references an id that's not in the catalog (defensive — the
    // catalog should be a superset of every region's target).
    const seeded: EntityOption[] = [];
    const seen = new Set<string>();
    for (const entry of editContext.entityCatalog) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      // #1480: an existing entity, so it wins over a tab option with its key.
      seeded.push({
        value: entry.id,
        label: entry.label,
        source: "db" as const,
      });
    }
    for (const region of editContext.plan.regions) {
      const id = region.targetEntityDefinitionId;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      seeded.push({
        value: id,
        label: catalogById.get(id) ?? id,
        source: "staged" as const,
      });
    }
    if (seeded.length > 0) setStagedEntities(seeded);
    if (workbook.sheets[0]) setActiveSheetId(workbook.sheets[0].id);
    setHydratedFromContextId(editContext.planId);
  }, [editContext, hydratedFromContextId]);

  // #1009: re-home an orphaned region onto a sheet, keeping its settings.
  // If it overhangs the new sheet, the editor's overhang warning takes over.
  const handleMoveOrphan = useCallback(
    (regionId: string, sheetId: string) => {
      const orphan = orphans.find((o) => o.region.id === regionId);
      const sheet = editorWorkbook?.sheets.find((s) => s.id === sheetId);
      if (!orphan || !sheet) return;
      const draft = withEntityLabel(
        orphanToDraft(orphan, sheet),
        entityLabelById
      );
      setRegions((prev) => [...prev, draft]);
      setOrphans((prev) => prev.filter((o) => o.region.id !== regionId));
      setActiveSheetId(sheetId);
      setSelectedRegionId(regionId);
    },
    [editorWorkbook, entityLabelById, orphans]
  );

  const handleRegionDraft = useCallback(
    (draft: { sheetId: string; bounds: CellBounds }) => {
      const id = `r_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setRegions((prev) => [
        ...prev,
        {
          id,
          sheetId: draft.sheetId,
          bounds: draft.bounds,
          headerAxes: ["row"],
          targetEntityDefinitionId: null,
          columnBindings: [],
        },
      ]);
      setSelectedRegionId(id);
    },
    []
  );

  const handleRegionUpdate = useCallback(
    (regionId: string, updates: Partial<RegionDraft>) => {
      // Plain spread — `RegionDrawingStepUI` already adjusts
      // `segmentsByAxis` for bounds changes before dispatching here,
      // so the view doesn't carry any segment math of its own.
      setRegions((prev) =>
        prev.map((r) => (r.id === regionId ? { ...r, ...updates } : r))
      );
    },
    []
  );

  const handleRegionDelete = useCallback((regionId: string) => {
    setRegions((prev) => prev.filter((r) => r.id !== regionId));
    setSelectedRegionId((sel) => (sel === regionId ? null : sel));
  }, []);

  // Legacy resize hook — the module fires `onRegionUpdate` with the
  // full bounds + segment-adjusted patch; this is just a back-compat
  // notification. Keeping it as a plain bounds setter (no segment
  // math here) so a consumer wired only to it still works.
  const handleRegionResize = useCallback(
    (regionId: string, nextBounds: CellBounds) => {
      setRegions((prev) =>
        prev.map((r) => (r.id === regionId ? { ...r, bounds: nextBounds } : r))
      );
    },
    []
  );

  const handleInterpret = useCallback(async () => {
    if (!editContext?.editable || !editContext.workbookPreview) {
      // No editor mounted (placeholder branches) — nothing to
      // re-interpret. Just advance the step state so the UI doesn't
      // look frozen if a caller hits this branch.
      setStep(1);
      return;
    }
    const workbook = previewToEditorWorkbook(editContext.workbookPreview);
    const slug = editContext.connectorDefinitionSlug;
    const body =
      slug === "file-upload"
        ? editContext.uploadSessionId
          ? {
              uploadSessionId: editContext.uploadSessionId,
              regionHints: regionDraftsToHints(workbook, regions),
              priorPlan: editContext.plan,
            }
          : null
        : {
            connectorInstanceId,
            regionHints: regionDraftsToHints(workbook, regions),
            priorPlan: editContext.plan,
          };
    if (!body) {
      setStep(1);
      return;
    }
    try {
      const res = await interpretMutate(body);
      // `preserveUserRegionConfig` rolls the user's explicit
      // overrides (locked identity strategy, target entity, drift
      // knobs) back over the fresh classifier output so the
      // re-interpret doesn't clobber decisions the user already
      // made.
      const nextPlan = preserveUserRegionConfig(res.plan, regions);
      const nextRegions = planRegionsToDrafts(nextPlan, workbook);
      setRegions(nextRegions);
      setInterpretModels(res.models);
      // Interpret renames the regions; keep the same one selected (#999).
      setSelectedRegionId((prev) =>
        remapSelectedRegionId(prev, regions, nextRegions)
      );
      setStep(1);
    } catch (err) {
      // A toast: the editor has no inline alert for an interpret failure.
      toast.error(serverErrorMessage(err, "Interpret failed."));
    }
  }, [editContext, regions, connectorInstanceId, interpretMutate, toast]);

  // Read by the commit callback, which is built before the options are.
  const entityOptionsRef = useRef<EntityOption[]>([]);

  const handleCommit = useCallback(async () => {
    if (!editContext?.editable || !editContext.workbookPreview) return;
    // The commit endpoint's body schema requires exactly one of
    // `uploadSessionId` (file-upload) or `connectorInstanceId` (cloud
    // connectors: google-sheets, microsoft-excel) so the server knows
    // which chunked-cache prefix to read the workbook from. Without
    // this the 400 LAYOUT_PLAN_INVALID_PAYLOAD fires before the job
    // is even enqueued.
    const source =
      editContext.connectorDefinitionSlug === "file-upload"
        ? editContext.uploadSessionId
          ? { uploadSessionId: editContext.uploadSessionId }
          : null
        : { connectorInstanceId };
    if (!source) {
      // file-upload connector with no recoverable upload session —
      // the edit-context branch should have rendered the
      // SOURCE_REMOVED notice and not even mounted the editor, but
      // defend against the user reaching Commit anyway.
      return;
    }
    // The recommit endpoint reads the plan from the DB by planId; it
    // does NOT accept regions in the request body. Local edits in the
    // editor (identity changes, bounds tweaks, binding overrides) are
    // session-scoped until a PATCH lands. Without auto-saving here,
    // clicking Commit re-runs the unchanged stored plan — so e.g. an
    // identity change made specifically to clear `LAYOUT_PLAN_DRIFT_IDENTITY_CHANGED`
    // is silently dropped and the same drift error fires again. Auto-PATCH
    // first, then enqueue the commit job against the freshly-persisted plan.
    const workbook = previewToEditorWorkbook(editContext.workbookPreview);
    let nextRegions;
    try {
      nextRegions = draftsToRegions(regions, workbook, editContext.plan);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? `Couldn't save plan before commit: ${err.message}`
          : "Couldn't save plan before commit."
      );
      return;
    }
    try {
      await patchPlanMutate({ regions: nextRegions });
    } catch (err) {
      toast.error(serverErrorMessage(err, "Couldn't save plan before commit."));
      return;
    }
    try {
      await recommitMutate({
        ...source,
        // #1480: an entity this recommit creates gets the label the user
        // sees for it; an existing entity keeps its own.
        entityLabels: entityLabelsForRegions(
          nextRegions,
          entityOptionsRef.current
        ),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.connectorInstances.root,
      });
      navigate({
        to: "/connectors/$connectorInstanceId",
        params: { connectorInstanceId },
      });
    } catch {
      // Mutation error is surfaced via `commitMutationError` → FormAlert.
      // Stay on the page so the user can fix the plan and retry.
    }
  }, [
    editContext,
    regions,
    patchPlanMutate,
    recommitMutate,
    queryClient,
    navigate,
    connectorInstanceId,
    toast,
  ]);

  // The ReviewStep's "Back to regions" button is the only consumer
  // of `onBack`. It's a STEP-back (review → draw), not a route-back —
  // leaving the view entirely is the breadcrumb's (or the placeholder
  // branches') job.
  const handleBack = useCallback(() => {
    setStep(0);
  }, []);
  // The placeholder branches (load-error, SOURCE_REMOVED) render a
  // "Back" button when no editor is mounted. `handleBack`'s
  // step-back is a no-op there, so we need a real route-back.
  const handleLeaveView = useCallback(() => {
    navigate({
      to: "/connectors/$connectorInstanceId",
      params: { connectorInstanceId },
    });
  }, [navigate, connectorInstanceId]);

  // #1480: the connector instance names the workbook the tab keys derive
  // against, so the editor waits on it as on the edit context.
  // A query's error counts only while it has no data: a failed background
  // refetch (a job's invalidation, window focus) keeps the data, and the open
  // editor with it.
  const editContextLoadError = editContextQuery.data
    ? null
    : editContextQuery.error;
  const instanceLoadError = instanceQuery.data ? null : instanceQuery.error;
  const loadError = useMemo(
    () => toServerError(editContextLoadError ?? instanceLoadError),
    [editContextLoadError, instanceLoadError]
  );
  const { refetch: refetchEditContext } = editContextQuery;
  const { refetch: refetchInstance } = instanceQuery;
  const handleRetry = useCallback(() => {
    if (editContextLoadError) void refetchEditContext();
    if (instanceLoadError) void refetchInstance();
  }, [
    editContextLoadError,
    instanceLoadError,
    refetchEditContext,
    refetchInstance,
  ]);
  const commitError = useMemo(
    () => toCommitServerError(commitMutationError),
    [commitMutationError]
  );

  // Slice 3c — merge sheet-derived options with the connector's entities
  // and the user's staged extras; just those while the edit-context loads.
  // #1480: the tab options' keys are derived against the connector's name and
  // the organization's keys in use, leaving out this connector's own, so a
  // tab never proposes a key another connector holds. The editor waits for
  // that lookup, as the import workflows hold the workbook back for it, so a
  // region is never bound to an option the lookup then changes.
  const { sheetKeyContext, startSheetKeyPick } = useEntityKeyAvailability();
  const editWorkbook = useMemo(
    () =>
      editContext?.editable && editContext.workbookPreview
        ? previewToEditorWorkbook(editContext.workbookPreview)
        : null,
    [editContext]
  );
  useEffect(() => {
    if (!editWorkbook || !connectorInstanceName) return;
    void startSheetKeyPick()(editWorkbook, connectorInstanceName, {
      ownConnectorInstanceId: connectorInstanceId,
    });
  }, [
    editWorkbook,
    connectorInstanceName,
    connectorInstanceId,
    startSheetKeyPick,
  ]);

  const sheetKeysPending =
    !!editWorkbook && sheetKeyContext.workbookName === undefined;

  const entityOptions = useMemo(() => {
    if (!editWorkbook) return stagedEntities;
    return mergeStagedEntityOptions(
      entityOptionsFromWorkbook(editWorkbook, sheetKeyContext),
      stagedEntities
    );
  }, [editWorkbook, sheetKeyContext, stagedEntities]);
  useEffect(() => {
    entityOptionsRef.current = entityOptions;
  }, [entityOptions]);

  // Slice 3c — per-rectangle slice loader. Dispatches by the connector
  // definition slug; file-upload also needs the `uploadSessionId` the
  // backend echoes in the edit-context response. `undefined` for
  // slugs the edit flow doesn't support (the editor falls back to
  // the inline cells if any, then renders empty rectangles).
  const loadSlice = useMemo<LoadSliceFn | undefined>(() => {
    if (!editContext?.editable) return undefined;
    const slug = editContext.connectorDefinitionSlug;
    if (slug === "google-sheets") {
      return async ({ sheetId, rowStart, rowEnd, colStart, colEnd }) => {
        const res = await gsSheetSliceMutate({
          connectorInstanceId,
          sheetId,
          rowStart,
          rowEnd,
          colStart,
          colEnd,
        });
        return res.cells;
      };
    }
    if (slug === "microsoft-excel") {
      return async ({ sheetId, rowStart, rowEnd, colStart, colEnd }) => {
        const res = await msExcelSheetSliceMutate({
          connectorInstanceId,
          sheetId,
          rowStart,
          rowEnd,
          colStart,
          colEnd,
        });
        return res.cells;
      };
    }
    if (slug === "file-upload" && editContext.uploadSessionId) {
      const uploadSessionId = editContext.uploadSessionId;
      return async ({ sheetId, rowStart, rowEnd, colStart, colEnd }) => {
        const res = await fileUploadSheetSliceMutate({
          uploadSessionId,
          sheetId,
          rowStart,
          rowEnd,
          colStart,
          colEnd,
        });
        return res.cells;
      };
    }
    return undefined;
  }, [
    editContext,
    connectorInstanceId,
    gsSheetSliceMutate,
    msExcelSheetSliceMutate,
    fileUploadSheetSliceMutate,
  ]);

  return (
    <EditLayoutPlanViewUI
      editContext={editContext}
      loading={
        editContextQuery.isLoading ||
        instanceQuery.isLoading ||
        (!loadError && sheetKeysPending)
      }
      loadError={loadError}
      onRetry={handleRetry}
      commitError={commitError}
      isCommitting={isCommitting}
      canWrite={canWrite}
      commitBlockedReason={commitBlockedReason}
      connectorInstanceId={connectorInstanceId}
      connectorInstanceName={connectorInstanceName}
      entityOptions={entityOptions}
      onCreateEntity={handleCreateEntity}
      loadSlice={loadSlice}
      // The chips' labels come from the catalog (a plan stores only ids);
      // the drafts in state, which commit saves, stay as they are.
      regions={regionsWithResolvedLabels}
      orphans={orphans}
      onMoveOrphan={handleMoveOrphan}
      onDeleteOrphan={(regionId) =>
        setOrphans((prev) => prev.filter((o) => o.region.id !== regionId))
      }
      activeSheetId={activeSheetId}
      selectedRegionId={selectedRegionId}
      step={step}
      onActiveSheetChange={setActiveSheetId}
      onSelectRegion={setSelectedRegionId}
      onRegionDraft={handleRegionDraft}
      onRegionUpdate={handleRegionUpdate}
      onRegionDelete={handleRegionDelete}
      onRegionResize={handleRegionResize}
      onJumpToRegion={(id) => {
        setSelectedRegionId(id);
        setStep(0);
      }}
      bindingEditor={{
        onUpdateBinding,
        onToggleBindingExcluded,
        columnDefinitionSearch,
        resolveReferenceOptions,
        resolveReferenceFieldOptions,
        resolveColumnDefinitionType,
        resolveColumnDefinitionDescription,
        resolveColumnLabel,
      }}
      onCommit={handleCommit}
      onBack={handleBack}
      onLeaveView={handleLeaveView}
      onNavigate={(href) => navigate({ to: href })}
      onInterpret={handleInterpret}
      isInterpreting={isInterpreting}
      reviewAttribution={modelAttributionLabels(
        interpretModels,
        "Suggested by"
      )}
      resolveIdentityLocatorOptions={
        editContext?.editable && editContext.workbookPreview
          ? (region: RegionDraft) =>
              resolveLocatorOptionsFor(
                previewToEditorWorkbook(editContext.workbookPreview!),
                region
              )
          : undefined
      }
      onIdentityUpdate={
        editContext?.editable && editContext.workbookPreview
          ? buildIdentityUpdater({
              workbook: previewToEditorWorkbook(editContext.workbookPreview),
              regions,
              onRegionUpdate: handleRegionUpdate,
            })
          : undefined
      }
    />
  );
};
