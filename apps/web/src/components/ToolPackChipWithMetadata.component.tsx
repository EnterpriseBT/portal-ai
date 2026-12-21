import React, { useMemo, useState } from "react";

import {
  BUILTIN_TOOLPACK_BY_SLUG,
  isBuiltinToolpackSlug,
} from "@portalai/core/registries";
import type { Toolpack } from "@portalai/core/contracts";
import { type DisplayZone } from "@portalai/core/utils";

import { sdk } from "../api/sdk";
import { useBuiltinEntitlements } from "../utils/use-builtin-entitlements.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { ToolPackChip } from "./ToolPackChip.component";
import { ToolpackMetadataModalUI } from "./ToolpackMetadataModal.component";

// ── Helpers ─────────────────────────────────────────────────────────

/**
 * Resolve a toolpack reference to a `Toolpack` record.
 *
 * - Built-in slugs synthesize from the in-memory registry — works
 *   even before the list query has loaded.
 * - `org:<uuid>` refs look up against the supplied list payload.
 * - Anything else returns `null` (the chip stays non-clickable).
 */
export function resolveToolpack(
  pack: string,
  listToolpacks: Toolpack[]
): Toolpack | null {
  if (isBuiltinToolpackSlug(pack)) {
    const reg = BUILTIN_TOOLPACK_BY_SLUG[pack];
    return {
      id: `builtin:${reg.slug}`,
      kind: "builtin",
      slug: reg.slug,
      name: reg.name,
      description: reg.description,
      iconSlug: reg.iconSlug,
      tools: reg.tools,
    };
  }
  if (pack.startsWith("org:")) {
    const id = pack.slice("org:".length);
    return (
      listToolpacks.find((t) => t.kind === "custom" && t.id === id) ?? null
    );
  }
  return null;
}

// ── Pure UI ─────────────────────────────────────────────────────────

export interface ToolPackChipWithMetadataUIProps {
  /** Toolpack reference: a built-in slug or `org:<uuid>`. */
  pack: string;
  /** Resolved `Toolpack` record, or `null` while loading / unresolved. */
  toolpack: Toolpack | null;
  /** The zone the metadata's refresh time is in (#1407). */
  zone: DisplayZone;
  /**
   * #1063: the pack's name as the station read gives it. Shown when
   * `toolpack` didn't resolve, as for a member, who can't list the
   * organization's packs.
   */
  name?: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /**
   * Whether the org's plan includes this pack (#284). Forwarded to both the
   * chip (muted + tooltip) and the modal (plan notice). Defaults to `true`.
   */
  entitled?: boolean;
}

/**
 * Renders a `ToolPackChip` and a metadata modal. The chip is
 * clickable only when `toolpack` is non-null; clicking calls
 * `onOpen`. When `open` is true the modal renders with the supplied
 * toolpack content.
 */
export const ToolPackChipWithMetadataUI: React.FC<
  ToolPackChipWithMetadataUIProps
> = ({
  pack,
  toolpack,
  zone,
  name,
  open,
  onOpen,
  onClose,
  entitled = true,
}) => {
  const clickable = toolpack !== null;
  return (
    <>
      <ToolPackChip
        pack={pack}
        label={toolpack?.kind === "custom" ? toolpack.name : name}
        onClick={clickable ? onOpen : undefined}
        sx={clickable ? { cursor: "pointer" } : undefined}
        entitled={entitled}
      />
      <ToolpackMetadataModalUI
        zone={zone}
        toolpack={toolpack}
        open={open}
        onClose={onClose}
        entitled={entitled}
      />
    </>
  );
};

// ── Container ───────────────────────────────────────────────────────

export interface ToolPackChipWithMetadataProps {
  pack: string;
  /** #1063: the pack's name from the station read; see the UI's `name`. */
  name?: string;
  /**
   * Overrides the container's own entitlement read (#284). Views that
   * already hold the entitled-slug set pass it to avoid re-deriving; the
   * default is the container's `useBuiltinEntitlements()` read.
   */
  entitled?: boolean;
}

/**
 * Loads the merged toolpacks list (deduped via React Query),
 * resolves the supplied pack reference, and wires up modal-open
 * state. One mount per chip — the list query is shared across them.
 */
export const ToolPackChipWithMetadata: React.FC<
  ToolPackChipWithMetadataProps
> = ({ pack, name, entitled }) => {
  const zone = useViewerTimeZone();
  const [open, setOpen] = useState(false);
  const listResult = sdk.toolpacks.list();
  const listData = listResult.data;
  const { isEntitled } = useBuiltinEntitlements();

  const toolpack = useMemo(
    () => resolveToolpack(pack, (listData?.toolpacks ?? []) as Toolpack[]),
    [pack, listData]
  );

  return (
    <ToolPackChipWithMetadataUI
      zone={zone}
      pack={pack}
      toolpack={toolpack}
      name={name}
      open={open}
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
      entitled={entitled ?? isEntitled(pack)}
    />
  );
};
