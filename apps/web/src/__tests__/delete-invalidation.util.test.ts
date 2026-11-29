/**
 * #802: what a connector or entity delete must refresh. The delete removes the
 * views over the deleted entities and detaches them from their stations, so
 * both lists go stale with the entity. Each delete's list lives in one util
 * the views call, rather than four hand-copied blocks that had already drifted
 * (the entity deletes never refreshed stations). Each util returns keys for
 * the call's `invalidate` option (#985), which still runs when the page
 * unmounts before the request settles.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { queryKeys } from "../api/keys";
import {
  connectorInstanceDeleteKeys,
  connectorEntityDeleteKeys,
  stationDeleteKeys,
  pinDeleteKeys,
  curatedViewDeleteKeys,
  portalDeleteKeys,
} from "../utils/delete-invalidation.util";

const here = dirname(fileURLToPath(import.meta.url));

describe("connectorInstanceDeleteKeys", () => {
  it("refreshes the instance, its entities, mappings, stations and views", () => {
    expect(connectorInstanceDeleteKeys()).toEqual(
      expect.arrayContaining([
        queryKeys.connectorInstances.root,
        queryKeys.connectorEntities.root,
        queryKeys.fieldMappings.root,
        queryKeys.stations.root,
        queryKeys.curatedViews.root,
      ])
    );
  });
});

describe("connectorEntityDeleteKeys", () => {
  it("refreshes the entity, its records, mappings, groups, stations and views", () => {
    expect(connectorEntityDeleteKeys()).toEqual(
      expect.arrayContaining([
        queryKeys.connectorEntities.root,
        queryKeys.entityRecords.root,
        queryKeys.fieldMappings.root,
        queryKeys.entityGroups.root,
        queryKeys.stations.root,
        queryKeys.curatedViews.root,
      ])
    );
  });
});

// #1041: the station page's delete had its own copy of this list, so the two
// drifted. Both now use stationDeleteKeys(). #1114 dropped the organization
// from it, since there's no default station for a delete to clear.
describe("stationDeleteKeys", () => {
  it("refreshes the station, its portals and pins", () => {
    expect(stationDeleteKeys()).toEqual(
      expect.arrayContaining([
        queryKeys.stations.root,
        queryKeys.portals.root,
        queryKeys.portalResults.root,
      ])
    );
  });

  // #1114: a station delete no longer touches the org (no default to clear).
  it("leaves the organization alone", () => {
    expect(stationDeleteKeys()).not.toContainEqual(
      queryKeys.organizations.root
    );
  });

  // The delete unlinks the station's connectors, and a connector's delete
  // dialog counts the stations it would unlink.
  it("refreshes connector instances, whose station counts change", () => {
    expect(stationDeleteKeys()).toContainEqual(
      queryKeys.connectorInstances.root
    );
  });
});

// #1080: the dashboard's favorite station cards show the caller's last
// portal in each station, so a portal delete refreshes the station lists.
describe("portalDeleteKeys", () => {
  it("refreshes portals, their pins and the station lists", () => {
    expect(portalDeleteKeys()).toEqual([
      queryKeys.portals.root,
      queryKeys.portalResults.root,
      [...queryKeys.stations.root, "list"],
    ]);
  });
});

// #1070: a deleted object's tags go with it, and the Tags page counts it.
describe.each([
  ["connectorInstanceDeleteKeys", connectorInstanceDeleteKeys],
  ["connectorEntityDeleteKeys", connectorEntityDeleteKeys],
  ["stationDeleteKeys", stationDeleteKeys],
  ["pinDeleteKeys", pinDeleteKeys],
  ["curatedViewDeleteKeys", curatedViewDeleteKeys],
])("%s (#1070)", (_name, keys) => {
  it("refreshes tag assignments and tag usage", () => {
    expect(keys()).toEqual(
      expect.arrayContaining([
        queryKeys.tagAssignments.root,
        queryKeys.entityTags.root,
      ])
    );
  });
});

describe("delete calls invalidate through the shared keys", () => {
  it.each([
    ["views/Connector.view.tsx", "connectorInstanceDeleteKeys"],
    ["views/ConnectorInstance.view.tsx", "connectorInstanceDeleteKeys"],
    ["views/Entities.view.tsx", "connectorEntityDeleteKeys"],
    ["views/EntityDetail.view.tsx", "connectorEntityDeleteKeys"],
    ["views/Stations.view.tsx", "stationDeleteKeys"],
    ["views/StationDetail.view.tsx", "stationDeleteKeys"],
    ["views/Dashboard.view.tsx", "portalDeleteKeys"],
    ["views/StationDetail.view.tsx", "portalDeleteKeys"],
    ["views/Portal.view.tsx", "portalDeleteKeys"],
  ])("%s calls %s", (file, helper) => {
    const source = readFileSync(join(here, "..", file), "utf8");
    expect(source).toContain(`invalidate: ${helper}()`);
  });
});
