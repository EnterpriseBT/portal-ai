import { z } from "zod";
import { tool } from "ai";

import {
  CuratedViewKeySchema,
  FilterExpressionSchema,
  descriptionField,
  filterSqlField,
  nameField,
  oneFilterMode,
} from "@portalai/core/contracts";

import { Tool } from "../../types/tools.js";
import { ApiCode } from "../../constants/api-codes.constants.js";
import { CuratedViewService } from "../../services/curated-view.service.js";
import type { PermissionContext } from "../../services/permission.service.js";
import { runViewTool, viewRef } from "./curated-view-tool.util.js";

const InputSchema = z
  .object({
    connectorEntityId: z
      .string()
      .min(1)
      .describe("Id of the connector entity the view reads"),
    key: CuratedViewKeySchema.describe(
      "Unique key for the view in the organization; it becomes the view's queryable name"
    ),
    label: nameField("Label").describe("Display name of the view"),
    description: descriptionField().nullable().optional(),
    filter: FilterExpressionSchema.nullable()
      .optional()
      .describe(
        "A structured row filter (a FilterGroup over columns by `normalizedKey`)"
      ),
    filterSql: filterSqlField()
      .nullable()
      .optional()
      .describe(
        "An advanced SQL row filter over columns by `normalizedKey`, instead of `filter`. Needs a plan with advanced view filters"
      ),
    columns: z
      .array(z.string().min(1))
      .optional()
      .describe(
        "The columns the view shows, by `normalizedKey` from `station_context`, in order; omit for all columns"
      ),
  })
  .strict()
  .superRefine(oneFilterMode);

/**
 * #645: create a curated view. The service checks the caller may create views
 * and read the entity; the view records this session as its provenance (#641).
 */
export class CuratedViewCreateTool extends Tool<typeof InputSchema> {
  slug = "curated_view_create";
  name = "curated_view_create";
  description =
    "Creates a curated view over one connector entity: a unique key, a label, optionally its columns (by `normalizedKey`) and a row filter (structured or advanced SQL, not both). Attach it with curated_view_attach to query it in this session. The user must be allowed to create views and read the entity.";

  get schema() {
    return InputSchema;
  }

  build(ctx: PermissionContext, portalId: string | null) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: (input) =>
        runViewTool(ApiCode.CURATED_VIEW_CREATE_FAILED, async () => {
          const { columns, ...body } = this.validate(input);
          const curatedView = await CuratedViewService.create(
            ctx,
            { ...body, columnKeys: columns },
            { sourcePortalId: portalId }
          );
          // #1156: a change card linking the new view.
          return {
            success: true as const,
            operation: "created" as const,
            entity: "curated view",
            items: [
              {
                entityId: curatedView.id,
                label: curatedView.label,
                ref: viewRef(curatedView.id),
              },
            ],
            curatedView,
          };
        }),
    });
  }
}
