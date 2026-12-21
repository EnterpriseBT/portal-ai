import React, { useState, useCallback } from "react";

import {
  type EntityGroupCreateRequestBody,
  type EntityGroupListRequestQuery,
  type EntityGroupListResponsePayload,
} from "@portalai/core/contracts";
import {
  DateTimeText,
  Box,
  Icon,
  IconName,
  EmptyState,
  PageHeader,
  CardList,
  DetailCard,
  GatedButton,
  MetadataList,
  Stack,
} from "@portalai/core/ui";
import type { ActionGate, ActionSuiteItem } from "@portalai/core/ui";
import type { DisplayZone } from "@portalai/core/utils";
import AddIcon from "@mui/icons-material/Add";
import DeleteIcon from "@mui/icons-material/Delete";
import { useNavigate } from "@tanstack/react-router";

import { CreateEntityGroupDialog } from "../components/CreateEntityGroupDialog.component";
import DataResult from "../components/DataResult.component";
import { DeleteEntityGroupDialog } from "../components/DeleteEntityGroupDialog.component";
import { EmptyResults } from "../components/EmptyResults.component";
import { emptyListHelp } from "../utils/empty-list-help.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { SyncTotal } from "../components/SyncTotal.component";
import { RouterLink } from "../components/RouterLink.component";
import {
  usePagination,
  PaginationToolbar,
} from "../components/PaginationToolbar.component";
import { decideActionGate } from "../utils/action-gate.util";
import { useCreateGate } from "../utils/use-create-gate.util";
import { sdk, queryKeys } from "../api/sdk";
import { toServerError } from "../utils/api.util";

// ── Data list component ─────────────────────────────────────────────

interface EntityGroupDataListProps {
  query: EntityGroupListRequestQuery;
  children: (data: ReturnType<typeof sdk.entityGroups.list>) => React.ReactNode;
}

const EntityGroupDataList: React.FC<EntityGroupDataListProps> = ({
  query,
  children,
}) => {
  const res = sdk.entityGroups.list(query);
  return <>{children(res)}</>;
};

// ── Entity Group card ────────────────────────────────────────────────

interface EntityGroupCardProps {
  group: EntityGroupListResponsePayload["entityGroups"][number];
  onDelete: () => void;
  zone: DisplayZone;
}

const EntityGroupCard: React.FC<EntityGroupCardProps> = ({
  group,
  onDelete,
  zone,
}) => {
  const actions: ActionSuiteItem[] = [
    {
      label: "Delete",
      icon: <DeleteIcon />,
      onClick: onDelete,
      color: "error" as const,
      // #689: the group's own delete.
      gate: decideActionGate({ allowed: group.capabilities.delete }),
    },
  ];

  return (
    // #794: the card opens its group through its title's link.
    <DetailCard
      title={group.name}
      href={`/entity-groups/${group.id}`}
      linkComponent={RouterLink}
      headingLevel={2}
      actions={actions}
    >
      <MetadataList
        items={[
          {
            label: "Description",
            value: group.description ?? "",
            hidden: !group.description,
          },
          {
            label: "Members",
            value: `${group.memberCount} ${group.memberCount === 1 ? "member" : "members"}`,
          },
          {
            label: "Created",
            value: (
              <DateTimeText
                value={group.created}
                zone={zone}
                precision="date"
                variant="absolute-bare"
              />
            ),
          },
        ]}
      />
    </DetailCard>
  );
};

// ── Entity Groups list view (pure UI) ──────────────────────────────

export interface EntityGroupsViewUIProps {
  onCreateGroup: () => void;
  onDeleteGroup: (
    group: EntityGroupListResponsePayload["entityGroups"][number]
  ) => void;
  /** How Create renders for this caller (#689). */
  createGate: ActionGate;
  /** The zone each group's created date is in (#1407). */
  zone: DisplayZone;
}

