/**
 * The GraphQL request of an API connector endpoint (#1164): a query and
 * its variables as JSON. Rendered by `ApiEndpointFormUI` in place of the
 * body template when the method is GraphQL. Pure UI: the endpoint form owns
 * the draft, touched state and errors.
 */

import React from "react";

import { Box } from "@portalai/core/ui";

import { CodeFieldUI } from "../../components/CodeField.component";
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

/** The chips run in a row under a field, in a column beside it. */
const CHIP_DIRECTION = { xs: "row", sm: "column" } as const;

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
    // One grid for both fields (the theme's [data-field-pairs]), so they
    // share a width and their chips a column beside them, making each
    // pairing plain. Below `sm` it's one column, chips in a row under each.
    <Box data-field-pairs data-testid="graphql-request-fields">
      {/* #1164: highlighted like an editor; #1220: Format. */}
      <CodeFieldUI
        copyable
        label="Query"
        language="graphql"
        minRows={6}
        value={query}
        placeholder={
          'query($after: String) {\n  repository(owner: "…", name: "…") {\n    issues(first: 50, after: $after) {\n      nodes { id title }\n      pageInfo { hasNextPage endCursor }\n    }\n  }\n}'
        }
        onChange={onQueryChange}
        onBlur={blurUnlessDialogControl(onQueryBlur)}
        onFocus={queryInsert.onFocus}
        inputRef={queryInsert.inputRef}
        required
        error={queryInvalid}
        helperText={
          (queryTouched && queryError) ||
          "Sent as written. Pass values that change per page as $variables (e.g. after: $after) and set them in Variables below."
        }
      />
      <InsertTokenChipsUI
        tokens={QUERY_VARIABLE_TOKENS}
        groupLabel="Insert a variable"
        onInsert={queryInsert.insertToken}
        direction={CHIP_DIRECTION}
      />
      <CodeFieldUI
        copyable
        label="Variables (JSON)"
        language="json"
        minRows={3}
        value={variables}
        placeholder={'{ "first": 50 }'}
        onChange={onVariablesChange}
        onBlur={blurUnlessDialogControl(onVariablesBlur)}
        onFocus={variablesInsert.onFocus}
        inputRef={variablesInsert.inputRef}
        error={variablesInvalid}
        helperText={
          (variablesTouched && variablesError) ||
          "Optional. A placeholder is replaced by a typed value on each page. With Relay, the cursor variable is set for you."
        }
      />
      <InsertTokenChipsUI
        tokens={PLACEHOLDER_TOKENS}
        groupLabel="Insert a placeholder"
        onInsert={variablesInsert.insertToken}
        direction={CHIP_DIRECTION}
      />
    </Box>
  );
};
