import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { FileUploadRegionDrawingStepUI } from "../FileUploadRegionDrawingStep.component";
import {
  DEMO_WORKBOOK,
  ENTITY_OPTIONS,
  SAMPLE_REGIONS,
} from "../utils/file-upload-fixtures.util";
import type {
  EntityOption,
  RegionDraft,
  Workbook,
} from "../../../modules/RegionEditor";

const FIRST_SHEET_ID = DEMO_WORKBOOK.sheets[0].id;
const FIRST_REGION = SAMPLE_REGIONS[0];

const meta = {
  title: "Workflows/FileUploadConnector/FileUploadRegionDrawingStepUI",
  component: FileUploadRegionDrawingStepUI,
  parameters: { layout: "fullscreen" },
  tags: ["autodocs"],
  decorators: [
    (Story) => (
      <div style={{ padding: 16, display: "flex", flexDirection: "column" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    onActiveSheetChange: fn(),
    onSelectRegion: fn(),
    onRegionDraft: fn(),
    onRegionUpdate: fn(),
    onRegionDelete: fn(),
    onInterpret: fn(),
    entityOptions: ENTITY_OPTIONS,
  },
} satisfies Meta<typeof FileUploadRegionDrawingStepUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {
  name: "Empty — just-parsed workbook, no regions",
  args: {
    workbook: DEMO_WORKBOOK,
    regions: [],
    activeSheetId: FIRST_SHEET_ID,
    selectedRegionId: null,
    serverError: null,
  },
};

export const OneRegion_Valid: Story = {
  name: "One region drawn and bound — Interpret enabled",
  args: {
    workbook: DEMO_WORKBOOK,
    regions: [FIRST_REGION],
    activeSheetId: FIRST_REGION.sheetId,
    selectedRegionId: FIRST_REGION.id,
    serverError: null,
  },
};

const mergedSecondRegion: RegionDraft = {
  ...SAMPLE_REGIONS[1],
  targetEntityDefinitionId: FIRST_REGION.targetEntityDefinitionId,
  targetEntityLabel: FIRST_REGION.targetEntityLabel,
};

export const MultipleRegions_MergedEntity: Story = {
  name: "Two regions bound to the same entity — merge banner visible",
  args: {
    workbook: DEMO_WORKBOOK,
    regions: [FIRST_REGION, mergedSecondRegion],
    activeSheetId: FIRST_REGION.sheetId,
    selectedRegionId: mergedSecondRegion.id,
    serverError: null,
  },
};

const invalidRegion: RegionDraft = {
  id: "r_invalid_demo",
  sheetId: FIRST_SHEET_ID,
  bounds: { startRow: 0, endRow: 4, startCol: 0, endCol: 3 },
  headerAxes: ["row"],
  segmentsByAxis: { row: [{ kind: "field", positionCount: 4 }] },
  targetEntityDefinitionId: null,
};

export const InvalidRegion_AttemptedInterpret: Story = {
  name: "Invalid region — consumer-injected errors shown after Interpret click",
  args: {
    workbook: DEMO_WORKBOOK,
    regions: [invalidRegion],
    activeSheetId: invalidRegion.sheetId,
    selectedRegionId: invalidRegion.id,
    serverError: null,
    errors: {
      [invalidRegion.id]: {
        targetEntityDefinitionId: "Select an entity to bind this region to",
      },
    },
  },
};

export const ServerError: Story = {
  name: "Server error — Interpret request failed",
  args: {
    workbook: DEMO_WORKBOOK,
    regions: [FIRST_REGION],
    activeSheetId: FIRST_REGION.sheetId,
    selectedRegionId: FIRST_REGION.id,
    serverError: {
      message:
        "The interpreter service is temporarily unavailable. Please retry in a moment.",
      code: "INTERPRETER_UNAVAILABLE",
    },
  },
};

// #1480: a second spreadsheet whose "Sheet1" key is taken in the organization.
// Each tab's entity is labelled with the tab's name; "Sheet1" steps to the
// workbook name plus the tab, and "Q3-Sales" gets a valid key of its own.
const SHEET_ENTITY_WORKBOOK: Workbook = {
  sheets: [
    {
      id: "sheet_0_sheet1",
      name: "Sheet1",
      rowCount: 3,
      colCount: 2,
      cells: [
        ["email", "name"],
        ["ada@example.com", "Ada"],
        ["alan@example.com", "Alan"],
      ],
    },
    {
      id: "sheet_1_q3-sales",
      name: "Q3-Sales",
      rowCount: 3,
      colCount: 2,
      cells: [
        ["region", "amount"],
        ["West", 1200],
        ["East", 900],
      ],
    },
  ],
};

const SHEET_ENTITY_OPTIONS: EntityOption[] = [
  { value: "q3_forecast_sheet1", label: "Sheet1", source: "staged" },
  { value: "q3_sales", label: "Q3-Sales", source: "staged" },
];

const sheetEntityRegion: RegionDraft = {
  id: "r_sheet1",
  sheetId: "sheet_0_sheet1",
  bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 1 },
  headerAxes: ["row"],
  segmentsByAxis: { row: [{ kind: "field", positionCount: 2 }] },
  targetEntityDefinitionId: "q3_forecast_sheet1",
  targetEntityLabel: "Sheet1",
};

export const SheetEntityOptions: Story = {
  name: "Sheet entity options — tab names, with a taken Sheet1",
  args: {
    workbook: SHEET_ENTITY_WORKBOOK,
    regions: [sheetEntityRegion],
    activeSheetId: sheetEntityRegion.sheetId,
    selectedRegionId: sheetEntityRegion.id,
    serverError: null,
    entityOptions: SHEET_ENTITY_OPTIONS,
  },
};
