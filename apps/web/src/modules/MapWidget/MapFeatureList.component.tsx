import React, { useId } from "react";
import { Box, Button, Typography } from "@mui/material";

import type { RenderedFeature } from "./utils/rendered-features.util";

// ── UI (pure) ──────────────────────────────────────────────────────────

export interface MapFeatureListUIProps {
  items: RenderedFeature[];
  /** Features in view, including those past the list's cap. */
  total: number;
  selectedKey: string | null;
  onSelect: (item: RenderedFeature) => void;
  /** Every current host (a portal session, a pin's detail page) puts the
   *  map directly under the page's h1, so 2 by default (#796 smoke: an h3
   *  failed axe's heading-order). A host with its own result headings passes
   *  one level below them. */
  headingLevel?: 2 | 3 | 4 | 5 | 6;
  /** #1320: whether the list is shown. It starts collapsed (the host's
   *  state), so a long list stays out of the way and is one tab stop. */
  expanded: boolean;
  onToggleExpanded: () => void;
  /** Legend entries the user hid. With nothing in view, the empty state
   *  says so and offers onShowAll, since a category the data no longer has
   *  can be the only one left shown (#1320). */
  hiddenCount?: number;
  onShowAll?: () => void;
}

/**
 * "Features in view" (#796): the features a map is drawing, as buttons a
 * keyboard or screen-reader user can walk. Selecting one opens its details on
 * the map and highlights it.
 */
export const MapFeatureListUI: React.FC<MapFeatureListUIProps> = ({
  items,
  total,
  selectedKey,
  onSelect,
  headingLevel = 2,
  expanded,
  onToggleExpanded,
  hiddenCount = 0,
  onShowAll,
}) => {
  const headingId = useId();
  const listId = useId();
  const more = total - items.length;
  return (
    <Box component="section" aria-labelledby={headingId}>
      <Typography
        id={headingId}
        component={`h${headingLevel}`}
        variant="subtitle2"
      >
        Features in view ({total.toLocaleString("en-US")})
      </Typography>
      {total === 0 ? (
        <>
          <Typography variant="body2" color="text.secondary">
            No features in view.
            {hiddenCount > 0 &&
              ` ${hiddenCount} ${hiddenCount === 1 ? "category is" : "categories are"} hidden.`}
          </Typography>
          {hiddenCount > 0 && onShowAll && (
            <Button size="small" onClick={onShowAll}>
              Show all categories
            </Button>
          )}
        </>
      ) : (
        <Button
          size="small"
          aria-expanded={expanded}
          aria-controls={listId}
          data-feature-list-toggle
          // The visible text starts the name (WCAG 2.5.3); the rest says
          // which list, as a map's "Show data" sits beside it.
          aria-label={`${expanded ? "Hide" : "Show"} list of features in view`}
          onClick={onToggleExpanded}
        >
          {expanded ? "Hide list" : "Show list"}
        </Button>
      )}
      {total === 0 ? null : (
        <Box
          component="ul"
          id={listId}
          // Kept in the DOM while collapsed, so aria-controls resolves.
          hidden={!expanded}
          data-testid="map-feature-list"
          // Styled from the theme (#796): `[data-visual-part="feature-list"]`.
          data-visual-part="feature-list"
        >
          {items.map((item) => (
            <li key={item.key}>
              <Button
                size="small"
                aria-pressed={item.key === selectedKey}
                data-feature-key={item.key}
                onClick={() => onSelect(item)}
                data-visual-part="feature-item"
              >
                {item.label}
              </Button>
            </li>
          ))}
          {more > 0 ? (
            <li>
              <Typography variant="caption" color="text.secondary">
                and {more.toLocaleString("en-US")} more. Zoom in to list them.
              </Typography>
            </li>
          ) : null}
        </Box>
      )}
    </Box>
  );
};
