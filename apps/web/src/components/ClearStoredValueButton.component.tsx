import React from "react";

import { GatedButton, Icon, IconName, pendingGate } from "@portalai/core/ui";

export interface ClearStoredValueButtonProps {
  /** The field's label, so each button in a form has its own name. */
  fieldLabel: string;
  /** Whether the stored value is marked to be cleared on save. */
  cleared: boolean;
  onToggle: () => void;
  /** The form's save is in flight. */
  pending?: boolean;
}

/**
 * Marks a stored value its column can't read to be cleared on save, or
 * takes the mark back (#1410). The label names what pressing it does next,
 * and the accessible name adds the field so a form with several reads each.
 */
export const ClearStoredValueButton: React.FC<ClearStoredValueButtonProps> = ({
  fieldLabel,
  cleared,
  onToggle,
  pending = false,
}) => {
  const label = cleared ? "Keep stored value" : "Clear stored value";

  return (
    <GatedButton
      type="button"
      variant="text"
      size="small"
      color={cleared ? "primary" : "error"}
      startIcon={cleared ? undefined : <Icon name={IconName.Close} />}
      onClick={onToggle}
      gate={pendingGate(pending)}
      aria-label={`${label} of ${fieldLabel}`}
    >
      {label}
    </GatedButton>
  );
};
