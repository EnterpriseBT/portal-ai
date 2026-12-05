/**
 * A field for writing code (#1220): highlighted like an editor
 * (`CodeInputUI`), with Format (an icon button and Shift+Alt+F) for the
 * languages that have a formatter, and an optional Copy. Every code field
 * renders through it. The two buttons float over the field's top-right
 * corner (the theme's `[data-code-field-actions]`), so they take no height
 * of their own; a first line is rarely long enough to run under them.
 *
 * It's a MUI `TextField`, so the label, helper text, `aria-invalid` and
 * `aria-describedby` work as for any field, and Tab leaves it as from any
 * textarea. Format replaces the text through the browser's editing path
 * (`replaceText`), so Ctrl/Cmd+Z undoes it. A format that can't run (the
 * code doesn't parse, it's too large, the formatter didn't load) changes
 * nothing and says why under the field; it isn't a validation error, so
 * the field's error state and helper text stay the caller's.
 *
 * Pure UI: the value, its validation and saving stay the caller's; the
 * format status is local UI state.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";

import IconButton from "@mui/material/IconButton";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import CheckIcon from "@mui/icons-material/Check";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import FormatAlignLeftIcon from "@mui/icons-material/FormatAlignLeft";
import { Button, StatusMessage } from "@portalai/core/ui";

import { CodeInputUI } from "./CodeInput.component";
import {
  formatCode,
  isFormattable,
  type FormatResult,
  type FormattableLanguage,
} from "../utils/code-format.util";
import type { CodeLanguage } from "../utils/code-highlight.util";
import { replaceText } from "../utils/replace-text.util";

export interface CodeFieldUIProps {
  value: string;
  onChange: (value: string) => void;
  language: CodeLanguage;
  /** The field's label; omit it when the caller labels the field another way. */
  label?: string;
  /** The textarea's accessible name when there's no label. */
  "aria-label"?: string;
  onBlur?: (event: React.FocusEvent<HTMLTextAreaElement>) => void;
  onFocus?: () => void;
  /** Merged with the field's own ref; the element is always a textarea. */
  inputRef?: React.Ref<HTMLTextAreaElement | HTMLInputElement>;
  /** The field's height in lines before its content grows it. */
  minRows?: number;
  placeholder?: string;
  required?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  /** Drives the field's error state and `aria-invalid`. */
  error?: boolean;
  helperText?: React.ReactNode;
  size?: "small" | "medium";
  /** Offer a Copy button beside Format. */
  copyable?: boolean;
  /** The formatter; tests and stories inject one. */
  format?: (
    language: FormattableLanguage,
    text: string
  ) => Promise<FormatResult>;
}

/** Shift+Alt+F, as in VS Code. Matched by key position: on a Mac, Option+Shift+F types "Ï". */
const isFormatShortcut = (e: React.KeyboardEvent) =>
  e.shiftKey && e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyF";

/**
 * The most lines a format replaces through the browser's editing path, so
 * Ctrl/Cmd+Z undoes it. Chrome's insertText slows with every line break it
 * inserts: ~150 ms at 200 lines, ~0.75 s at 860, a minute at 8,400. A larger
 * format sets the value directly (≈100 ms) and offers its own Undo instead.
 */
export const UNDOABLE_FORMAT_MAX_LINES = 200;

const LARGE_FORMAT_NOTE = "Formatted. Ctrl+Z can't undo a format this large.";

function lineCount(text: string): number {
  let lines = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
    lines += 1;
  }
  return lines;
}

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as React.MutableRefObject<T | null>).current = value;
}

