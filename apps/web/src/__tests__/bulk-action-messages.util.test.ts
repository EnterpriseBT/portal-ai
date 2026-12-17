import { describe, it, expect } from "@jest/globals";

import {
  bulkActionResultMessage,
  bulkActionStartedMessage,
} from "../utils/bulk-action-messages.util";

describe("bulk action messages (#1304)", () => {
  it("names the action and the count as it starts", () => {
    expect(bulkActionStartedMessage("entity_record.delete", 12_408)).toBe(
      "Deleting 12,408 records…"
    );
    expect(bulkActionStartedMessage("member.add_role", 1)).toBe(
      "Adding the role to 1 member…"
    );
  });

  it("reports what changed, and warns when rows were skipped or saved invalid", () => {
    expect(
      bulkActionResultMessage("entity_record.delete", {
        recordsSucceeded: 12_400,
        recordsSkipped: 8,
        recordsInvalid: 0,
      })
    ).toEqual({
      message: "Deleted 12,400 records, skipped 8",
      severity: "warning",
    });
    expect(
      bulkActionResultMessage("entity_record.edit", {
        recordsSucceeded: 3,
        recordsSkipped: 0,
        recordsInvalid: 1,
      }).message
    ).toBe("Updated 3 records, 1 saved invalid");
    expect(
      bulkActionResultMessage("invitation.revoke", {
        recordsSucceeded: 2,
        recordsSkipped: 0,
        recordsInvalid: 0,
      })
    ).toEqual({ message: "Revoked 2 invitations", severity: "success" });
  });
});
