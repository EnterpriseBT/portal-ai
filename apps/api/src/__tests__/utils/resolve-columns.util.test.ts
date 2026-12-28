/**
 * The two `resolveColumns` (the filter layer's and the import adapters') read
 * column definitions differently but must describe a column the same way.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockMappings = jest.fn<(id: string) => Promise<unknown[]>>();
const mockColDefs = jest.fn<() => Promise<unknown[]>>();

jest.unstable_mockModule(
  "../../db/repositories/field-mappings.repository.js",
  () => ({ fieldMappingsRepo: { findByConnectorEntityId: mockMappings } })
);
jest.unstable_mockModule(
  "../../db/repositories/column-definitions.repository.js",
  () => ({
    columnDefinitionsRepo: {
      findMany: mockColDefs,
      findById: async (id: string) =>
        ((await mockColDefs()) as { id: string }[]).find((c) => c.id === id),
    },
  })
);
jest.unstable_mockModule("../../db/repositories/units.repository.js", () => ({
  unitsRepo: { findMany: async () => [] },
}));
jest.unstable_mockModule(
  "../../db/repositories/connector-entities.repository.js",
  () => ({ connectorEntitiesRepo: {} })
);
jest.unstable_mockModule(
  "../../db/repositories/entity-records.repository.js",
  () => ({ entityRecordsRepo: {} })
);

const filterLayer = await import("../../utils/resolve-columns.util.js");
const importAdapters = await import("../../utils/adapter.util.js");

const AMOUNT = {
  id: "cd-amount",
  key: "amount",
  label: "Amount",
  type: "number",
  validationPattern: "^\\d+$",
  canonicalFormat: "0.00",
  scale: 2,
  unitCurrency: "USD",
  unitBuiltin: null,
  unitOrgUnitId: null,
};
const NAME = {
  ...AMOUNT,
  id: "cd-name",
  key: "name",
  label: "Name",
  type: "string",
  validationPattern: undefined,
  canonicalFormat: undefined,
};

beforeEach(() => {
  mockMappings.mockReset().mockResolvedValue([
    {
      columnDefinitionId: "cd-name",
      normalizedKey: "full_name",
      required: true,
    },
    {
      columnDefinitionId: "cd-amount",
      normalizedKey: "amount_usd",
      required: false,
      enumValues: ["1"],
      defaultValue: "0",
      format: "plain",
    },
    { columnDefinitionId: "cd-gone", normalizedKey: "gone", required: false },
  ]);
  mockColDefs.mockReset().mockResolvedValue([AMOUNT, NAME]);
});

describe.each([
  ["filter layer", () => filterLayer.resolveColumns("e1")],
  ["import adapters", () => importAdapters.resolveColumns("e1", "org-1")],
])("resolveColumns (%s)", (_name, resolve) => {
  it("joins each mapping to its definition in mapping order, skipping a missing one", async () => {
    const columns = await resolve();
    expect(columns).toEqual([
      {
        key: "name",
        label: "Name",
        type: "string",
        normalizedKey: "full_name",
        required: true,
        enumValues: null,
        defaultValue: null,
        format: null,
        validationPattern: null,
        canonicalFormat: null,
        scale: null,
        unit: null,
      },
      expect.objectContaining({
        key: "amount",
        type: "number",
        normalizedKey: "amount_usd",
        required: false,
        enumValues: ["1"],
        defaultValue: "0",
        format: "plain",
        validationPattern: "^\\d+$",
        canonicalFormat: "0.00",
        scale: 2,
      }),
    ]);
    expect(columns[1]!.unit).not.toBeNull();
  });

  it("returns nothing for an entity with no mappings", async () => {
    mockMappings.mockResolvedValue([]);
    await expect(resolve()).resolves.toEqual([]);
  });
});
