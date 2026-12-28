import React from "react";

import { UpdatePortalBodySchema } from "@portalai/core/contracts";

import {
  RenameDialogUI,
  type RenameDialogUIProps,
} from "./RenameDialog.component";

export type RenamePortalDialogProps = Omit<
  RenameDialogUIProps,
  "title" | "schema"
>;

export const RenamePortalDialog: React.FC<RenamePortalDialogProps> = (
  props
) => (
  <RenameDialogUI
    {...props}
    title="Rename Portal"
    schema={UpdatePortalBodySchema}
  />
);
