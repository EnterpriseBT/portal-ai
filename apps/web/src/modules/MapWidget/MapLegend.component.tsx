import React, { useId } from "react";

import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

import { GatedButton } from "@portalai/core/ui";

import type { MapLegend } from "./utils/map-config.util";

export interface MapLegendUIProps {
  /** Each colorBy layer's legend, in layer order. */
  legends: MapLegend[];
  /** Spec layer index → the keys of its hidden entries. */
  hidden: Readonly<Record<number, readonly string[]>>;
  /** Hide or show one entry's features. */
  onToggle: (layerIndex: number, key: string) => void;
}

const KEEP_ONE = {
  kind: "disable",
  reason: "At least one category stays shown",
} as const;

/**
 * What a map's colours encode (#1022), and the way to hide some of them
 * (#1320). A swatch entry is a toggle button: pressed while its features are
 * drawn. The last shown entry of a legend can't be hidden, so the map never
 * goes blank from its legend. A gradient is display-only.
 */
export const MapLegendUI: React.FC<MapLegendUIProps> = ({
  legends,
  hidden,
  onToggle,
}) => {
  const idBase = useId();
  if (legends.length === 0) return null;
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5, mt: 0.5 }}>
      {legends.map((lg, li) => {
        if (lg.kind === "gradient") {
          return (
            <Box
              key={li}
              data-testid="map-widget-legend-gradient"
              sx={{ display: "flex", alignItems: "center", gap: 0.75 }}
            >
              <Typography variant="caption">{String(lg.min)}</Typography>
              <Box
                sx={{
                  flexGrow: 1,
                  maxWidth: 160,
                  height: 10,
                  borderRadius: "2px",
                  background: `linear-gradient(to right, ${lg.stops
                    .map(
                      (s) =>
                        `${s.color} ${
                          lg.max > lg.min
                            ? ((s.value - lg.min) / (lg.max - lg.min)) * 100
                            : 0
                        }%`
                    )
                    .join(", ")})`,
                }}
              />
              <Typography variant="caption">{String(lg.max)}</Typography>
            </Box>
          );
        }
        const hiddenKeys = hidden[lg.layerIndex] ?? [];
        const shownCount = lg.entries.filter(
          (e) => !hiddenKeys.includes(e.key)
        ).length;
        const captionId = `${idBase}-legend-${li}`;
        return (
          <Box key={li} data-testid="map-widget-legend">
            {/* #1022: what the colours encode, so the legend reads without
                the map. */}
            <Typography variant="caption" component="p" id={captionId}>
              Colour: {lg.column}
            </Typography>
            <Box
              role="group"
              aria-labelledby={captionId}
              sx={{ display: "flex", flexWrap: "wrap", columnGap: 0.5 }}
            >
              {lg.entries.map((e) => {
                const shown = !hiddenKeys.includes(e.key);
                return (
                  <GatedButton
                    key={e.key}
                    type="button"
                    variant="text"
                    size="small"
                    color="inherit"
                    data-legend-toggle=""
                    data-testid="map-widget-legend-entry"
                    aria-pressed={shown}
                    gate={shown && shownCount === 1 ? KEEP_ONE : undefined}
                    onClick={() => onToggle(lg.layerIndex, e.key)}
                  >
                    <Box
                      component="span"
                      data-legend-swatch=""
                      data-testid="map-widget-legend-swatch"
                      sx={{
                        width: 12,
                        height: 12,
                        mr: 0.5,
                        flexShrink: 0,
                        borderRadius: "2px",
                        bgcolor: e.color,
                        // #1022: an edge, so a swatch reads on the surface
                        // whatever its colour.
                        border: 1,
                        borderColor: "divider",
                      }}
                    />
                    <Typography variant="caption" component="span">
                      {e.label}
                    </Typography>
                  </GatedButton>
                );
              })}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
};
