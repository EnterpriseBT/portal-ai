/**
 * The GraphQL request of an API connector endpoint (#1164): a query and
 * its variables as JSON. Rendered by `ApiEndpointFormUI` in place of the
 * body template when the method is GraphQL. Pure UI: the endpoint form owns
 * the draft, touched state and errors.
 */

import React from "react";

import TextField from "@mui/material/TextField";
import { Stack } from "@portalai/core/ui";

import { blurUnlessDialogControl } from "../../utils/dialog-blur.util";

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
          "Sent as written. With Relay pagination, the cursor variable is set for you."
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
        multiline
        minRows={3}
        fullWidth
        error={variablesInvalid}
        helperText={
          (variablesTouched && variablesError) ||
          'Optional. Use "{{cursor}}" or "{{pageNumber}}" as a whole value to page by hand.'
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
    </Stack>
  );
};
