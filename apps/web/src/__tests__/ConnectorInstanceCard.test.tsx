/**
 * #689: a Connected-tab card offers Delete only when the caller may delete
 * that connector instance.
 */
import { jest } from "@jest/globals";

import type { ConnectorInstanceCardUIProps } from "../components/ConnectorInstance.component";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

const { render, screen } = await import("./test-utils");
const { ConnectorInstanceCardUI } =
  await import("../components/ConnectorInstance.component");

const instance = (
  del: boolean
): ConnectorInstanceCardUIProps["connectorInstance"] => ({
  id: "ci-1",
  organizationId: "org-1",
  connectorDefinitionId: "cd-1",
  name: "Sales sheet",
  status: "active" as const,
  config: null,
  accountInfo: { identity: null, metadata: {} },
  lastSyncAt: null,
  lastErrorMessage: null,
  enabledCapabilityFlags: { read: true },
  created: Date.now(),
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  capabilities: { read: true, write: del, delete: del },
});

describe("ConnectorInstanceCardUI", () => {
  // #1070: a connector's tags, from the list's include=tags.
  it("shows the connector's tags, and no tag row without any", () => {
    const { rerender } = render(
      <ConnectorInstanceCardUI
        zone={NY}
        connectorInstance={{
          ...instance(true),
          tags: [
            {
              id: "tag-1",
              organizationId: "org-1",
              name: "Finance",
              color: "#2563EB",
              description: null,
              sourcePortalId: null,
              created: 1,
              createdBy: "user-1",
              updated: null,
              updatedBy: null,
              deleted: null,
              deletedBy: null,
            },
          ],
        }}
        onDelete={jest.fn()}
      />
    );
    expect(screen.getByText("Finance")).toBeInTheDocument();
    rerender(
      <ConnectorInstanceCardUI
        zone={NY}
        connectorInstance={instance(true)}
        onDelete={jest.fn()}
      />
    );
    expect(screen.queryByText("Tags")).toBeNull();
  });

  it("offers Delete when the caller may delete the instance", () => {
    render(
      <ConnectorInstanceCardUI
        zone={NY}
        connectorInstance={instance(true)}
        onDelete={jest.fn()}
      />
    );
    expect(screen.getByRole("button", { name: /delete/i })).toBeInTheDocument();
  });

  it("hides Delete without delete on the instance", () => {
    render(
      <ConnectorInstanceCardUI
        zone={NY}
        connectorInstance={instance(false)}
        onDelete={jest.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
    expect(screen.getByText("Sales sheet")).toBeInTheDocument();
  });
});

describe("ConnectorInstanceCardUI favorites (#1072)", () => {
  it("renders its title action beside the name", () => {
    const ci = instance(true);
    render(
      <ConnectorInstanceCardUI
        zone={NY}
        connectorInstance={ci}
        href={`/connectors/${ci.id}`}
        titleAction={
          <button
            type="button"
            aria-pressed="false"
          >{`Favorite ${ci.name}`}</button>
        }
      />
    );
    expect(
      screen.getByRole("button", { name: `Favorite ${ci.name}` })
    ).toBeInTheDocument();
  });
});
