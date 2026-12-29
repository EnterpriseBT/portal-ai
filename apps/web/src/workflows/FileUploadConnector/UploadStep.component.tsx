import React, { useCallback, useRef, useState } from "react";

import ButtonBase from "@mui/material/ButtonBase";

import {
  Box,
  Stack,
  Typography,
  Progress,
  Button,
  IconButton,
  IconName,
} from "@portalai/core/ui";

import { FormAlert } from "../../components/FormAlert.component";
import type { ServerError } from "../../utils/api.util";
import type { FileUploadProgress } from "./utils/file-upload-workflow.util";
import {
  MAX_UPLOAD_FILE_SIZE_LABEL,
  SPREADSHEET_FILE_EXTENSIONS,
} from "./utils/file-upload-fixtures.util";
import type { UploadPhase } from "./utils/file-upload-fixtures.util";
import { SampleFiles } from "./SampleFiles.component";

export interface UploadStepUIProps {
  files: File[];
  onFilesChange: (files: File[]) => void;
  /** #1458: takes a file off the list, e.g. one the parse refused. */
  onRemoveFile?: (fileName: string) => void;
  uploadPhase: UploadPhase;
  fileProgress: Map<string, FileUploadProgress>;
  overallUploadPercent: number;
  /**
   * Parse-job progress (0–100), surfaced while
   * `uploadPhase === "parsing"`. Without this, large uploads showed
   * a 100% bar hanging while the parse worker spun up — the user
   * read it as "stuck."
   */
  parsePercent: number;
  serverError: ServerError | null;
  errors?: { files?: string };
  onRetry?: () => void;
}

const ACCEPT_ATTRIBUTE = SPREADSHEET_FILE_EXTENSIONS.join(",");

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function mergeUnique(existing: File[], incoming: File[]): File[] {
  const merged = [...existing];
  const seen = new Set(existing.map((f) => f.name));
  for (const file of incoming) {
    if (seen.has(file.name)) continue;
    seen.add(file.name);
    merged.push(file);
  }
  return merged;
}

export const UploadStep: React.FC<UploadStepUIProps> = ({
  files,
  onFilesChange,
  onRemoveFile,
  uploadPhase,
  fileProgress,
  overallUploadPercent,
  parsePercent,
  serverError,
  errors,
  onRetry,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);

  const isBusy = uploadPhase === "uploading" || uploadPhase === "parsing";
  const hasFieldError = Boolean(errors?.files);

  const handleIncoming = useCallback(
    (list: FileList | null) => {
      if (!list || list.length === 0) return;
      const merged = mergeUnique(files, Array.from(list));
      if (merged.length === files.length) return;
      onFilesChange(merged);
    },
    [files, onFilesChange]
  );

  const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    handleIncoming(event.target.files);
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleDrop = (event: React.DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (isBusy) return;
    handleIncoming(event.dataTransfer.files);
  };

  const handleDragOver = (event: React.DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!isBusy) setDragActive(true);
  };

  const handleDragLeave = () => setDragActive(false);

  const handleClick = () => {
    if (isBusy) return;
    inputRef.current?.click();
  };

  const borderColor = hasFieldError
    ? "error.main"
    : dragActive
      ? "primary.main"
      : "divider";

  return (
    <Stack spacing={2}>
      <Typography variant="body1">
        Select one or more spreadsheets to upload.
      </Typography>

      <SampleFiles />

      {/* A real button (#795): Enter and Space open the chooser, and its
          name is its visible text; the formats and any error describe it. */}
      {/* The drop target wraps the button: a disabled ButtonBase takes no
          pointer events, and a drop the page doesn't prevent opens the
          file in the tab, leaving the app (#795). */}
      <Box
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
      >
        <ButtonBase
          data-testid="dropzone"
          onClick={handleClick}
          disabled={isBusy}
          aria-labelledby="upload-step-dropzone-label"
          aria-describedby={[
            "upload-step-dropzone-hint",
            hasFieldError ? "upload-step-files-error" : null,
          ]
            .filter(Boolean)
            .join(" ")}
          sx={{
            display: "block",
            width: "100%",
            border: 2,
            borderStyle: "dashed",
            borderColor,
            borderRadius: 1,
            p: 3,
            textAlign: "center",
            cursor: isBusy ? "default" : "pointer",
            opacity: isBusy ? 0.5 : 1,
            bgcolor: dragActive ? "action.hover" : "transparent",
            transition: "all 0.2s ease",
          }}
        >
          <Typography
            id="upload-step-dropzone-label"
            component="span"
            variant="body2"
            color="text.secondary"
            display="block"
          >
            Choose files or drop them here
          </Typography>
          <Box component="span" id="upload-step-dropzone-hint" display="block">
            <Typography
              component="span"
              variant="caption"
              color="text.secondary"
              display="block"
            >
              Accepted formats: {SPREADSHEET_FILE_EXTENSIONS.join(", ")}
            </Typography>
            <Typography
              component="span"
              variant="caption"
              color="text.secondary"
              display="block"
            >
              Maximum file size: {MAX_UPLOAD_FILE_SIZE_LABEL}
            </Typography>
          </Box>
        </ButtonBase>
      </Box>

      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        multiple
        onChange={handleInputChange}
        disabled={isBusy}
        aria-invalid={hasFieldError ? true : undefined}
        aria-describedby={hasFieldError ? "upload-step-files-error" : undefined}
        data-testid="file-input"
        style={{ display: "none" }}
      />

      {hasFieldError && (
        <Typography
          id="upload-step-files-error"
          variant="caption"
          color="error"
        >
          {errors?.files}
        </Typography>
      )}

      {serverError && <FormAlert serverError={serverError} />}

      {files.length > 0 && (
        <Stack spacing={1}>
          {files.map((file) => {
            const progress = fileProgress.get(file.name);
            return (
              <Box key={file.name}>
                <Stack
                  direction="row"
                  justifyContent="space-between"
                  alignItems="center"
                  sx={{ mb: 0.5 }}
                >
                  <Typography variant="body2" noWrap sx={{ flex: 1 }}>
                    {file.name}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {formatBytes(progress?.loaded ?? 0)} /{" "}
                    {formatBytes(file.size)}
                  </Typography>
                  {/* #1458: once a parse succeeds, the workbook and its
                      regions use every listed file's sheets, so Remove
                      isn't offered. */}
                  {onRemoveFile && uploadPhase !== "parsed" && (
                    <IconButton
                      type="button"
                      size="small"
                      icon={IconName.Close}
                      onClick={() => onRemoveFile(file.name)}
                      disabled={isBusy}
                      aria-label={`Remove ${file.name}`}
                    />
                  )}
                </Stack>
                <Progress
                  value={progress?.percent ?? 0}
                  height={6}
                  animated={uploadPhase === "uploading"}
                />
              </Box>
            );
          })}
        </Stack>
      )}

      {(uploadPhase === "uploading" || uploadPhase === "parsing") && (
        <Box>
          <Typography variant="body2" sx={{ mb: 0.5 }}>
            {uploadPhase === "uploading"
              ? "Uploading..."
              : "Parsing spreadsheet..."}
          </Typography>
          <Progress
            value={
              uploadPhase === "parsing" ? parsePercent : overallUploadPercent
            }
            height={8}
            animated
          />
        </Box>
      )}

      {uploadPhase === "error" && onRetry && (
        <Stack direction="row" justifyContent="flex-end">
          <Button variant="outlined" onClick={onRetry}>
            Retry
          </Button>
        </Stack>
      )}
    </Stack>
  );
};
