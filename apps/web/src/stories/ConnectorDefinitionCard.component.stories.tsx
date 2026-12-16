import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";
import type { ConnectorDefinition } from "@portalai/core/models";
import {
  ConnectorDefinitionCardUI,
  ConnectorDefinitionCardUIProps,
} from "../components/ConnectorDefinition.component";

const baseConnector: ConnectorDefinition = {
  id: "cd-001",
  created: Date.now(),
  createdBy: "system",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  slug: "salesforce",
  display: "Salesforce",
  category: "CRM",
  authType: "OAuth2",
  configSchema: null,
  capabilityFlags: { sync: true, read: true, write: true, push: true },
  isActive: true,
  version: "1.2.0",
};

const meta = {
  title: "Components/ConnectorDefinitionCardUI",
  component: ConnectorDefinitionCardUI,
  parameters: {
    layout: "centered",
  },
  tags: ["autodocs"],
  args: {
    onConnect: fn(),
  },
  decorators: [
    (Story) => (
      <div style={{ width: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ConnectorDefinitionCardUI>;

export default meta;
type Story = StoryObj<ConnectorDefinitionCardUIProps>;

export const Default: Story = {
  args: {
    connectorDefinition: baseConnector,
    canConnect: true,
  },
};

/** #689: a caller who can't create connector instances sees no Connect. */
export const CannotConnect: Story = {
  args: {
    connectorDefinition: baseConnector,
    canConnect: false,
  },
};

export const WithIcon: Story = {
  args: {
    connectorDefinition: {
      ...baseConnector,
      slug: "google-sheets",
      display: "Google Sheets",
      category: "File",
    },
    canConnect: true,
  },
};

/** #1276: a type the install doesn't offer: a disabled "Inactive" button
 *  whose tooltip says "Not available on this install". */
export const Inactive: Story = {
  args: {
    connectorDefinition: {
      ...baseConnector,
      slug: "google-sheets",
      display: "Google Sheets",
      category: "File",
      isActive: false,
    },
    canConnect: true,
  },
};

/** #1276: an inactive type, seen by a caller who can't connect: no button. */
export const InactiveCannotConnect: Story = {
  args: {
    connectorDefinition: {
      ...baseConnector,
      slug: "google-sheets",
      display: "Google Sheets",
      category: "File",
      isActive: false,
    },
    canConnect: false,
  },
};

export const ReadOnly: Story = {
  args: {
    connectorDefinition: {
      ...baseConnector,
      display: "Google BigQuery",
      slug: "bigquery",
      category: "Data Warehouse",
      authType: "OAuth2",
      capabilityFlags: { read: true },
      version: "2.0.0",
    },
  },
};

export const NoCapabilities: Story = {
  args: {
    connectorDefinition: {
      ...baseConnector,
      display: "CSV Upload",
      slug: "csv-upload",
      category: "File",
      authType: "None",
      capabilityFlags: {},
      version: "1.0.0",
    },
  },
};

export const AllFields: Story = {
  args: {
    connectorDefinition: {
      ...baseConnector,
      display: "PostgreSQL",
      slug: "postgresql",
      category: "Database",
      authType: "Connection String",
      capabilityFlags: { sync: true, read: true, write: true, push: true },
      version: "3.1.4",
    },
  },
};