export const CodeFieldUI: React.FC<CodeFieldUIProps> = ({
  value,
  onChange,
  language,
  label,
  "aria-label": ariaLabel,
  onBlur,
  onFocus,
  inputRef,
  minRows = 3,
  placeholder,
  required,
  readOnly = false,
  disabled = false,
  error = false,
  helperText,
  size,
  copyable = false,
  format = formatCode,
}) => {
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const live = useRef(true);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);
  /** The text before a format too large for browser undo, for Undo format. */
  const [undoSource, setUndoSource] = useState<string | null>(null);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const setRefs = useCallback(
    (el: HTMLTextAreaElement | null) => {
      fieldRef.current = el;
      assignRef(inputRef, el);
    },
    [inputRef]
  );

  const canFormat = isFormattable(language) && !readOnly && !disabled;

  // Set synchronously, so a second trigger before the next render (a
  // double press, the shortcut then the button) can't start another run.
  const running = useRef(false);

  const runFormat = async () => {
    if (!isFormattable(language) || running.current) return;
    running.current = true;
    setPending(true);
    setUndoSource(null);
    const source = value;
    let result: FormatResult;
    try {
      result = await format(language, source);
    } catch {
      result = { ok: false, reason: "Couldn't format. Try again." };
    } finally {
      running.current = false;
    }
    if (!live.current) return;
    setPending(false);
    if (!result.ok) {
      setStatus(result.reason);
      return;
    }
    // The first GraphQL or SQL format downloads its formatter, and typing
    // goes on meanwhile: laying out the old text over the new would lose
    // what was typed, so a stale result is dropped.
    const el = fieldRef.current;
    if ((el?.value ?? source) !== source) {
      setStatus("The text changed while formatting. Press Format again.");
      return;
    }
    setStatus(null);
    if (result.text === source) return;
    if (
      lineCount(result.text) <= UNDOABLE_FORMAT_MAX_LINES &&
      el &&
      replaceText(el, 0, source.length, result.text)
    ) {
      return;
    }
    onChange(result.text);
    // Past the limit (or where the browser refused the edit) undo can't
    // cover it, so the field offers its own.
    if (lineCount(result.text) > UNDOABLE_FORMAT_MAX_LINES) {
      setUndoSource(source);
    }
  };

  const handleUndoFormat = () => {
    if (undoSource === null) return;
    onChange(undoSource);
    setUndoSource(null);
    fieldRef.current?.focus();
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // No clipboard (an insecure context, or permission refused): the
      // text can still be selected and copied by hand.
      return;
    }
    if (!live.current) return;
    setCopied(true);
    setTimeout(() => {
      if (live.current) setCopied(false);
    }, 2000);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!canFormat || !isFormatShortcut(e)) return;
    e.preventDefault();
    void runFormat();
  };

  const formatLabel = pending ? "Formatting…" : "Format";
  const copyLabel = copied ? "Copied" : "Copy code";

  return (
    <div data-code-field>
      <TextField
        label={label}
        value={value}
        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
          setStatus(null);
          setUndoSource(null);
          onChange(e.target.value);
        }}
        onBlur={onBlur}
        onFocus={onFocus}
        onKeyDown={handleKeyDown}
        inputRef={setRefs}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        error={error}
        helperText={helperText}
        size={size}
        multiline
        fullWidth
        slotProps={{
          input: { inputComponent: CodeInputUI as never },
          htmlInput: {
            language,
            minRows,
            readOnly,
            "aria-invalid": error,
            "aria-label": ariaLabel,
          },
          inputLabel: label ? { shrink: true } : undefined,
        }}
      />
      {(canFormat || copyable) && (
        <div data-code-field-actions>
          {canFormat && (
            <Tooltip title={pending ? formatLabel : "Format (Shift+Alt+F)"}>
              <IconButton
                size="small"
                aria-label={formatLabel}
                aria-keyshortcuts="Shift+Alt+F"
                aria-disabled={pending || undefined}
                // Keep the field's focus and caret: Format edits it in place.
                onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
                onClick={() => void runFormat()}
              >
                <FormatAlignLeftIcon fontSize="inherit" />
              </IconButton>
            </Tooltip>
          )}
          {copyable && (
            <Tooltip title={copied ? "Copied" : "Copy"}>
              <IconButton
                size="small"
                aria-label={copyLabel}
                onClick={() => void handleCopy()}
              >
                {copied ? (
                  <CheckIcon fontSize="inherit" />
                ) : (
                  <ContentCopyIcon fontSize="inherit" />
                )}
              </IconButton>
            </Tooltip>
          )}
        </div>
      )}
      {canFormat && (
        <>
          {/* Takes room only while there's a reason to show. */}
          {status && (
            <Typography
              data-code-field-status
              variant="body2"
              color="warning.main"
              aria-hidden
            >
              {status}
            </Typography>
          )}
          {undoSource !== null && (
            <div data-code-field-status>
              <Typography
                component="span"
                variant="body2"
                color="text.secondary"
                aria-hidden
              >
                {LARGE_FORMAT_NOTE}
              </Typography>{" "}
              <Button
                type="button"
                variant="text"
                size="small"
                onClick={handleUndoFormat}
              >
                Undo format
              </Button>
            </div>
          )}
          {/* Mounted for the field's lifetime, so a new reason is announced. */}
          <StatusMessage
            visuallyHidden
            message={status ?? (undoSource !== null ? LARGE_FORMAT_NOTE : "")}
          />
        </>
      )}
    </div>
  );
};
