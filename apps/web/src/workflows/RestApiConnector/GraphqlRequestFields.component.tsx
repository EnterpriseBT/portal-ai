/**
 * The GraphQL request of an API connector endpoint (#1164): a query and
 * its variables as JSON. Rendered by `ApiEndpointFormUI` in place of the
 * body template when the method is GraphQL. Pure UI: the endpoint form owns
 * the draft, touched state and errors.
 */

import React, { useLayoutEffect, useRef } from "react";

import TextField from "@mui/material/TextField";
import { Stack } from "@portalai/core/ui";

import { blurUnlessDialogControl } from "../../utils/dialog-blur.util";
import { TemplatePlaceholderChipsUI } from "./TemplatePlaceholderChips.component";
import {
  TEMPLATE_PLACEHOLDERS,
  insertJsonPlaceholder,
  type TemplatePlaceholder,
} from "./utils/template-insert.util";

export interface GraphqlRequestFieldsUIProps {
  query: string;
  /** Variables as JSON text; blank sends none. */
  variables: string;
  onQueryChange: (value: string) => void;
  onVariablesChange: (value: string) => void;
  onQueryBlur: () => void;
  onVariablesBlur: () => void;
  /** Shown once the field is touched, as the form's other fields are. */
  queryError?: string;
  variablesError?: string;
  queryTouched?: boolean;
  variablesTouched?: boolean;
}

export const GraphqlRequestFieldsUI: React.FC<GraphqlRequestFieldsUIProps> = ({
  query,
  variables,
  onQueryChange,
  onVariablesChange,
  onQueryBlur,
  onVariablesBlur,
  queryError,
  variablesError,
  queryTouched = false,
  variablesTouched = false,
}) => {
  const queryInvalid = queryTouched && !!queryError;
  const variablesInvalid = variablesTouched && !!variablesError;

  // #1164: a placeholder chip inserts at the Variables caret. Until the
  // field has had focus its caret means nothing, so the chip appends.
  const variablesRef = useRef<HTMLTextAreaElement | null>(null);
  const variablesHadFocus = useRef(false);
  const pendingCaret = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = variablesRef.current;
    if (pendingCaret.current === null || !el) return;
    el.focus();
    el.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [variables]);

  const insertPlaceholder = (name: TemplatePlaceholder) => {
    const el = variablesRef.current;
    const start =
      el && variablesHadFocus.current ? el.selectionStart : variables.length;
    const end =
      el && variablesHadFocus.current ? el.selectionEnd : variables.length;
    const next = insertJsonPlaceholder(variables, start, end, name);
    pendingCaret.current = next.caret;
    onVariablesChange(next.text);
  };

  return (
    <Stack spacing={2} data-testid="graphql-request-fields">
      <TextField
        label="Query"
        value={query}
        placeholder={
          'query($after: String) {\n  repository(owner: "…", name: "…") {\n    issues(first: 50, after: $after) {\n      nodes { id title }\n      pageInfo { hasNextPage endCursor }\n    }\n  }\n}'
        }
        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
          onQueryChange(e.target.value)
        }
        onBlur={blurUnlessDialogControl(onQueryBlur)}
        multiline
        minRows={6}
        fullWidth
        required
        error={queryInvalid}
        helperText={
          (queryTouched && queryError) ||
          "Sent as written: placeholders go in Variables, never in the query."
        }
        slotProps={{
          htmlInput: {
            "aria-invalid": queryInvalid,
            spellCheck: false,
            style: { fontFamily: "monospace", fontSize: 13 },
          },
          inputLabel: { shrink: true },
        }}
      />
      <TextField
        label="Variables (JSON)"
        value={variables}
        placeholder={'{ "first": 50 }'}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
          onVariablesChange(e.target.value)
        }
        onBlur={blurUnlessDialogControl(onVariablesBlur)}
        onFocus={() => {
          variablesHadFocus.current = true;
        }}
        inputRef={variablesRef}
        multiline
        minRows={3}
        fullWidth
        error={variablesInvalid}
        helperText={
          (variablesTouched && variablesError) ||
          "Optional. A placeholder is replaced by a typed value on each page. With Relay, the cursor variable is set for you."
        }
        slotProps={{
          htmlInput: {
            "aria-invalid": variablesInvalid,
            spellCheck: false,
            style: { fontFamily: "monospace", fontSize: 13 },
          },
          inputLabel: { shrink: true },
        }}
      />
      <TemplatePlaceholderChipsUI
        placeholders={TEMPLATE_PLACEHOLDERS}
        onInsert={insertPlaceholder}
      />
    </Stack>
  );
};
