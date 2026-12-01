import React, { useId, useRef, useState } from "react";

import Chip from "@mui/material/Chip";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Popover from "@mui/material/Popover";

import {
  Combobox,
  Icon,
  IconName,
  type ComboboxOption,
} from "@portalai/core/ui";

/** A station the start box can start a portal in. */
export interface StationOption {
  id: string;
  name: string;
  /** Starred by the caller: marked with a star. */
  favorite: boolean;
  /** The heading it's listed under in the search popup (#1079), saying why
   *  it's suggested. Options of one group must be adjacent. */
  group?: string;
}

/** #1139: one of the caller's recent portals, to continue in. */
export interface PortalOption {
  id: string;
  name: string;
  /** Its station, shown as the row's description. */
  stationName: string;
  /** The heading it's listed under (see `StationOption.group`). */
  group?: string;
}

/** #1079: searching every station the caller can see, beyond `stations`. */
export interface StationSearch {
  query: string;
  onQueryChange: (query: string) => void;
  /** The stations matching a typed `query`. */
  results: StationOption[];
  /** A search for `query` is in flight. */
  searching: boolean;
}

export interface StationPickerUIProps {
  stations: StationOption[];
  /** The chosen station, or null when there's none yet. */
  selectedId: string | null;
  onSelect: (stationId: string) => void;
  /** Adds a "Search stations" field above the list. Without it, the menu
   *  lists `stations` only. */
  search?: StationSearch;
  /** #1139: the caller's recent portals, listed before the stations (a
   *  typed search lists stations only). With some, the picker picks a
   *  destination: a station to launch in, or a portal to continue. */
  portals?: PortalOption[];
  /** #1139: the chosen portal, which wins over `selectedId`. */
  selectedPortalId?: string | null;
  onSelectPortal?: (portalId: string) => void;
}

/**
 * The start box's station chip and its menu (#1123). The chip shows the
 * chosen station, or "Pick a station" when there's none. The menu lists
 * `stations` in the order given, marking favorites with a star. With
 * `portals` (#1139) it picks a destination: the caller's recent portals
 * come first ("Pick a station or portal"), each with its station.
 */