export const EntityGroupsViewUI: React.FC<EntityGroupsViewUIProps> = ({
  zone,
  onCreateGroup,
  onDeleteGroup,
  createGate,
}) => {
  const navigate = useNavigate();
  const createButton =
    createGate.kind === "hide" ? undefined : (
      <GatedButton
        variant="contained"
        startIcon={<AddIcon />}
        onClick={onCreateGroup}
        gate={createGate}
      >
        Create Group
      </GatedButton>
    );

  const pagination = usePagination({
    sortFields: [
      { field: "name", label: "Name" },
      { field: "created", label: "Created" },
    ],
    defaultSortBy: "name",
    defaultSortOrder: "asc",
  });

  return (
    <Box>
      <Stack spacing={4}>
        <PageHeader
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Entity Groups" },
          ]}
          onNavigate={(href) => navigate({ to: href })}
          title="Entity Groups"
          icon={<Icon name={IconName.Hub} />}
          primaryAction={createButton}
        />

        <PaginationToolbar {...pagination.toolbarProps} />

        <Box>
          <EntityGroupDataList
            query={
              {
                ...pagination.queryParams,
                include: "memberCount",
              } as EntityGroupListRequestQuery
            }
          >
            {(listResult) => (
              <SyncTotal
                total={listResult.data?.total}
                setTotal={pagination.setTotal}
              >
                <DataResult results={{ list: listResult }}>
                  {(data) => {
                    const list =
                      data.list as unknown as EntityGroupListResponsePayload;
                    if (list.entityGroups.length === 0) {
                      const hasActiveFilters = pagination.isFiltered;
                      return hasActiveFilters ? (
                        <EmptyResults />
                      ) : (
                        <EmptyState
                          icon={<Icon name={IconName.Hub} />}
                          title="No entity groups found"
                          {...emptyListHelp("entityGroups")}
                        />
                      );
                    }

                    return (
                      <CardList aria-label="Entity groups">
                        {list.entityGroups.map((group) => (
                          <EntityGroupCard
                            key={group.id}
                            group={group}
                            zone={zone}
                            onDelete={() => onDeleteGroup(group)}
                          />
                        ))}
                      </CardList>
                    );
                  }}
                </DataResult>
              </SyncTotal>
            )}
          </EntityGroupDataList>
        </Box>
      </Stack>
    </Box>
  );
};

// ── Container (wires hooks) ─────────────────────────────────────────

export const EntityGroupsView: React.FC = () => {
  const zone = useViewerTimeZone();
  // #708: Create decides from the create route's own check.
  const createGate = useCreateGate(
    "entity_group",
    "Ask for access to create entity groups"
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState<
    EntityGroupListResponsePayload["entityGroups"][number] | null
  >(null);

  const createMutation = sdk.entityGroups.create();
  const deleteMutation = sdk.entityGroups.delete(deletingGroup?.id ?? "");
  const impactQuery = sdk.entityGroups.impact(deletingGroup?.id ?? "", {
    enabled: !!deletingGroup,
  });

  const handleOpenCreate = useCallback(() => {
    setCreateOpen(true);
  }, []);

  const handleCreateClose = useCallback(() => {
    setCreateOpen(false);
  }, []);

  const handleCreateSubmit = useCallback(
    (body: EntityGroupCreateRequestBody) => {
      createMutation.mutate(body, {
        invalidate: [queryKeys.entityGroups.root],
        onSuccess: handleCreateClose,
      });
    },
    [createMutation, handleCreateClose]
  );

  const handleDeleteGroup = useCallback(
    (group: EntityGroupListResponsePayload["entityGroups"][number]) => {
      setDeletingGroup(group);
    },
    []
  );

  const handleDeleteClose = useCallback(() => {
    setDeletingGroup(null);
  }, []);

  const handleDeleteConfirm = useCallback(() => {
    deleteMutation.mutate(undefined as unknown as void, {
      invalidate: [queryKeys.entityGroups.root],
      onSuccess: () => setDeletingGroup(null),
    });
  }, [deleteMutation]);

  return (
    <>
      <EntityGroupsViewUI
        zone={zone}
        onCreateGroup={handleOpenCreate}
        onDeleteGroup={handleDeleteGroup}
        createGate={createGate}
      />

      <CreateEntityGroupDialog
        open={createOpen}
        onClose={() => {
          createMutation.reset();
          handleCreateClose();
        }}
        onSubmit={handleCreateSubmit}
        isPending={createMutation.isPending}
        serverError={toServerError(createMutation.error)}
      />

      <DeleteEntityGroupDialog
        open={!!deletingGroup}
        onClose={() => {
          deleteMutation.reset();
          handleDeleteClose();
        }}
        entityGroupName={deletingGroup?.name ?? ""}
        onConfirm={handleDeleteConfirm}
        isPending={deleteMutation.isPending}
        impact={impactQuery.data ?? null}
        isLoadingImpact={impactQuery.isLoading && !!deletingGroup}
        serverError={toServerError(deleteMutation.error)}
      />
    </>
  );
};
