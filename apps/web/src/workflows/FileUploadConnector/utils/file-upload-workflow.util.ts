import { useCallback, useMemo, useState } from "react";

import type { StepConfig } from "@portalai/core/ui";
import type { LayoutPlan } from "@portalai/core/contracts";
import type { AiModelAttribution } from "@portalai/core/registries";
import { emptyUploadMessage } from "@portalai/core/utils";

import type {
  CellBounds,
  ColumnBindingDraft,
  RegionDraft,
  Workbook,
} from "../../../modules/RegionEditor";
import {
  toServerErrorFromUnknown,
  useSpreadsheetWorkflow,
} from "../../_shared/spreadsheet/use-spreadsheet-workflow.util";
import type { SpreadsheetWorkflowCallbacks } from "../../_shared/spreadsheet/use-spreadsheet-workflow.util";
import {
  MAX_UPLOAD_FILE_SIZE_BYTES,
  MAX_UPLOAD_FILE_SIZE_LABEL,
} from "./file-upload-fixtures.util";
import type {
  FileUploadWorkflowState,
  UploadPhase,
} from "./file-upload-fixtures.util";
import { useSingleFlight } from "../../../utils/use-single-flight.util";
import { ApiError } from "../../../utils/api.util";

/**
 * Per-file upload progress shape rendered by the UploadStep.
 */
export interface FileUploadProgress {
  fileName: string;
  loaded: number;
  total: number;
  percent: number;
}

/**
 * Progress event reported by the container's `parseFile` callback while the
 * streaming upload pipeline runs.
 */
export interface ParseFileProgressEvent {
  fileName: string;
  loaded: number;
  total: number;
}

export interface ParseFileOptions {
  /** Bytes-up-to-S3 progress, one event per XHR upload tick, per file. */
  onProgress?: (event: ParseFileProgressEvent) => void;
  /**
   * Called once the S3 PUT + confirm leg finishes and the parse job
   * is enqueued. Signals the UI to swap from the "uploading" bar
   * (which is now stuck at 100%) to the parse-phase bar — which
   * starts at 0% and ticks via `onParseProgress` below. Without
   * this, the user sees a 100% bar hanging while the parse worker
   * spins up on the largest uploads, which reads as "stuck."
   */
  onParsePhaseStart?: () => void;
  /**
   * Parse-job progress percent (0–100) — fed from the SSE stream's
   * active/pending events. Fires multiple times per parse run; the
   * UI is expected to render the latest value as a determinate
   * progress bar.
   */
  onParseProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export const FILE_UPLOAD_WORKFLOW_STEPS: StepConfig[] = [
  { label: "Upload", description: "Select a spreadsheet" },
  { label: "Draw regions", description: "Outline records on each sheet" },
  { label: "Review", description: "Confirm bindings and commit" },
];

export interface FileUploadWorkflowCallbacks {
  parseFile: (
    files: File[],
    options?: ParseFileOptions
  ) => Promise<{ workbook: Workbook; uploadSessionId: string }>;
  runInterpret: (regions: RegionDraft[]) => Promise<{
    regions: RegionDraft[];
    plan: LayoutPlan;
    overallConfidence: number;
    /** #1180: the interpret response's `models`; none when omitted. */
    models?: AiModelAttribution[];
  }>;
  runCommit: SpreadsheetWorkflowCallbacks["runCommit"];
  onCommitSuccess?: (connectorInstanceId: string) => void;
}

export interface UseFileUploadWorkflowReturn extends FileUploadWorkflowState {
  fileProgressMap: Map<string, FileUploadProgress>;
  /**
   * Field-level errors surfaced by the upload step (e.g. oversize files
   * rejected pre-flight). Cleared when a successful `addFiles` call
   * accepts new content.
   */
  uploadErrors: { files?: string };
  /** #1458: listed files the last upload refused as empty. */
  refusedFileNames: string[];

