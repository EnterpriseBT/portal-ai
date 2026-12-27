import React, { useState } from "react";
import {
  Box,
  Chip,
  Collapse,
  IconButton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ReplayIcon from "@mui/icons-material/Replay";
import {
  ALLOW,
  GatedButton,
  VisuallyHidden,
  type ActionGate,
} from "@portalai/core/ui";

import { retryFailedMessage } from "../utils/bulk-failures-retry.util";
import { usePortalSessionSend } from "../utils/portal-session-send.context";

/** Failure codes a retry with the same inputs can't clear (#1441). */
const UNRETRYABLE_CODES = new Set(["BULK_TRANSFORM_KEY_INVALID"]);

// ── Types ──────────────────────────────────────────────────────────────

export interface BulkFailure {
  sourceKey: string;
  error: {
    code?: string;
    message?: string;
    recommendation?: string;
    details?: Record<string, unknown>;
  };
}

export interface BulkFailuresTableBlockContent {
  jobId: string;
  failures: BulkFailure[];
  /** The source column the keys are values of (#1418); absent on older blocks. */
  sourceKeyColumn?: string;
}

// ── UI (pure) ──────────────────────────────────────────────────────────

export interface BulkFailuresTableBlockUIProps {
  content: BulkFailuresTableBlockContent;
  onRetryFailedOnly: (sourceKeys: string[]) => void;
  /** How Retry failed only renders (#1421): disabled with a reason while a
   *  send, an answer or a lock is in the way; hidden once the retry is sent
   *  or where nothing can send. Omitted = allow. */
  retryGate?: ActionGate;
}

interface RowExpand {
  [key: string]: boolean;
}

export const BulkFailuresTableBlockUI: React.FC<
  BulkFailuresTableBlockUIProps
> = ({ content, onRetryFailedOnly, retryGate = ALLOW }) => {
  const [page, setPage] = useState(0);
  const [perPage, setPerPage] = useState(10);
  const [expanded, setExpanded] = useState<RowExpand>({});
  const baseId = React.useId();

  const slice = content.failures.slice(
    page * perPage,
    page * perPage + perPage
  );

  // #1443: a record with no key can't be scoped by key, and isn't retried
  // until it has one, so Retry leaves blank keys out. #1441: a key a number
  // column can't compare fails the same way again, so Retry leaves out keys
  // whose only failures are that.
  const failedKeys = [
    ...new Set(
      content.failures
        .filter((f) => !UNRETRYABLE_CODES.has(f.error.code ?? ""))
        .map((f) => f.sourceKey)
        .filter((k) => k.trim() !== "")
    ),
  ];

  return (
    <Box
      data-testid="bulk-failures-table-block"
      sx={{
        p: 2,
        border: "1px solid",
        borderColor: "divider",
        borderRadius: 1,
        maxWidth: 720,
      }}
    >
      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="center"
        sx={{ mb: 1 }}
      >
        <Stack direction="row" spacing={1} alignItems="center">
          <Typography variant="subtitle2">Per-record failures</Typography>
          <Chip
            size="small"
            label={`${content.failures.length} failed`}
            color="error"
          />
        </Stack>
        <GatedButton
          size="small"
          startIcon={<ReplayIcon />}
          gate={failedKeys.length === 0 ? { kind: "hide" } : retryGate}
          onClick={() => onRetryFailedOnly(failedKeys)}
          variant="outlined"
        >
          Retry failed only
        </GatedButton>
      </Stack>

      <TableContainer>
        <Table size="small" aria-label="Failed records">
          <TableHead>
            <TableRow>
              {/* #794: the toggle column's header has a name. */}
              <TableCell>
                <VisuallyHidden>Details</VisuallyHidden>
              </TableCell>
              <TableCell>sourceKey</TableCell>
              <TableCell>code</TableCell>
              <TableCell>message</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {slice.map((f, i) => {
              const idx = page * perPage + i;
              const isOpen = !!expanded[idx];
              return (
                <React.Fragment key={`${f.sourceKey}-${idx}`}>
                  <TableRow hover>
                    <TableCell sx={{ width: 32 }}>
                      <IconButton
                        size="small"
                        // #794: a stable name; the state is aria-expanded.
                        aria-label={
                          f.sourceKey.trim() === ""
                            ? `Details for failure ${idx + 1} (no key)`
                            : `Details for ${f.sourceKey}`
                        }
                        aria-expanded={isOpen}
                        aria-controls={
                          isOpen ? `${baseId}-details-${idx}` : undefined
                        }
                        onClick={() =>
                          setExpanded((prev) => ({
                            ...prev,
                            [idx]: !prev[idx],
                          }))
                        }
                      >
                        {isOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                      </IconButton>
                    </TableCell>
                    <TableCell>
                      <Typography
                        variant="caption"
                        sx={{ fontFamily: "monospace" }}
                      >
                        {f.sourceKey}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Chip
                        size="small"
                        label={f.error.code ?? "ERROR"}
                        variant="outlined"
                      />
                    </TableCell>
                    <TableCell>{f.error.message ?? "—"}</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell
                      colSpan={4}
                      sx={{ p: 0, borderBottom: isOpen ? undefined : "none" }}
                    >
                      <Collapse in={isOpen} unmountOnExit>
                        <Box sx={{ p: 1.5 }} id={`${baseId}-details-${idx}`}>
                          {f.error.recommendation && (
                            <Typography variant="body2" sx={{ mb: 1 }}>
                              <strong>Recommendation:</strong>{" "}
                              {f.error.recommendation}
                            </Typography>
                          )}
                          {f.error.details && (
                            <pre
                              style={{
                                fontSize: 12,
                                margin: 0,
                                whiteSpace: "pre-wrap",
                              }}
                            >
                              {JSON.stringify(f.error.details, null, 2)}
                            </pre>
                          )}
                        </Box>
                      </Collapse>
                    </TableCell>
                  </TableRow>
                </React.Fragment>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>

      <TablePagination
        component="div"
        count={content.failures.length}
        page={page}
        onPageChange={(_, p) => setPage(p)}
        rowsPerPage={perPage}
        rowsPerPageOptions={[10, 25, 50]}
        onRowsPerPageChange={(e) => {
          setPerPage(parseInt(e.target.value, 10));
          setPage(0);
        }}
      />
    </Box>
  );
};

// ── Container ──────────────────────────────────────────────────────────

export interface BulkFailuresTableBlockProps {
  content: BulkFailuresTableBlockContent;
}

export const BulkFailuresTableBlock: React.FC<BulkFailuresTableBlockProps> = ({
  content,
}) => {
  // Retry is chat-driven (#85 Phase 4 spec § Retry-failed-only): a user
  // message naming the failed source keys, which the agent reads and
  // re-dispatches transform_entity_records scoped to those keys. #1421: it
  // goes through the portal session's own send, so its turn runs and a
  // refusal is reported exactly as for a typed message.
  const session = usePortalSessionSend();
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");

  const handleRetry = async (failedKeys: string[]) => {
    if (!session || failedKeys.length === 0 || state !== "idle") return;
    if (session.lockReason || session.isStreaming) return;
    setState("sending");
    const sent = await session.send(retryFailedMessage(content, failedKeys));
    // A refused send was reported by the session; the user can try again.
    setState(sent ? "sent" : "idle");
  };

  return (
    <BulkFailuresTableBlockUI
      content={content}
      onRetryFailedOnly={handleRetry}
      retryGate={retryGateFor(session, state)}
    />
  );
};

function retryGateFor(
  session: ReturnType<typeof usePortalSessionSend>,
  state: "idle" | "sending" | "sent"
): ActionGate {
  // Nothing can send outside a portal session, and a sent retry is now a
  // message in the transcript: offering it again would retry the same keys.
  if (!session || state === "sent") return { kind: "hide" };
  if (state === "sending") return { kind: "disable", reason: "Retrying…" };
  if (session.lockReason)
    return { kind: "disable", reason: session.lockReason };
  if (session.isStreaming)
    return {
      kind: "disable",
      reason: "Wait for the current answer to finish.",
    };
  return ALLOW;
}
