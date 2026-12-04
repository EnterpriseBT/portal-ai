/**
 * The GraphQL request of an API connector endpoint (#1164): a query and
 * its variables as JSON. Rendered by `ApiEndpointFormUI` in place of the
 * body template when the method is GraphQL. Pure UI: the endpoint form owns
 * the draft, touched state and errors.
 */

import React from "react";

import TextField from "@mui/material/TextField";
import { Stack } from "@portalai/core/ui";

import { CodeInputUI } from "../../components/CodeInput.component";
import { blurUnlessDialogControl } from "../../utils/dialog-blur.util";
import { InsertTokenChipsUI } from "./InsertTokenChips.component";
import {
  PLACEHOLDER_TOKENS,
  QUERY_VARIABLE_TOKENS,
  insertAtCaret,
  insertJsonPlaceholder,
} from "./utils/template-insert.util";
import { useCaretInsert } from "./utils/use-caret-insert.util";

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

  // #1164: the chips insert at each field's caret.
  const queryInsert = useCaretInsert(query, onQueryChange, insertAtCaret);
  const variablesInsert = useCaretInsert(
    variables,
    onVariablesChange,
    insertJsonPlaceholder
  );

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
        onFocus={queryInsert.onFocus}
        inputRef={queryInsert.inputRef}
        multiline
        fullWidth
        required
        error={queryInvalid}
        helperText={
          (queryTouched && queryError) ||
          "Sent as written. Pass values that change per page as $variables (e.g. after: $after) and set them in Variables below."
        }
        slotProps={{
          // #1164: rendered highlighted, like an editor.
          input: { inputComponent: CodeInputUI as never },
          htmlInput: {
            "aria-invalid": queryInvalid,
            language: "graphql",
            minRows: 6,
          },
          inputLabel: { shrink: true },
        }}
      />
      <InsertTokenChipsUI
        tokens={QUERY_VARIABLE_TOKENS}
        groupLabel="Insert a variable"
        onInsert={queryInsert.insertToken}
      />
      <TextField
        label="Variables (JSON)"
        value={variables}
        placeholder={'{ "first": 50 }'}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
          onVariablesChange(e.target.value)
        }
        onBlur={blurUnlessDialogControl(onVariablesBlur)}
        onFocus={variablesInsert.onFocus}
        inputRef={variablesInsert.inputRef}
        multiline
        fullWidth
        error={variablesInvalid}
        helperText={
          (variablesTouched && variablesError) ||
          "Optional. A placeholder is replaced by a typed value on each page. With Relay, the cursor variable is set for you."
        }
        slotProps={{
          // #1164: rendered highlighted, like an editor.
          input: { inputComponent: CodeInputUI as never },
          htmlInput: {
            "aria-invalid": variablesInvalid,
            language: "json",
            minRows: 3,
          },
          inputLabel: { shrink: true },
        }}
      />
      <InsertTokenChipsUI
        tokens={PLACEHOLDER_TOKENS}
        groupLabel="Insert a placeholder"
        onInsert={variablesInsert.insertToken}
      />
    </Stack>
  );
};
