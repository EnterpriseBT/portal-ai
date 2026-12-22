import React from "react";

import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Link from "@mui/material/Link";
import Typography from "@mui/material/Typography";

import {
  isBulkMutationResult,
  type MutationRef,
  type MutationResultContentBlock,
} from "../contracts/portal.contract.js";

const OPERATION_LABELS: Record<
  string,
  { label: string; severity: "success" | "info" | "warning" }
> = {
  created: { label: "Created", severity: "success" },
  updated: { label: "Updated", severity: "info" },
  deleted: { label: "Deleted", severity: "warning" },
  // #1156: relationships and set replacement.
  attached: { label: "Attached", severity: "success" },
  detached: { label: "Detached", severity: "warning" },
  shared: { label: "Shared", severity: "success" },
  revoked: { label: "Revoked", severity: "warning" },
  assigned: { label: "Assigned", severity: "success" },
  unassigned: { label: "Unassigned", severity: "warning" },
  set: { label: "Set", severity: "success" },
};

/** How a relationship verb joins its subject to the target (#1156). */
const PREPOSITIONS: Record<string, string> = {
  attached: "to",
  detached: "from",
  shared: "with",
  revoked: "from",
  assigned: "to",
  unassigned: "from",
  set: "for",
};

function pluralize(entity: string): string {
  return entity.endsWith("s") ? entity : `${entity}s`;
}

function formatSummary(summary: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(summary)) {
    if (value == null || key === "cascaded") continue;
    if (Array.isArray(value)) {
      parts.push(`${key}: ${value.join(", ")}`);
    } else if (typeof value === "boolean") {
      if (value) parts.push(key);
    } else if (typeof value === "object") {
      // #1349: a field → value map, such as the values a write stored.
      const entries = Object.entries(value as Record<string, unknown>).map(
        ([k, v]) => `${k} = ${v == null ? "empty" : String(v)}`
      );
      if (entries.length) parts.push(`${key}: ${entries.join(", ")}`);
    } else {
      parts.push(`${key}: ${String(value)}`);
    }
  }
  return parts.join(" · ");
}

export interface MutationResultBlockProps {
  content: MutationResultContentBlock;
  /**
   * #1156: renders an item or target that has a page. Core can't import the
   * router, so the web passes its `RouterLink`; without one, everything is
   * plain text.
   */
  linkComponent?: React.ElementType;
  /** #1156: the page for a ref, or null when its type has none. */
  hrefFor?: (ref: MutationRef) => string | null;
}

const LIST_SX = { listStyle: "none", m: 0, p: 0 } as const;

export const MutationResultBlock: React.FC<MutationResultBlockProps> = ({
  content,
  linkComponent,
  hrefFor,
}) => {
  const config = OPERATION_LABELS[content.operation] ?? {
    label: content.operation,
    severity: "info" as const,
  };

  /** The page for a ref, when there's a link component to render it. */
  const pageFor = (ref?: MutationRef): string | null =>
    ref && linkComponent && hrefFor ? hrefFor(ref) : null;

  /** A label, linked when its ref has a page and a link component exists. */
  const renderName = (label: string, ref?: MutationRef) => {
    const href = pageFor(ref);
    if (!href || !linkComponent) return label;
    return (
      <Link component={linkComponent} href={href}>
        {label}
      </Link>
    );
  };

  /** "<entity> <label>", with only the label linked. */
  const renderNamed = (entity: string, label?: string, ref?: MutationRef) => {
    if (!label) return entity;
    const href = pageFor(ref);
    return href ? (
      <>
        {entity} {renderName(label, ref)}
      </>
    ) : (
      `${entity} ${label}`
    );
  };

  const isBulk = isBulkMutationResult(content);
  const subject = isBulk
    ? `${content.count} ${pluralize(content.entity)}`
    : renderNamed(content.entity, content.item.label, content.item.ref);
  const summary = isBulk ? undefined : content.item.summary;
  const summaryText = summary ? formatSummary(summary) : "";
  // Control-plane tools label their items; entity_management's bulk cards
  // carry none and keep their one-line form (#1156).
  const listedItems =
    isBulk && content.items.some((i) => i.label) ? content.items : [];
  const more = isBulk ? content.count - content.items.length : 0;
  const preposition = content.target
    ? PREPOSITIONS[content.operation]
    : undefined;

  return (
    <Alert
      severity={config.severity}
      variant="outlined"
      sx={{ py: 0.5, my: 0.5, "& .MuiAlert-message": { py: 0.25 } }}
    >
      <Typography variant="body2" component="span" sx={{ fontWeight: 600 }}>
        {config.label}
      </Typography>{" "}
      <Typography variant="body2" component="span">
        {subject}
      </Typography>
      {content.target && preposition && (
        <>
          {" "}
          <Typography variant="body2" component="span">
            {preposition}
          </Typography>{" "}
          <Typography variant="body2" component="span">
            {renderNamed(
              content.target.entity,
              content.target.label,
              content.target.ref
            )}
          </Typography>
        </>
      )}
      {summaryText && (
        <Typography
          variant="body2"
          component="span"
          sx={{ color: "text.secondary", ml: 1 }}
        >
          ({summaryText})
        </Typography>
      )}
      {listedItems.length > 0 && (
        <Box component="ul" sx={LIST_SX}>
          {listedItems.map((item, i) => (
            // Keyed by position: an id can repeat in a tool's input.
            <Typography
              key={`${i}:${item.entityId}`}
              variant="body2"
              component="li"
            >
              {renderName(item.label ?? item.entityId, item.ref)}
              {item.summary && formatSummary(item.summary) && (
                <Typography
                  variant="body2"
                  component="span"
                  sx={{ color: "text.secondary", ml: 1 }}
                >
                  ({formatSummary(item.summary)})
                </Typography>
              )}
            </Typography>
          ))}
          {more > 0 && (
            <Typography
              variant="body2"
              component="li"
              sx={{ color: "text.secondary" }}
            >
              and {more} more
            </Typography>
          )}
        </Box>
      )}
      {content.unchanged && content.unchanged.length > 0 && (
        <>
          <Typography variant="body2" component="p" sx={{ fontWeight: 600 }}>
            No change
          </Typography>
          <Box component="ul" sx={LIST_SX}>
            {content.unchanged.map((u, i) => (
              <Typography key={i} variant="body2" component="li">
                {renderName(u.label, u.ref)} — {u.reason}
              </Typography>
            ))}
          </Box>
        </>
      )}
      {content.refused && content.refused.length > 0 && (
        <>
          <Typography variant="body2" component="p" sx={{ fontWeight: 600 }}>
            Not done
          </Typography>
          <Box component="ul" sx={LIST_SX}>
            {content.refused.map((r, i) => (
              <Typography key={i} variant="body2" component="li">
                {renderName(r.label, r.ref)} — {r.reason}
              </Typography>
            ))}
          </Box>
        </>
      )}
    </Alert>
  );
};
