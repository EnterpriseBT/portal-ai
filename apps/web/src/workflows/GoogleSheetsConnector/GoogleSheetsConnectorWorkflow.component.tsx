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
  Modal,
  Stack,
  StepPanel,
  Stepper,
  Typography,
} from "@portalai/core/ui";

import GoogleIcon from "@mui/icons-material/Google";

import { OAuthAuthorizeStep } from "../../components/OAuthAuthorizeStep.component";
import type { OAuthAuthorizeStepState } from "../../components/OAuthAuthorizeStep.component";
import { SelectSheetStep } from "./SelectSheetStep.component";
import { usePickerSelection } from "./utils/use-picker-selection.util";
import type { PickedSheet } from "./utils/google-picker.util";
import { GoogleSheetsRegionDrawingStep } from "./GoogleSheetsRegionDrawingStep.component";
import { GoogleSheetsReviewStep } from "./GoogleSheetsReviewStep.component";
import {
  GOOGLE_SHEETS_WORKFLOW_STEPS,
  selectSheetResponseToWorkbook,
  useGoogleSheetsWorkflow,
} from "./utils/google-sheets-workflow.util";
import type { GoogleSheetsWorkflowCallbacks } from "./utils/google-sheets-workflow.util";
import { useOAuthPopupAuthorize } from "../../utils/oauth-popup.util";
import { apiOrigin } from "../../utils/api-origin.util";
import {
  entityLabelsForRegions,
  entityOptionsFromWorkbook,
  mergeStagedEntityOptions,
  overallConfidenceFromPlan,
  planRegionsToDrafts,
  preserveUserRegionConfig,
  regionDraftsToHints,
  sheetEntityKeyCandidates,
} from "../FileUploadConnector/utils/layout-plan-mapping.util";
import {
  buildIdentityUpdater,
  resolveLocatorOptionsFor,
} from "../../modules/RegionEditor/utils/identity-panel-wiring.util";

import { sdk, queryKeys } from "../../api/sdk";
import { useBindingEditorResolvers } from "../_shared/spreadsheet/use-binding-editor-resolvers.util";
import { useEntityKeyAvailability } from "../_shared/spreadsheet/use-entity-key-availability.util";
import { DiscardImportDialogUI } from "../_shared/spreadsheet/DiscardImportDialog.component";
import { useConfirmDiscard } from "../_shared/spreadsheet/use-confirm-discard.util";
import { sse } from "../../api/sse.api";
import { awaitJobCompletion } from "../../utils/job-stream.util";
import { generatedConnectorName } from "../../utils/connector-instance-name.util";
import type {
  EntityOption,
  LoadSliceFn,
  Workbook,
} from "../../modules/RegionEditor";
import { modelAttributionLabels } from "../../utils/model-attribution.util";

// ---------------------------------------------------------------------------
// Container
// ---------------------------------------------------------------------------

interface GoogleSheetsConnectorWorkflowProps {
  open: boolean;
  onClose: () => void;
  organizationId: string;
  connectorDefinitionId: string;
}

export const GoogleSheetsConnectorWorkflow: React.FC<
  GoogleSheetsConnectorWorkflowProps
