import React, { useEffect, useId, useState } from "react";

import {
  Box,
  Button,
  EmptyState,
  Icon,
  IconName,
  LinkList,
  Stack,
  StatusMessage,
  Typography,
} from "@portalai/core/ui";
import type { EntityTagListResponsePayload } from "@portalai/core/contracts";
import type { TagTargetType } from "@portalai/core/models";

import { sdk } from "../api/sdk";
import DataResult from "./DataResult.component";
import {
  PaginationToolbar,
  usePagination,
} from "./PaginationToolbar.component";
import { RouterLink } from "./RouterLink.component";
import { SyncTotal } from "./SyncTotal.component";
import {
  TagCountChipUI,
  type TagCountChipUIProps,
} from "./TagCountChip.component";
import { emptyListHelp } from "../utils/empty-list-help.util";
import {
  detailHref,
  LAUNCHER_TYPE_ICON,
  launcherTypeNoun,
} from "../utils/launcher-items.util";

/** How many tags the dashboard shows as chips: the first by name (#1082).
 *  Every tag is on the Tags page, which the section's "All tags" links to. */
export const BROWSE_TAG_CHIP_LIMIT = 24;

/** One object that carries the selected tag. */
export interface TagMatch {
  id: string;
  name: string;
  /** #1082: core's tag target type, as the API returns it. */
  type: TagTargetType;
  /** The object's own page. */
  href: string;
}

/** A type's label, capitalized: "Station", "Pinned result". */
const typeLabel = (type: TagTargetType): string => {
  const noun = launcherTypeNoun(type);
  return noun.charAt(0).toUpperCase() + noun.slice(1);
};

export interface BrowseByTagUIProps {
  /** In the order to show them. */
  tags: Pick<TagCountChipUIProps, "tag" | "count">[];
  /** The tag whose matches are showing, or null. */
  selectedTagId: string | null;
  /** Called with a tag to show its matches, or null to hide them. */
  onSelectTag: (tagId: string | null) => void;
  /** The selected tag's matches, once loaded: the current page of them. */
  matches?: TagMatch[];
  matchesStatus?: "loading" | "error" | "ready";
  /** Search and paging for the matches, shown above them while a tag is
   *  selected: the container's `<PaginationToolbar {...toolbarProps} />`,
   *  as every list does. */
  matchesToolbar?: React.ReactNode;
  /** The matches are narrowed by a search, so an empty page means nothing
   *  matched it rather than nothing carrying the tag. */
  matchesFiltered?: boolean;
}

/**
 * The dashboard's Browse by tag (#1123): each tag with its count. Pressing a
 * tag lists the objects that carry it, each with its type's icon, under the
 * tags, with a search box and paging above them; pressing it again hides
 * them. With no tags, a teaching empty state.
 */
export const BrowseByTagUI: React.FC<BrowseByTagUIProps> = ({
  tags,
  selectedTagId,
  onSelectTag,
  matches = [],
  matchesStatus = "ready",
  matchesToolbar,
  matchesFiltered = false,
}) => {
  const listId = useId();
  const selected = tags.find((t) => t.tag.id === selectedTagId)?.tag ?? null;

  // A selected tag that's no longer listed (deleted, or no longer readable)
  // isn't a selection: say so, so the container stops paging its matches.
  useEffect(() => {
    if (selectedTagId !== null && selected === null) onSelectTag(null);
  }, [selectedTagId, selected, onSelectTag]);

  if (tags.length === 0) {
    return (
      <EmptyState
        icon={<Icon name={IconName.Label} />}
        title="No tags yet"
        headingLevel={3}
        {...emptyListHelp("tags")}
      />
    );
  }

  const tagsHelp = emptyListHelp("tags");
  const handleToggle = (tagId: string) =>
    onSelectTag(tagId === selectedTagId ? null : tagId);

  return (
    <Stack spacing={2}>
      <Stack
        role="list"
        aria-label="Tags"
        direction="row"
        spacing={1}
        flexWrap="wrap"
        useFlexGap
      >
        {tags.map((item) => (
          <Box role="listitem" key={item.tag.id}>
            <TagCountChipUI
              {...item}
              selected={item.tag.id === selectedTagId}
              onToggle={handleToggle}
              controls={listId}
            />
          </Box>
        ))}
      </Stack>
      {!selected && (
        // #1150: the list's place holds a block like the other sections'
        // empty states, so the section isn't bare beside Needs attention.
        <Box>
          <EmptyState
            icon={<Icon name={IconName.Label} />}
            title="No tag picked"
            description="Press a tag to list everything you can see that has it."
            headingLevel={3}
            helpLink={tagsHelp.helpLink}
            linkComponent={tagsHelp.linkComponent}
          />
        </Box>
      )}
      {selected && (
        <Stack id={listId} spacing={1}>
          {matchesToolbar}
          {matchesStatus === "loading" && (
            <StatusMessage
              loading
              message={`Loading items tagged ${selected.name}…`}
            />
          )}
          {matchesStatus === "error" && (
            <StatusMessage
              variant="error"
              message={`Couldn't load the items tagged ${selected.name}.`}
            />
          )}
          {matchesStatus === "ready" && matches.length === 0 && (
            <Typography variant="body2" color="text.secondary">
              {matchesFiltered
                ? `No items tagged ${selected.name} match your search.`
                : "Nothing you can see has this tag."}
            </Typography>
          )}
          {matchesStatus === "ready" && matches.length > 0 && (
            <LinkList
              aria-label={`Tagged ${selected.name}`}
              linkComponent={RouterLink}
              items={matches.map((match) => ({
                id: `${match.type}-${match.id}`,
                href: match.href,
                primary: match.name,
                secondary: typeLabel(match.type),
                icon: (
                  <Icon
                    name={LAUNCHER_TYPE_ICON[match.type]}
                    fontSize="inherit"
                  />
                ),
              }))}
            />
          )}
        </Stack>
      )}
    </Stack>
  );
};

