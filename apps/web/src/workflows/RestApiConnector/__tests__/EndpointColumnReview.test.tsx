import "@testing-library/jest-dom";
import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

import {
  render,
  screen,
  expectNoAxeViolations,
} from "../../../__tests__/test-utils";

import { EndpointColumnReviewUI } from "../EndpointColumnReview.component";
import type { EndpointColumnReviewUIProps } from "../EndpointColumnReview.component";
import type { SearchResult } from "../../../api/types";

function makeColumnDefinitionSearchStub(): SearchResult {
  return {
    onSearch: jest.fn(async () => []),
    onSearchPending: false,
    onSearchError: null,
    getById: jest.fn(async () => null),
    getByIdPending: false,
    getByIdError: null,
    labelMap: {},
  };
}

function makeProps(
  overrides: Partial<EndpointColumnReviewUIProps> = {}
): EndpointColumnReviewUIProps {
  return {
    endpointKey: "users",
    endpointLabel: "Users",
    state: { kind: "idle" },
    rows: [],
    errors: {},
    onChange: jest.fn(),
    onAdoptSuggestion: jest.fn(),
    onAddRow: jest.fn(),
    onRemoveRow: jest.fn(),
    columnDefinitionSearch: makeColumnDefinitionSearchStub(),
    ...overrides,
  };
}

describe("EndpointColumnReviewUI — state rendering", () => {
  it("renders the loading spinner when state.kind === 'loading'", () => {
    render(
      <EndpointColumnReviewUI {...makeProps({ state: { kind: "loading" } })} />
    );
    expect(screen.getByText(/probing endpoint/i)).toBeInTheDocument();
  });

  it("renders the success state with the degradation banner + records-scanned hint", () => {
    render(
      <EndpointColumnReviewUI
        {...makeProps({
          state: {
            kind: "success",
            degradation: "llm-failed",
            recordsScanned: 12,
          },
        })}
      />
    );
    expect(screen.getByText(/AI suggestions unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/scanned 12 records/i)).toBeInTheDocument();
  });

  it("names the models that matched the fields under the scan count (#1180)", async () => {
    const { container } = render(
      <EndpointColumnReviewUI
        {...makeProps({
          state: {
            kind: "success",
            degradation: null,
            recordsScanned: 3,
            attribution: (
              <span>Suggested by Claude Haiku 4.5 · Portals AI</span>
            ),
          },
        })}
      />
    );
    expect(
      screen.getByText("Suggested by Claude Haiku 4.5 · Portals AI")
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("renders the error state with a FormAlert", () => {
    render(
      <EndpointColumnReviewUI
        {...makeProps({
          state: {
            kind: "error",
            serverError: { code: "REST_API_AUTH_FAILED", message: "401" },
          },
        })}
      />
    );
    expect(screen.getByText(/REST_API_AUTH_FAILED/)).toBeInTheDocument();
    expect(screen.getByText(/didn.t complete/i)).toBeInTheDocument();
  });

  it("renders the empty-records state hint", () => {
    render(
      <EndpointColumnReviewUI {...makeProps({ state: { kind: "empty" } })} />
    );
    expect(screen.getByText(/probe returned no records/i)).toBeInTheDocument();
  });

  it("renders the idle-state hint when no probe has run yet", () => {
    render(<EndpointColumnReviewUI {...makeProps()} />);
    expect(
      screen.getByText(/we.?ll probe it for inferred columns/i)
    ).toBeInTheDocument();
  });
});

describe("EndpointColumnReviewUI — Re-probe button", () => {
  it("renders the Re-probe button when onReprobe is provided", () => {
    render(<EndpointColumnReviewUI {...makeProps({ onReprobe: jest.fn() })} />);
    expect(
      screen.getByRole("button", { name: /re-probe users/i })
    ).toBeInTheDocument();
  });

  it("disables Re-probe when reprobeDisabled is true", () => {
    render(
      <EndpointColumnReviewUI
        {...makeProps({
          onReprobe: jest.fn(),
          reprobeDisabled: true,
          reprobeDisabledHint: "Save first",
        })}
      />
    );
    expect(
      screen.getByRole("button", { name: /re-probe users/i })
    ).toBeDisabled();
  });

  it("calls onReprobe when clicked", async () => {
    const onReprobe = jest.fn();
    render(<EndpointColumnReviewUI {...makeProps({ onReprobe })} />);
    await userEvent.click(
      screen.getByRole("button", { name: /re-probe users/i })
    );
    expect(onReprobe).toHaveBeenCalled();
  });
});

describe("EndpointColumnReviewUI — accessibility", () => {
  it("has no axe violations in the success state", async () => {
    const { container } = render(
      <EndpointColumnReviewUI
        {...makeProps({
          state: {
            kind: "success",
            degradation: "llm-failed",
            recordsScanned: 12,
          },
          rows: [
            {
              sourceField: "email",
              normalizedKey: "email",
              required: true,
              samples: ["a@example.com"],
              columnDefinitionId: null,
              suggestion: {
                columnDefinitionId: "cd-1",
                suggestedNormalizedKey: "user_email",
                suggestedSemanticType: "string",
                confidence: 0.85,
                rationale: "matches catalog entry 'email'",
              },
            },
          ],
          onReprobe: jest.fn(),
        })}
      />
    );
    await expectNoAxeViolations(container);
  });

  it("has no axe violations in the error state", async () => {
    const { container } = render(
      <EndpointColumnReviewUI
        {...makeProps({
          state: {
            kind: "error",
            serverError: { code: "REST_API_AUTH_FAILED", message: "401" },
          },
        })}
      />
    );
    await expectNoAxeViolations(container);
  });
});
