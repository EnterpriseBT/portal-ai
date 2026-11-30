import React from "react";

import {
  Icon,
  IconName,
  PageGrid,
  PageGridItem,
  PageHeader,
  Stack,
} from "@portalai/core/ui";

import { WorkbenchSectionUI } from "./WorkbenchSection.component";

export interface DashboardWorkbenchUIProps {
  /** The header's trailing action, e.g. a page-level action (the dashboard passes none). */
  headerAction?: React.ReactNode;
  /** Shown under the title: the API health check. */
  headerContent?: React.ReactNode;
  /** Each part's body. A part whose slot is omitted isn't rendered, so the
   *  page can be wired one section at a time (#1078 to #1083). */
  start?: React.ReactNode;
  stations?: React.ReactNode;
  pins?: React.ReactNode;
  recent?: React.ReactNode;
  tags?: React.ReactNode;
  attention?: React.ReactNode;
}

const FULL = { xs: 1, md: 5 };
const LEFT = { xs: 1, md: 3 };
const RIGHT = { xs: 1, md: 2 };
/** The left or right span, or the full row when its partner is absent. */
const span = (side: typeof LEFT, partner: React.ReactNode) =>
  partner === undefined ? FULL : side;

/**
 * The dashboard workbench (#1123, #1150): the page's one `h1`, the start box
 * (a named form, so it needs no heading of its own), then the sections as
 * `h2`s. Favorite stations (left three fifths) and Recent portals (right two
 * fifths) share the first row, since a portal runs on a station and those
 * are the sections used most. Favorite pins takes the next full row. Browse
 * by tag (left) and Needs attention (right) share the last. A row whose
 * partner is absent takes the full width. Everything stacks at phone width
 * in reading order: left, then right, row by row. Sections that show
 * favorites link to their list's page (#1078); Recent portals has no list
 * page.
 */
export const DashboardWorkbenchUI: React.FC<DashboardWorkbenchUIProps> = ({
  headerAction,
  headerContent,
  start,
  stations,
  pins,
  recent,
  tags,
  attention,
}) => {
  return (
    <Stack spacing={4}>
      <PageHeader
        breadcrumbs={[{ label: "Home" }]}
        title="Dashboard"
        icon={<Icon name={IconName.Home} />}
        primaryAction={headerAction}
      >
        {headerContent}
      </PageHeader>
      <PageGrid columns={{ xs: 1, md: 5 }}>
        {start !== undefined && (
          <PageGridItem span={FULL}>{start}</PageGridItem>
        )}
        {stations !== undefined && (
          <PageGridItem
            span={span(LEFT, recent)}
            data-testid="workbench-stations"
          >
            <WorkbenchSectionUI
              title="Favorite stations"
              icon={<Icon name={IconName.SatelliteAlt} />}
              seeAll={{ href: "/stations", label: "All stations" }}
            >
              {stations}
            </WorkbenchSectionUI>
          </PageGridItem>
        )}
        {recent !== undefined && (
          <PageGridItem
            span={span(RIGHT, stations)}
            data-testid="workbench-recent"
          >
            <WorkbenchSectionUI
              title="Recent portals"
              icon={<Icon name={IconName.Portal} />}
            >
              {recent}
            </WorkbenchSectionUI>
          </PageGridItem>
        )}
        {pins !== undefined && (
          <PageGridItem span={FULL}>
            <WorkbenchSectionUI
              title="Favorite pins"
              icon={<Icon name={IconName.PushPin} />}
              seeAll={{ href: "/portal-results", label: "All pinned results" }}
            >
              {pins}
            </WorkbenchSectionUI>
          </PageGridItem>
        )}
        {tags !== undefined && (
          <PageGridItem
            span={span(LEFT, attention)}
            data-testid="workbench-tags"
          >
            <WorkbenchSectionUI
              title="Browse by tag"
              icon={<Icon name={IconName.Label} />}
              seeAll={{ href: "/tags", label: "All tags" }}
            >
              {tags}
            </WorkbenchSectionUI>
          </PageGridItem>
        )}
        {attention !== undefined && (
          <PageGridItem
            span={span(RIGHT, tags)}
            data-testid="workbench-attention"
          >
            <WorkbenchSectionUI
              title="Needs attention"
              icon={<Icon name={IconName.Warning} />}
              seeAll={{ href: "/jobs", label: "All jobs" }}
            >
              {attention}
            </WorkbenchSectionUI>
          </PageGridItem>
        )}
      </PageGrid>
    </Stack>
  );
};
