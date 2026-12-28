import React from "react";

import { UpdatePortalResultBodySchema } from "@portalai/core/contracts";

import {
  RenameDialogUI,
  type RenameDialogUIProps,
} from "./RenameDialog.component";

export type RenamePinnedResultDialogProps = Omit<
  RenameDialogUIProps,
  "title" | "schema"
>;

export const RenamePinnedResultDialog: React.FC<
  RenamePinnedResultDialogProps
> = (props) => (
  <RenameDialogUI
    {...props}
    title="Rename Pinned Result"
    schema={UpdatePortalResultBodySchema}
  />
);