/**
 * The dashboard's Browse by tag on its reads (#1082): the first
 * {@link BROWSE_TAG_CHIP_LIMIT} tags by name, each counting the objects the
 * caller can read that carry it, and, for the pressed tag, one page of those
 * objects with search. Pressing another tag, or the same one again, starts
 * the list over: no search, first page.
 */
export const BrowseByTag: React.FC = () => {
  const [selectedTagId, setSelectedTagId] = useState<string | null>(null);
  // Both reads refetch on the dashboard rather than reuse a cached copy
  // inside the stale window: tagging, renaming and deleting objects happen
  // on other pages, and those mutations don't invalidate tag keys.
  const tagsResult = sdk.entityTags.list(
    {
      include: "usage",
      sortBy: "name",
      sortOrder: "asc",
      limit: BROWSE_TAG_CHIP_LIMIT,
      offset: 0,
    },
    { refetchOnMount: "always" }
  );
  // Search and paging only: this list's order is fixed (name, type, id).
  const pagination = usePagination({
    defaultSortBy: "name",
    defaultSortOrder: "asc",
  });
  const { queryParams } = pagination;
  // The box's text clears at once but its search commits after the
  // debounce, so a cleared box (a new tag, or the user emptying it) drops
  // the search now rather than querying with the old one meanwhile.
  const search =
    pagination.search && queryParams.search
      ? String(queryParams.search)
      : undefined;
  const objectsResult = sdk.entityTags.objects(
    selectedTagId ?? "",
    {
      limit: pagination.limit,
      offset: pagination.offset,
      ...(search ? { search } : {}),
    },
    // Mounted disabled, then re-keyed by each press, so `refetchOnMount`
    // never fires for it: stale at once, a press refetches (showing any
    // cached page meanwhile).
    { enabled: selectedTagId !== null, staleTime: 0 }
  );

  // Objects untagged or deleted elsewhere can leave the page past the end:
  // step back to the last page that has any, adjusted while rendering
  // rather than in an effect.
  const total = objectsResult.data?.total;
  if (
    objectsResult.isSuccess &&
    total !== undefined &&
    total > 0 &&
    pagination.offset >= total
  ) {
    pagination.setOffset(
      Math.floor((total - 1) / pagination.limit) * pagination.limit
    );
  }

  const handleSelectTag = (tagId: string | null) => {
    setSelectedTagId(tagId);
    // Only when there's a search to drop: clearing commits after the
    // debounce, and that commit returns to page one, so an unneeded clear
    // would undo a page turn made in the meantime.
    if (pagination.search) pagination.setSearch("");
    pagination.setOffset(0);
  };

  const objects = objectsResult.data?.objects ?? [];

  return (
    <DataResult
      results={{ tags: tagsResult }}
      options={{
        tags: {
          renderError: (error) => (
            <Stack spacing={1} alignItems="flex-start">
              <StatusMessage variant="error" error={error} />
              <Button variant="text" onClick={() => void tagsResult.refetch()}>
                Retry
              </Button>
            </Stack>
          ),
        },
      }}
    >
      {(data) => {
        const payload = data.tags as unknown as EntityTagListResponsePayload;
        return (
          <SyncTotal
            total={objectsResult.data?.total}
            setTotal={pagination.setTotal}
          >
            <BrowseByTagUI
              tags={payload.entityTags.map((tag) => ({
                tag: { id: tag.id, name: tag.name, color: tag.color },
                count: Object.values(tag.usage ?? {}).reduce(
                  (a, b) => a + b,
                  0
                ),
              }))}
              selectedTagId={selectedTagId}
              onSelectTag={handleSelectTag}
              matches={objects.map((o) => ({
                ...o,
                href: detailHref(o.type, o.id),
              }))}
              matchesStatus={
                objectsResult.isError
                  ? "error"
                  : objectsResult.isLoading
                    ? "loading"
                    : "ready"
              }
              matchesToolbar={
                <PaginationToolbar {...pagination.toolbarProps} />
              }
              matchesFiltered={pagination.isFiltered}
            />
          </SyncTotal>
        );
      }}
    </DataResult>
  );
};