  addFiles: (files: File[]) => void;
  removeFile: (filename: string) => void;
  startParse: () => Promise<void>;
  onActiveSheetChange: (sheetId: string) => void;
  onSelectRegion: (regionId: string | null) => void;
  onRegionDraft: (draft: { sheetId: string; bounds: CellBounds }) => void;
  onRegionUpdate: (regionId: string, updates: Partial<RegionDraft>) => void;
  onRegionDelete: (regionId: string) => void;
  onJumpToRegion: (regionId: string) => void;
  onUpdateBinding: (
    regionId: string,
    sourceLocator: string,
    patch: Partial<ColumnBindingDraft>
  ) => void;
  onToggleBindingExcluded: (
    regionId: string,
    sourceLocator: string,
    excluded: boolean
  ) => void;
  onInterpret: () => Promise<void>;
  onSkipToReview: () => void;
  onCommit: () => Promise<void>;
  goBack: () => void;
  reset: () => void;
}

function mergeFilesByName(existing: File[], incoming: File[]): File[] {
  const seen = new Set(existing.map((f) => f.name));
  const merged = [...existing];
  for (const file of incoming) {
    if (seen.has(file.name)) continue;
    seen.add(file.name);
    merged.push(file);
  }
  return merged;
}

interface FileUploadStageState {
  files: File[];
  uploadPhase: UploadPhase;
  overallUploadPercent: number;
  /**
   * 0–100 progress of the post-upload parse job. Only meaningful while
   * `uploadPhase === "parsing"`. Reset to 0 when the parse phase begins
   * (the upload phase's bar is reused, but starting from a fresh 0
   * rather than the upload's stuck-at-100).
   */
  parsePercent: number;
  fileProgress: Record<string, FileUploadProgress>;
  uploadSessionId: string | null;
  uploadErrors: { files?: string };
  /**
   * #1458: the listed files the last upload's parse refused as empty. The
   * refusal stands until they're all taken off the list.
   */
  refusedFileNames: string[];
}

/**
 * The files an empty-file refusal names: its `details.fileNames`, never read
 * out of the message. Without them, every file sent counts as refused.
 */
function refusedAsEmpty(err: unknown, sent: File[]): string[] {
  if (!(err instanceof ApiError) || err.code !== "FILE_UPLOAD_PARSE_EMPTY") {
    return [];
  }
  const named = err.details?.fileNames;
  return Array.isArray(named) &&
    named.every((name): name is string => typeof name === "string")
    ? named
    : sent.map((f) => f.name);
}

const EMPTY_FILE_UPLOAD_STAGE: FileUploadStageState = {
  files: [],
  uploadPhase: "idle",
  overallUploadPercent: 0,
  parsePercent: 0,
  fileProgress: {},
  uploadSessionId: null,
  uploadErrors: {},
  refusedFileNames: [],
};

/**
 * File-upload workflow hook. Wraps the shared `useSpreadsheetWorkflow`
 * with the upload-specific pre-stage (file list, progress, parseFile).
 * Once parse succeeds the wrapper hands control to the shared core via
 * `core.setWorkbook(...)`.
 */
export function useFileUploadWorkflow(
  callbacks: FileUploadWorkflowCallbacks
): UseFileUploadWorkflowReturn {
  const core = useSpreadsheetWorkflow({
    runInterpret: callbacks.runInterpret,
    runCommit: callbacks.runCommit,
    onCommitSuccess: callbacks.onCommitSuccess,
  });
  const [stage, setStage] = useState<FileUploadStageState>(
    EMPTY_FILE_UPLOAD_STAGE
  );

  // Derive the legacy `step: 0 | 1 | 2` from the wrapper's stage + the
  // core's phase. step 0 = upload-stage active; step 1 = draw; step 2 = review.
  const step: 0 | 1 | 2 =
    core.phase === "review" ? 2 : core.phase === "draw" ? 1 : 0;

  // #1458: a failure that names no file (a corrupt file, the network, a
  // 500) stands only until the file list changes. A refusal naming files
  // stands until they're all removed.
  const failureNamesNoFile =
    stage.uploadPhase === "error" && stage.refusedFileNames.length === 0;

  const addFiles = useCallback(
    (next: File[]) => {
      const oversize = next.filter((f) => f.size > MAX_UPLOAD_FILE_SIZE_BYTES);
      // #1458: a zero-byte file has nothing to import.
      const empty = next.filter((f) => f.size === 0);
      const accepted = next.filter(
        (f) => f.size > 0 && f.size <= MAX_UPLOAD_FILE_SIZE_BYTES
      );
      setStage((prev) => {
        const nextErrors: { files?: string } = {};
        const sentences: string[] = [];
        if (oversize.length > 0) {
          const names = oversize.map((f) => `"${f.name}"`).join(", ");
          sentences.push(
            `${names} exceeds the ${MAX_UPLOAD_FILE_SIZE_LABEL} per-file upload limit.`
          );
        }
        if (empty.length > 0) {
          sentences.push(emptyUploadMessage(empty.map((f) => f.name)));
        }
        if (sentences.length > 0) nextErrors.files = sentences.join(" ");
        return {
          ...prev,
          files: mergeFilesByName(prev.files, accepted),
          uploadErrors: nextErrors,
          uploadPhase: failureNamesNoFile ? "idle" : prev.uploadPhase,
        };
      });
      if (failureNamesNoFile) core.setServerError(null);
    },
    [core, failureNamesNoFile]
  );

  // #1458: after a refused upload, the user takes the refused file off the
  // list and goes on in the same dialog. The refusal stands, and Upload is
  // unavailable, until every file it named is gone.
  const removeFile = useCallback(
    (filename: string) => {
      const stillRefused = stage.refusedFileNames.filter(
        (name) => name !== filename
      );
      const refusalCleared =
        failureNamesNoFile ||
        (stage.refusedFileNames.length > 0 && stillRefused.length === 0);
      setStage((prev) => ({
        ...prev,
        files: prev.files.filter((f) => f.name !== filename),
        fileProgress: Object.fromEntries(
          Object.entries(prev.fileProgress).filter(
            ([name]) => name !== filename
          )
        ),
        uploadErrors: {},
        refusedFileNames: stillRefused,
        uploadPhase:
          refusalCleared && prev.uploadPhase === "error"
            ? "idle"
            : prev.uploadPhase,
      }));
      if (refusalCleared) core.setServerError(null);
    },
    [core, failureNamesNoFile, stage.refusedFileNames]
  );

  const runStartParse = useCallback(async () => {
    const currentFiles = stage.files;
    if (currentFiles.length === 0) return;

    const token = core.claimRunToken();
    const seededProgress: Record<string, FileUploadProgress> = {};
    for (const f of currentFiles) {
      seededProgress[f.name] = {
        fileName: f.name,
        loaded: 0,
        total: f.size,
        percent: 0,
      };
    }
    setStage((prev) => ({
      ...prev,
      uploadPhase: "uploading",
      overallUploadPercent: 0,
      parsePercent: 0,
      fileProgress: seededProgress,
      refusedFileNames: [],
    }));
    core.setServerError(null);

    const handleParsePhaseStart = (): void => {
      if (token !== core.currentRunToken()) return;
      setStage((prev) => ({
        ...prev,
        uploadPhase: "parsing",
        parsePercent: 0,
      }));
    };
    const handleParseProgress = (percent: number): void => {
      if (token !== core.currentRunToken()) return;
      setStage((prev) => ({
        ...prev,
        parsePercent: Math.max(prev.parsePercent, percent),
      }));
    };

    const handleProgress = (event: ParseFileProgressEvent): void => {
      if (token !== core.currentRunToken()) return;
      setStage((prev) => {
        const next = { ...prev.fileProgress };
        const total = event.total > 0 ? event.total : 1;
        const percent = Math.min(
          100,
          Math.max(0, Math.round((event.loaded / total) * 100))
        );
        next[event.fileName] = {
          fileName: event.fileName,
          loaded: event.loaded,
          total: event.total,
          percent,
        };
        let totalLoaded = 0;
        let totalSize = 0;
        for (const p of Object.values(next)) {
          totalLoaded += p.loaded;
          totalSize += p.total;
        }
        const overallUploadPercent =
          totalSize > 0
            ? Math.min(
                100,
                Math.max(0, Math.round((totalLoaded / totalSize) * 100))
              )
            : 0;
        return {
          ...prev,
          fileProgress: next,
          overallUploadPercent,
        };
      });
    };

    try {
      const { workbook, uploadSessionId } = await callbacks.parseFile(
        currentFiles,
        {
          onProgress: handleProgress,
          onParsePhaseStart: handleParsePhaseStart,
          onParseProgress: handleParseProgress,
        }
      );
      if (token !== core.currentRunToken()) return;

      setStage((prev) => ({
        ...prev,
        uploadPhase: "parsed",
        overallUploadPercent: 100,
        parsePercent: 100,
        uploadSessionId,
      }));
      core.setWorkbook(workbook, uploadSessionId);
    } catch (err) {
      if (token !== core.currentRunToken()) return;
      const serverError = toServerErrorFromUnknown(err);
      setStage((prev) => ({
        ...prev,
        uploadPhase: "error",
        refusedFileNames: refusedAsEmpty(err, currentFiles),
      }));
      core.setServerError(serverError);
    }
  }, [callbacks, core, stage.files]);
  // #751: a double-click on Upload joins the running upload and parse.
  const [startParse, releaseStartParse] = useSingleFlight(runStartParse);

  const reset = useCallback(() => {
    core.reset();
    // #753: a superseded upload discards its result; the next one starts
    // fresh instead of joining it.
    releaseStartParse();
    setStage(EMPTY_FILE_UPLOAD_STAGE);
  }, [core, releaseStartParse]);

  const fileProgressMap = useMemo<Map<string, FileUploadProgress>>(
    () => new Map(Object.entries(stage.fileProgress)),
    [stage.fileProgress]
  );

  return {
    // SpreadsheetWorkflowState (mapped to FileUploadWorkflowState shape)
    step,
    workbook: core.workbook,
    regions: core.regions,
    selectedRegionId: core.selectedRegionId,
    activeSheetId: core.activeSheetId,
    serverError: core.serverError,
    isInterpreting: core.isInterpreting,
    isCommitting: core.isCommitting,
    commitProgress: core.commitProgress,
    plan: core.plan,
    overallConfidence: core.overallConfidence,
    interpretModels: core.interpretModels,
    // File-upload stage
    files: stage.files,
    uploadPhase: stage.uploadPhase,
    overallUploadPercent: stage.overallUploadPercent,
    parsePercent: stage.parsePercent,
    fileProgress: stage.fileProgress,
    uploadSessionId: stage.uploadSessionId,
    fileProgressMap,
    uploadErrors: stage.uploadErrors,
    refusedFileNames: stage.refusedFileNames,

    addFiles,
    removeFile,
    startParse,
    onActiveSheetChange: core.onActiveSheetChange,
    onSelectRegion: core.onSelectRegion,
    onRegionDraft: core.onRegionDraft,
    onRegionUpdate: core.onRegionUpdate,
    onRegionDelete: core.onRegionDelete,
    onJumpToRegion: core.onJumpToRegion,
    onUpdateBinding: core.onUpdateBinding,
    onToggleBindingExcluded: core.onToggleBindingExcluded,
    onInterpret: core.onInterpret,
    onSkipToReview: core.onSkipToReview,
    onCommit: core.onCommit,
    goBack: core.goBack,
    reset,
  };
}
