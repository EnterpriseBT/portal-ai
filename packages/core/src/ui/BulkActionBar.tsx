import React from "react";

import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

import { ALLOW, type ActionGate } from "./ActionGate.js";
import { GatedButton } from "./GatedButton.js";
import { Icon, IconName } from "./Icon.js";
import { StatusMessage } from "./StatusMessage.js";

/** What the bar hands a render-function child (#1304). */
export interface BulkActionBarRenderProps {
  /** Rows selected; the matching total when `allMatching`. */
  count: number;
  allMatching: boolean;
  /** Clears the selection (the bar's `onClear`). */
  clear: () => void;
  /** An action passed through `run` is starting. */
  pending: boolean;
  /**
   * An action's gate, held at `disable` "Starting…" while any action is
   * starting. A `hide` stays hidden: a permission outranks the state.
   * Default `allow`.
   */
  gate: (gate?: ActionGate) => ActionGate;
  /**
   * Wraps an action's handler: while the promise it returns is in flight,
   * `pending` is true and every `gate` reads Starting…, and another `run`
   * does nothing. A failure releases them; reporting it is the caller's.
   */
  run: (action: () => unknown) => () => void;
}

export interface BulkActionBarProps {
  /** Rows selected; the matching total when `allMatching`. */
  count: number;
  /** Every row matching the list's filter is selected (#1304). */
  allMatching: boolean;
  onClear: () => void;
  /**
   * The actions, rendered between the count and Clear selection: any
   * controls, or a function given {@link BulkActionBarRenderProps}, so an
   * action can share the bar's pending gate and clear the selection.
   */
  children?:
    | React.ReactNode
    | ((bar: BulkActionBarRenderProps) => React.ReactNode);
}

const countFormat = new Intl.NumberFormat("en-US");

/** What the bar says about the selection, visibly and to a screen reader. */
export const bulkSelectionSummary = (
  count: number,
  allMatching: boolean
): string =>
  count === 0
    ? ""
    : allMatching
      ? `All ${countFormat.format(count)} selected`
      : `${countFormat.format(count)} selected`;

const STARTING: ActionGate = { kind: "disable", reason: "Starting…" };

/**
 * The bar over a table's selected rows (#1304): the count, the caller's
 * actions and Clear selection. The bar knows no actions: a page renders its
 * own, so a new one (Export selected) needs no change here. Mount it for the
 * table's lifetime: with nothing selected it renders only its live region, so
 * the first selection is announced.
 */
export const BulkActionBar: React.FC<BulkActionBarProps> = ({
  count,
  allMatching,
  onClear,
  children,
}) => {
  const [pending, setPending] = React.useState(false);
  // A ref as well as state, so a second activation in the same tick (before
  // the pending render) is refused too.
  const running = React.useRef(false);

  const run = React.useCallback(
    (action: () => unknown) => () => {
      if (running.current) return;
      running.current = true;
      setPending(true);
      void Promise.resolve()
        .then(action)
        .catch(() => undefined)
        .finally(() => {
          running.current = false;
          setPending(false);
        });
    },
    []
  );

  const gate = React.useCallback(
    (g: ActionGate = ALLOW): ActionGate =>
      pending && g.kind !== "hide" ? STARTING : g,
    [pending]
  );

  const summary = bulkSelectionSummary(count, allMatching);
  return (
    <>
      <StatusMessage visuallyHidden message={summary} />
      {count > 0 && (
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 1,
            py: 1,
          }}
        >
          <Typography variant="body2" aria-hidden="true">
            {summary}
          </Typography>
          {typeof children === "function"
            ? children({
                count,
                allMatching,
                clear: onClear,
                pending,
                gate,
                run,
              })
            : children}
          <GatedButton
            size="small"
            variant="text"
            startIcon={<Icon name={IconName.Close} fontSize="small" />}
            onClick={onClear}
          >
            Clear selection
          </GatedButton>
        </Box>
      )}
    </>
  );
};

export default BulkActionBar;
