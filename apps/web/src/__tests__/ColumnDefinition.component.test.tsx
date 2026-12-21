import { jest } from "@jest/globals";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  ColumnDefinitionGetResponsePayload,
  ColumnDefinitionListResponsePayload,
} from "@portalai/core/contracts";
import type { ColumnDefinition } from "@portalai/core/models";
import type { ApiError } from "../utils";

type ListQuery = UseQueryResult<ColumnDefinitionListResponsePayload, ApiError>;
type GetQuery = UseQueryResult<ColumnDefinitionGetResponsePayload, ApiError>;

let currentListQuery: Partial<ListQuery> = {};
let currentGetQuery: Partial<GetQuery> = {};

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    columnDefinitions: {
      list: () => currentListQuery,
      get: () => currentGetQuery,
    },
  },
}));

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const {
  ColumnDefinitionDataList,
  ColumnDefinitionDataItem,
  ColumnDefinitionCardUI,
} = await import("../components/ColumnDefinition.component");
type ColumnDefinitionDataListProps =
  import("../components/ColumnDefinition.component").ColumnDefinitionDataListProps;
type ColumnDefinitionDataItemProps =
  import("../components/ColumnDefinition.component").ColumnDefinitionDataItemProps;

type Capabilities = { read: boolean; write: boolean; delete: boolean };

// List rows carry the caller's `capabilities` (#688).
const makeColumnDefinition = (
  overrides: Partial<ColumnDefinition> & { capabilities?: Capabilities } = {}
): ColumnDefinition & { capabilities: Capabilities } => ({
  capabilities: { read: true, write: true, delete: true },
  id: "cd-1",
  organizationId: "org-1",
  key: "first_name",
  label: "First Name",
  type: "string",
  description: null,
  validationPattern: null,
  validationMessage: null,
  canonicalFormat: null,
  system: false,
  geoRole: null,
  scale: null,
  unitCurrency: null,
  unitBuiltin: null,
  unitOrgUnitId: null,
  created: 1735689600000,
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  ...overrides,
});

describe("ColumnDefinitionDataList", () => {
  beforeEach(() => {
    currentListQuery = {};
  });

  it("should pass query result to children render prop", () => {
    const cd = makeColumnDefinition();
    currentListQuery = {
      data: { columnDefinitions: [cd], total: 1, limit: 10, offset: 0 },
      isSuccess: true,
    } as Partial<ListQuery>;

    const childrenFn = jest.fn((() => (
      <div>list-content</div>
    )) as ColumnDefinitionDataListProps["children"]);
    render(
      <ColumnDefinitionDataList
        query={{ limit: 20, offset: 0, sortBy: "created", sortOrder: "asc" }}
      >
        {childrenFn}
      </ColumnDefinitionDataList>
    );

    expect(childrenFn).toHaveBeenCalled();
    expect(screen.getByText("list-content")).toBeInTheDocument();
  });
});

describe("ColumnDefinitionDataItem", () => {
  beforeEach(() => {
    currentGetQuery = {};
  });

  it("should pass query result to children render prop", () => {
    const cd = makeColumnDefinition();
    currentGetQuery = {
      data: { columnDefinition: cd },
      isSuccess: true,
    } as Partial<GetQuery>;

    const childrenFn = jest.fn((() => (
      <div>item-content</div>
    )) as ColumnDefinitionDataItemProps["children"]);
    render(
      <ColumnDefinitionDataItem id="cd-1">
        {childrenFn}
      </ColumnDefinitionDataItem>
    );

    expect(childrenFn).toHaveBeenCalled();
    expect(screen.getByText("item-content")).toBeInTheDocument();
  });
});

describe("ColumnDefinitionCardUI", () => {
  it("should render label and type chip", () => {
    const cd = makeColumnDefinition({
      label: "Email Address",
      type: "string",
    });
    render(<ColumnDefinitionCardUI columnDefinition={cd} />);
    expect(screen.getByText("Email Address")).toBeInTheDocument();
    expect(screen.getByText("string")).toBeInTheDocument();
  });

  // #414: TYPE_COLOR had no `geometry` key, so a geometry column fell back to
  // the neutral grey chip every other unmapped type would have got. The chip
  // must now carry a real colour class, the same as any mapped type.
  it("should render a geometry type chip with a mapped colour", () => {
    const cd = makeColumnDefinition({ label: "Boundary", type: "geometry" });
    render(<ColumnDefinitionCardUI columnDefinition={cd} />);

    const chip = screen.getByText("geometry").closest(".MuiChip-root");
    expect(chip).toBeInTheDocument();
    expect(chip?.className).not.toContain("colorDefault");
    expect(chip?.className).toContain("colorSuccess");
  });

  it("should render key in monospace and description", () => {
    const cd = makeColumnDefinition({
      key: "email_address",
      description: "User email",
    });
    render(<ColumnDefinitionCardUI columnDefinition={cd} />);
    expect(screen.getByText("email_address")).toBeInTheDocument();
    expect(screen.getByText("User email")).toBeInTheDocument();
  });

  it("should not render validationPattern or canonicalFormat on the card", () => {
    const cd = makeColumnDefinition({
      validationPattern: "^\\d{4}-\\d{2}-\\d{2}$",
      canonicalFormat: "yyyy-MM-dd",
    });
    render(<ColumnDefinitionCardUI columnDefinition={cd} />);
    expect(
      screen.queryByText("^\\d{4}-\\d{2}-\\d{2}$")
    ).not.toBeInTheDocument();
    expect(screen.queryByText("yyyy-MM-dd")).not.toBeInTheDocument();
  });

  // #794: a card that navigates links its title; without href it's text.
  it("links its title to href", () => {
    const cd = makeColumnDefinition();
    render(
      <ColumnDefinitionCardUI
        columnDefinition={cd}
        href={`/column-definitions/${cd.id}`}
      />
    );
    expect(screen.getByRole("link", { name: "First Name" })).toHaveAttribute(
      "href",
      `/column-definitions/${cd.id}`
    );
  });

  it("is not a link without href", () => {
    const cd = makeColumnDefinition();
    render(<ColumnDefinitionCardUI columnDefinition={cd} />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("renders a Custom chip and a Delete action for non-system rows", () => {
    const cd = makeColumnDefinition({ system: false });
    render(
      <ColumnDefinitionCardUI columnDefinition={cd} onDelete={jest.fn()} />
    );
    expect(screen.getByText("Custom")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /delete/i })).toBeInTheDocument();
  });

  it("renders no Delete on a custom row the caller can't delete (#689)", () => {
    const cd = makeColumnDefinition({
      system: false,
      capabilities: { read: true, write: false, delete: false },
    });
    render(
      <ColumnDefinitionCardUI columnDefinition={cd} onDelete={jest.fn()} />
    );
    expect(
      screen.queryByRole("button", { name: /delete/i })
    ).not.toBeInTheDocument();
  });

  it("renders a System chip and NO Delete action for system rows", () => {
    const cd = makeColumnDefinition({ system: true });
    render(
      <ColumnDefinitionCardUI columnDefinition={cd} onDelete={jest.fn()} />
    );
    expect(screen.getByText("System")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /delete/i })
    ).not.toBeInTheDocument();
  });

  it("has no axe violations as a linked custom card with Delete", async () => {
    const cd = makeColumnDefinition({
      system: false,
      description: "User email",
    });
    const { container } = render(
      <ColumnDefinitionCardUI
        columnDefinition={cd}
        href={`/column-definitions/${cd.id}`}
        onDelete={jest.fn()}
      />
    );
    await expectNoAxeViolations(container);
  });
});