export const StationPickerUI: React.FC<StationPickerUIProps> = ({
  stations,
  selectedId,
  onSelect,
  search,
  portals = [],
  selectedPortalId = null,
  onSelectPortal,
}) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const open = anchor !== null;

  const selectedPortal = portals.find((p) => p.id === selectedPortalId) ?? null;
  const selected = selectedPortal
    ? null
    : (stations.find((s) => s.id === selectedId) ??
      search?.results.find((s) => s.id === selectedId) ??
      null);
  // A typed query lists its results; otherwise the loaded stations, after
  // the portals (#1139).
  const searchingByQuery = search !== undefined && search.query.trim() !== "";
  const listed = searchingByQuery ? search.results : stations;
  const listedPortals = searchingByQuery ? [] : portals;
  const offersPortals = portals.length > 0;

  // A closed picker forgets its search (#1137 code review), so it reopens
  // on the favorites rather than on an old query's results.
  const close = () => {
    setAnchor(null);
    if (search && search.query !== "") search.onQueryChange("");
  };

  const handleSelect = (stationId: string) => {
    close();
    onSelect(stationId);
  };
  const handleSelectPortal = (portalId: string) => {
    close();
    onSelectPortal?.(portalId);
  };

  const portalItem = (portal: PortalOption) => (
    <MenuItem
      key={`portal:${portal.id}`}
      selected={portal.id === selectedPortal?.id}
      onClick={() => handleSelectPortal(portal.id)}
    >
      <ListItemIcon>
        <Icon name={IconName.Portal} fontSize="small" />
      </ListItemIcon>
      <ListItemText primary={portal.name} secondary={portal.stationName} />
    </MenuItem>
  );

  const item = (station: StationOption) => (
    <MenuItem
      key={station.id}
      selected={station.id === selectedId}
      onClick={() => handleSelect(station.id)}
    >
      <ListItemIcon>
        <Icon
          name={station.favorite ? IconName.Star : IconName.SatelliteAlt}
          fontSize="small"
        />
      </ListItemIcon>
      <ListItemText
        primary={station.name}
        secondary={station.favorite ? "Favorite" : undefined}
      />
    </MenuItem>
  );

  // In the order given: the caller decides what comes first (#1079: the
  // start box's suggestions).
  // An array, not a fragment: MUI's Menu needs its items as direct children.
  const items = [...listedPortals.map(portalItem), ...listed.map(item)];

  // What an empty list says. "Searching…" wins over an empty result while a
  // search runs.
  const emptyText = !searchingByQuery
    ? offersPortals
      ? "No stations or portals yet"
      : "No stations yet"
    : search?.searching
      ? "Searching…"
      : "No stations match";

  // With search, the list is core's Combobox: the same field and options as
  // the header's command palette (#1079), and the APG combobox pattern a
  // field above a list needs.
  type PickerOption = ComboboxOption &
    (
      | { kind: "station"; station: StationOption }
      | { kind: "portal"; portal: PortalOption }
    );
  const options: PickerOption[] = [
    ...listedPortals.map(
      (portal): PickerOption => ({
        // Ids are the DOM's too, so a portal can't share a station's.
        id: `portal:${portal.id}`,
        label: portal.name,
        group: portal.group,
        description: portal.stationName,
        onSelect: () => handleSelectPortal(portal.id),
        kind: "portal",
        portal,
      })
    ),
    ...listed.map(
      (station): PickerOption => ({
        id: station.id,
        label: station.name,
        group: station.group,
        description: station.favorite ? "Favorite" : undefined,
        onSelect: () => handleSelect(station.id),
        kind: "station",
        station,
      })
    ),
  ];
  const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
  const statusText =
    searchingByQuery && search?.searching
      ? "Searching…"
      : options.length === 0
        ? emptyText
        : listedPortals.length > 0
          ? `${count(listedPortals.length, "portal")}, ${count(listed.length, "station")}`
          : count(listed.length, "station");

  return (
    <>
      <Chip
        icon={
          <Icon
            name={selectedPortal ? IconName.Portal : IconName.SatelliteAlt}
          />
        }
        label={
          selectedPortal?.name ??
          selected?.name ??
          (offersPortals ? "Pick a station or portal" : "Pick a station")
        }
        // The visible text leads the name, so speech input still matches it.
        aria-label={
          selectedPortal
            ? `${selectedPortal.name}, portal. Change destination`
            : selected
              ? `${selected.name}, station. Change ${offersPortals ? "destination" : "station"}`
              : undefined
        }
        variant={selected || selectedPortal ? "filled" : "outlined"}
        color={selected || selectedPortal ? "default" : "primary"}
        onClick={(event) => setAnchor(event.currentTarget)}
        // With search the popup is a dialog holding a field and a menu, not
        // a menu on its own (#1137 code review).
        aria-haspopup={search ? "dialog" : "menu"}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
      />
      {search ? (
        <Popover
          anchorEl={anchor}
          open={open}
          onClose={close}
          anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
          slotProps={{
            paper: {
              id: menuId,
              role: "dialog",
              "aria-label": offersPortals
                ? "Pick a destination"
                : "Pick a station",
            },
            transition: { onEntered: () => searchRef.current?.focus() },
          }}
        >
          <Combobox
            options={options}
            inputValue={search.query}
            onInputChange={search.onQueryChange}
            label="Search stations"
            placeholder="Search stations"
            statusText={statusText}
            renderOption={(option) =>
              option.kind === "portal" ? (
                <>
                  <Icon name={IconName.Portal} fontSize="small" />
                  {/* Its station is read as its description. */}
                  <span>{option.portal.name}</span>
                </>
              ) : (
                <>
                  <Icon
                    name={
                      option.station.favorite
                        ? IconName.Star
                        : IconName.SatelliteAlt
                    }
                    fontSize="small"
                  />
                  {/* A favorite's star is read as its description. */}
                  <span>{option.station.name}</span>
                </>
              )
            }
            emptyContent={emptyText}
            inputRef={searchRef}
          />
        </Popover>
      ) : (
        <Menu
          id={menuId}
          anchorEl={anchor}
          open={open}
          onClose={() => setAnchor(null)}
        >
          {stations.length === 0 && portals.length === 0 && (
            <MenuItem disabled>{emptyText}</MenuItem>
          )}
          {items}
        </Menu>
      )}
    </>
  );
};
