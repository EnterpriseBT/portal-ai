import React from "react";

import type {
  PortalMessageBlock,
  MutationResultContentBlock,
} from "../contracts/portal.contract.js";
import { DataTableBlock } from "./DataTableBlock.js";
import { Markdown, type MarkdownHeadingBase } from "./Markdown.js";
import { MutationResultBlock } from "./MutationResultBlock.js";

// ── Renderer registry (#121 child H) ────────────────────────────────
//
// Display routing is an OPEN set: each block type (the projection of a
// tool's `resultKind`) maps to a renderer here, and a new format —
// a D3-backed graph, a GIS map (#84) — is added by REGISTERING a renderer,
// with no edit to a central switch. `ContentBlockRenderer` is the single
// `block.type`-agnostic dispatch; it just looks the renderer up.

/**
 * Server-addressable identity of a persisted block (#270, widened in #312):
 * either a message block (`{ messageId, blockIndex }`) or a pinned result
 * (`{ portalResultId }`). A renderer uses it to call back to the server —
 * e.g. refresh the block's durable pipeline through the addresser matching
 * its kind.
 */
export type BlockRef =
  | { kind: "message"; messageId: string; blockIndex: number }
  | {
      kind: "pin";
      /** #640: a pin's data is live, read as its definer by any of its
       *  readers, so a pin ref carries no refresh permission. */
      portalResultId: string;
    };

/**
 * Optional per-render context threaded to a renderer (#270). `blockRef`
 * identifies the *persisted* home of the block so a renderer (the d3 widget)
 * can call back to the server for it — e.g. refresh its pipeline. Absent for
 * streaming/unpersisted blocks (nothing to reference yet).
 */
export interface BlockRenderContext {
  blockRef?: BlockRef;
  /** Epoch ms the block's data was produced (the message's `created`; a
   *  pin's data is live, #640, so its `created`). A renderer uses it to seed
   *  a freshness clock (#270) so a just-minted widget isn't auto-refreshed
   *  while a reopened one is. */
  dataUpdatedAt?: number;
  /** #1138: the level a text block's markdown `#` renders at (default 2):
   *  3 where the block sits under a section's h2 (a dashboard pin tile). */
  headingBase?: MarkdownHeadingBase;
}

/** Renders one display block. Returns null when there's nothing to show. */
export type BlockRenderer = (
  block: PortalMessageBlock,
  ctx?: BlockRenderContext
) => React.ReactNode;

// #1138: through the themed Markdown, so an answer's headings start at h2
// and every element takes the theme.
const renderText: BlockRenderer = (block, ctx) => (
  <Markdown
    source={String(block.content ?? "")}
    headingBase={ctx?.headingBase}
  />
);

const renderDataTable: BlockRenderer = (block) => {
  const raw = (block.content ?? {}) as {
    columns?: string[];
    rows?: Record<string, unknown>[];
  };
  const columns = raw.columns ?? [];
  const rows = raw.rows ?? [];
  return <DataTableBlock label="Query results" columns={columns} rows={rows} />;
};

const renderMutationResult: BlockRenderer = (block) => (
  <MutationResultBlock content={block.content as MutationResultContentBlock} />
);

const blockRenderers = new Map<string, BlockRenderer>([
  ["text", renderText],
  ["data-table", renderDataTable],
  ["mutation-result", renderMutationResult],
]);

/**
 * Register (or override) the renderer for a block type / `resultKind`. New
 * display formats register here — `registerBlockRenderer("d3", …)`,
 * `registerBlockRenderer("geo", …)` — and the central dispatch picks them up
 * with no further change (#121 child H, discovery D7). The portal/agent layer
 * stays format-agnostic; only this web registry learns the format.
 */
export function registerBlockRenderer(
  type: string,
  renderer: BlockRenderer
): void {
  blockRenderers.set(type, renderer);
}

/** Whether a renderer is registered for `type`. */
export function hasBlockRenderer(type: string): boolean {
  return blockRenderers.has(type);
}

export interface ContentBlockRendererProps {
  block: PortalMessageBlock;
  /** Threaded to the renderer as `ctx.blockRef` (#270) — set by the message
   *  view for persisted blocks so a widget can refresh itself. */
  blockRef?: BlockRenderContext["blockRef"];
  /** Threaded as `ctx.dataUpdatedAt` (#270) — the block's data timestamp. */
  dataUpdatedAt?: number;
  /** Threaded as `ctx.headingBase` (#1138). */
  headingBase?: MarkdownHeadingBase;
}

export const ContentBlockRenderer: React.FC<ContentBlockRendererProps> = ({
  block,
  blockRef,
  dataUpdatedAt,
  headingBase,
}) => {
  const renderer = blockRenderers.get(block.type);
  if (!renderer) return null;
  return <>{renderer(block, { blockRef, dataUpdatedAt, headingBase })}</>;
};