> = ({ open, onClose, organizationId, connectorDefinitionId }) => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const { mutateAsync: authorizeMutate } = sdk.googleSheets.authorize();
  const { mutateAsync: selectSheetMutate } = sdk.googleSheets.selectSheet();
  const { mutateAsync: sheetSliceMutate } = sdk.googleSheets.sheetSlice();
  const { mutateAsync: interpretMutate } = sdk.layoutPlans.interpret();
  const { mutateAsync: commitMutate } = sdk.layoutPlans.commit();
  // Auth-aware EventSource factory used to await the
  // layout_plan_commit job's terminal SSE event after the route's
  // 202 + jobId response.
  const connectSse = sse.create();

  const popup = useOAuthPopupAuthorize({
    slug: "google-sheets",
    allowedOrigin: apiOrigin(),
  });

  const connectorInstanceIdRef = useRef<string | null>(null);
  const workbookRef = useRef<Workbook | null>(null);
  const spreadsheetTitleRef = useRef<string>("Google Sheets");

  const loadSlice: LoadSliceFn = useCallback(
    async ({ sheetId, rowStart, rowEnd, colStart, colEnd }) => {
      const ciId = connectorInstanceIdRef.current;
      if (!ciId) throw new Error("Connector instance missing");
      const res = await sheetSliceMutate({
        connectorInstanceId: ciId,
        sheetId,
        rowStart,
        rowEnd,
        colStart,
        colEnd,
      });
      return res.cells;
    },
    [sheetSliceMutate]
  );

  // Staged entities created via "+ Create new entity" in the editor.
  const [stagedEntities, setStagedEntities] = useState<EntityOption[]>([]);
  // #1480: what the sheet options' keys are derived against: the name the
  // connector commits with, and the organization's keys in use, looked up
  // before the workbook is handed back so the picker never shows a key that
  // is already taken.
  const [sheetKeyContext, setSheetKeyContext] = useState<{
    workbookName?: string;
    takenKeys?: ReadonlySet<string>;
  }>({});
  const { validateEntityKey, loadTakenKeys } = useEntityKeyAvailability();
  // Read by the commit callback, which is built before the options are.
  const entityOptionsRef = useRef<EntityOption[]>([]);
  /** The picked spreadsheet's name, shown while its contents load. */
  const [pickedLabel, setPickedLabel] = useState<string | null>(null);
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

  // ── Workflow callbacks ─────────────────────────────────────────────

  const loadSheet: GoogleSheetsWorkflowCallbacks["loadSheet"] = useCallback(
    async ({ connectorInstanceId, spreadsheetId }) => {
      const res = await selectSheetMutate({
        connectorInstanceId,
        spreadsheetId,
      });
      connectorInstanceIdRef.current = connectorInstanceId;
      // Capture the workbook title so the commit's `name` field shows
      // the user-recognizable spreadsheet name on the connector card
      // (rather than the opaque spreadsheetId fallback).
      spreadsheetTitleRef.current = res.title;
      const workbookName = generatedConnectorName(res.title, "Google Sheets");
      const takenKeys = await loadTakenKeys(
        sheetEntityKeyCandidates(
          selectSheetResponseToWorkbook(res, spreadsheetId),
          workbookName
        )
      );
      setSheetKeyContext({ workbookName, takenKeys });
      return res;
    },
    [selectSheetMutate, loadTakenKeys]
  );

  const runInterpret: GoogleSheetsWorkflowCallbacks["runInterpret"] =
    useCallback(
      async (regions) => {
        const workbook = workbookRef.current;
        const ciId = connectorInstanceIdRef.current;
        if (!workbook) throw new Error("Workbook not loaded");
        if (!ciId) throw new Error("Connector instance missing");
        const res = await interpretMutate({
          connectorInstanceId: ciId,
          regionHints: regionDraftsToHints(workbook, regions),
        });
        const plan = preserveUserRegionConfig(res.plan, regions);
        return {
          regions: planRegionsToDrafts(plan, workbook),
          plan,
          overallConfidence: overallConfidenceFromPlan(plan),
          models: res.models,
        };
      },
      [interpretMutate]
    );

  const runCommit: GoogleSheetsWorkflowCallbacks["runCommit"] = useCallback(
    async (plan) => {
      const ciId = connectorInstanceIdRef.current;
      if (!ciId) throw new Error("Connector instance missing");
      const enqueue = await commitMutate({
        connectorDefinitionId,
        name: generatedConnectorName(
          spreadsheetTitleRef.current,
          "Google Sheets"
        ),
        plan,
        entityLabels: entityLabelsForRegions(
          plan.regions,
          entityOptionsRef.current
        ),
        connectorInstanceId: ciId,
      });
      // Fire-and-forget cache invalidation: when the worker terminates,
      // sweep the entity-list / records / plan caches so the lock alert
      // on /connectors/:id clears and the freshly-imported entities
      // appear without a manual refresh. We don't await — the modal
      // closes and the user lands on the connector view immediately;
      // the lock alert there is the "import in progress" confirmation.
      // Uses `.finally` so the sweep runs on BOTH success and failure —
      // a failed commit flips the connector instance to status "error"
      // server-side, and the chip on /connectors/:id needs to refetch
      // to reflect that.
      // That holds because this instance already existed (created when the
      // account was connected); a file upload's commit creates its
      // instance, which a failure deletes, so it waits instead (#887).
      awaitJobCompletion(connectSse, enqueue.jobId)
        .finally(() =>
          Promise.all(
            [
              queryKeys.connectorInstances.root,
              queryKeys.connectorEntities.root,
              queryKeys.stations.root,
              queryKeys.fieldMappings.root,
              queryKeys.portals.root,
              queryKeys.portalResults.root,
              queryKeys.connectorInstanceLayoutPlans.root,
            ].map((queryKey) => queryClient.invalidateQueries({ queryKey }))
          )
        )
        .catch(() => undefined);
      return { connectorInstanceId: enqueue.connectorInstanceId };
    },
    [commitMutate, connectorDefinitionId, connectSse, queryClient]
  );

  const workflow = useGoogleSheetsWorkflow({
    loadSheet,
    runInterpret,
    runCommit,
    onCommitSuccess: (connectorInstanceId) => {
      navigate({
        to: "/connectors/$connectorInstanceId",
        params: { connectorInstanceId },
      });
      handleClose();
    },
  });

  // Mirror the workbook into a ref so loadSlice/interpret can read the
  // freshest value without dep-array gymnastics. Effect (post-render)
  // is the canonical place to mutate refs — doing it during render trips
  // react-hooks/refs and can race with concurrent rendering.
  useEffect(() => {
    if (workflow.workbook && workflow.workbook !== workbookRef.current) {
      workbookRef.current = workflow.workbook;
    }
  }, [workflow.workbook]);

  void organizationId;

  const handleClose = useCallback(() => {
    workbookRef.current = null;
    connectorInstanceIdRef.current = null;
    spreadsheetTitleRef.current = "Google Sheets";
    setPickedLabel(null);
    setStagedEntities([]);
    setSheetKeyContext({});
    workflow.reset();
    onClose();
  }, [workflow, onClose]);

  // #795: Escape, the close button and Cancel ask before dropping drawn
  // regions; one Escape used to discard the whole import.
  const { requestClose, discardDialogProps } = useConfirmDiscard(
    workflow.regions.length > 0,
    handleClose
  );

  // ── Authorize step ─────────────────────────────────────────────────

  const [authorizeState, setAuthorizeState] =
    useState<OAuthAuthorizeStepState>("idle");
  const [authorizeError, setAuthorizeError] = useState<string | undefined>();

  const handleConnect = useCallback(async () => {
    setAuthorizeState("connecting");
    setAuthorizeError(undefined);
    try {
      const { url } = await authorizeMutate(undefined as never);
      const result = await popup.start(url);
      setAuthorizeState("authorized");
      workflow.setAuthorized({
        connectorInstanceId: result.connectorInstanceId,
        accountInfo: result.accountInfo,
      });
      connectorInstanceIdRef.current = result.connectorInstanceId;
    } catch (err) {
      setAuthorizeState("error");
      setAuthorizeError(
        err instanceof Error ? err.message : "Authorization failed"
      );
    }
  }, [authorizeMutate, popup, workflow]);

  // ── Select-sheet step: the Google Picker ───────────────────────────
  //
  // There is no search here any more (#408). Under `drive.file` the app
  // cannot list a user's spreadsheets — access is granted one file at a
  // time, through Google's own Picker, which carries its own search.

  const handlePicked = useCallback(
    (sheet: PickedSheet) => {
      // The Picker already knows the name; showing it immediately means the
      // selection is visible while the workbook is still being fetched.
      setPickedLabel(sheet.name);
      void workflow.selectSpreadsheet(sheet.spreadsheetId);
    },
    [workflow]
  );

  // Runtime connector config (#580) — client id / picker key / project number
  // now arrive from the API at runtime, not baked into the bundle at build.
  const connectorConfigQuery = sdk.connectorConfig.get();

  const picker = usePickerSelection({
    linkedEmail: workflow.accountInfo?.identity ?? null,
    onPicked: handlePicked,
    googleConfig: connectorConfigQuery.data?.google ?? null,
  });

  // ── Column definitions for binding labels (shared with file-upload) ─

  const {
    regionsWithResolvedLabels,
    columnDefinitionSearch,
    resolveColumnDefinitionType,
    resolveColumnDefinitionDescription,
    resolveColumnLabel,
    resolveReferenceOptions,
    resolveReferenceFieldOptions,
  } = useBindingEditorResolvers(workflow.regions);

  const entityOptions = useMemo(
    () =>
      mergeStagedEntityOptions(
        entityOptionsFromWorkbook(workflow.workbook, sheetKeyContext),
        stagedEntities
      ),
    [workflow.workbook, sheetKeyContext, stagedEntities]
  );

  useEffect(() => {
    entityOptionsRef.current = entityOptions;
  }, [entityOptions]);

  // ── Render ─────────────────────────────────────────────────────────

  const resolvedActiveSheetId =
    workflow.activeSheetId ?? workflow.workbook?.sheets[0]?.id ?? "";

  return (
    <Modal
      open={open}
      onClose={requestClose}
      title="Connect Google Sheets"
      defaultMaximized
      maximizable
      // #789: nothing dismisses the wizard while its plan commits.
      pending={workflow.isCommitting}
      // Google's picker renders its own dialog outside this Modal's DOM, so
      // MUI's focus trap treats it as "outside" and pulls focus back on every
      // interaction — the picker appears but cannot be typed into. Relaxed
      // only while the picker is open.
      disableEnforceFocus={picker.pickerLoading}
    >
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        <Stepper
          steps={GOOGLE_SHEETS_WORKFLOW_STEPS}
          activeStep={workflow.step}
        >
          <StepPanel index={0} activeStep={workflow.step}>
            <OAuthAuthorizeStep
              state={authorizeState}
              accountIdentity={workflow.accountInfo?.identity ?? null}
              error={authorizeError}
              onConnect={() => {
                void handleConnect();
              }}
              providerLabel="Google Sheets"
              providerIcon={<GoogleIcon />}
              scopesDescription="Authorize Portals AI to see your name and email, and to open only the spreadsheets you choose in the next step. We cannot see anything else in your Drive."
            />
          </StepPanel>

          <StepPanel index={1} activeStep={workflow.step}>
            <SelectSheetStep
              value={workflow.spreadsheetId}
              valueLabel={pickedLabel}
              onOpenPicker={picker.openPicker}
              pickerLoading={picker.pickerLoading}
              loading={workflow.isLoadingSheet}
              pickerUnavailable={picker.pickerUnavailable}
              accountMismatch={picker.accountMismatch}
              serverError={workflow.serverError}
            />
          </StepPanel>

          <StepPanel index={2} activeStep={workflow.step}>
            {workflow.workbook ? (
              <GoogleSheetsRegionDrawingStep
                workbook={workflow.workbook}
                regions={regionsWithResolvedLabels}
                activeSheetId={resolvedActiveSheetId}
                onActiveSheetChange={workflow.onActiveSheetChange}
                selectedRegionId={workflow.selectedRegionId}
                onSelectRegion={workflow.onSelectRegion}
                onRegionDraft={workflow.onRegionDraft}
                onRegionUpdate={workflow.onRegionUpdate}
                onRegionResize={(regionId, nextBounds) =>
                  workflow.onRegionUpdate(regionId, { bounds: nextBounds })
                }
                onRegionDelete={workflow.onRegionDelete}
                entityOptions={entityOptions}
                onCreateEntity={handleCreateEntity}
                validateEntityKey={validateEntityKey}
                onInterpret={() => {
                  void workflow.onInterpret();
                }}
                onSkipToReview={
                  workflow.plan ? workflow.onSkipToReview : undefined
                }
                isInterpreting={workflow.isInterpreting}
                serverError={workflow.serverError}
                loadSlice={loadSlice}
              />
            ) : (
              <Box sx={{ p: 3 }}>
                <Typography color="text.secondary">
                  Loading your spreadsheet…
                </Typography>
              </Box>
            )}
          </StepPanel>

          <StepPanel index={3} activeStep={workflow.step}>
            <GoogleSheetsReviewStep
              regions={regionsWithResolvedLabels}
              overallConfidence={workflow.overallConfidence}
              attribution={modelAttributionLabels(
                workflow.interpretModels,
                "Suggested by"
              )}
              onJumpToRegion={workflow.onJumpToRegion}
              onEditBinding={(regionId) => workflow.onJumpToRegion(regionId)}
              onUpdateBinding={workflow.onUpdateBinding}
              onToggleBindingExcluded={workflow.onToggleBindingExcluded}
              columnDefinitionSearch={columnDefinitionSearch}
              resolveReferenceOptions={resolveReferenceOptions}
              resolveReferenceFieldOptions={resolveReferenceFieldOptions}
              resolveColumnDefinitionType={resolveColumnDefinitionType}
              resolveColumnDefinitionDescription={
                resolveColumnDefinitionDescription
              }
              resolveColumnLabel={resolveColumnLabel}
              resolveIdentityLocatorOptions={(region) =>
                resolveLocatorOptionsFor(workflow.workbook, region)
              }
              onIdentityUpdate={buildIdentityUpdater({
                workbook: workflow.workbook,
                regions: workflow.regions,
                onRegionUpdate: workflow.onRegionUpdate,
              })}
              onCommit={() => {
                void workflow.onCommit();
              }}
              onBack={workflow.goBack}
              isCommitting={workflow.isCommitting}
              serverError={workflow.serverError}
            />
          </StepPanel>
        </Stepper>

        {workflow.step === 0 && (
          <Stack direction="row" justifyContent="flex-start" sx={{ pt: 1 }}>
            <Button type="button" variant="text" onClick={requestClose}>
              Cancel
            </Button>
          </Stack>
        )}
        {workflow.step === 1 && (
          <Stack direction="row" justifyContent="flex-start" sx={{ pt: 1 }}>
            <Button type="button" variant="text" onClick={requestClose}>
              Cancel
            </Button>
          </Stack>
        )}
        {workflow.step === 2 && (
          <Stack direction="row" justifyContent="flex-start" sx={{ pt: 1 }}>
            <Button type="button" variant="text" onClick={workflow.goBack}>
              Back
            </Button>
          </Stack>
        )}
      </Stack>
      <DiscardImportDialogUI {...discardDialogProps} />
    </Modal>
  );
};
