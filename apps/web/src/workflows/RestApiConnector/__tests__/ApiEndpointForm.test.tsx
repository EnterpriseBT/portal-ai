import "@testing-library/jest-dom";
import React from "react";
import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

import {
  render,
  screen,
  waitFor,
  fireEvent,
  pressEnter,
  expectNoAxeViolations,
} from "../../../__tests__/test-utils";

import {
  ApiEndpointForm,
  EMPTY_DRAFT,
  type EndpointDraft,
} from "../ApiEndpointForm.component";
import { EMPTY_PAGINATION_DRAFT } from "../utils/rest-api-validation.util";
import { newKeyValueRow } from "../../../utils/key-value-rows.util";
import { itKeepsTheKeyFollowingTheLabel } from "../../../__tests__/key-follows-label.util";

function makeDraft(overrides: Partial<EndpointDraft> = {}): EndpointDraft {
  return {
    ...EMPTY_DRAFT,
    pagination: { ...EMPTY_PAGINATION_DRAFT },
    ...overrides,
  };
}

describe("ApiEndpointForm — bodyTemplate visibility", () => {
  it("hides the body template field when method is GET", () => {
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    expect(screen.queryByLabelText(/body template/i)).not.toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("shows the body template field when method is switched to POST", async () => {
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    await userEvent.click(screen.getByLabelText(/^method/i));
    await userEvent.click(
      await screen.findByRole("option", { name: /^post$/i })
    );
    expect(screen.getByLabelText(/body template/i)).toBeInTheDocument();
  });

  it("clears the body template when method flips back to GET", async () => {
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({ method: "POST", bodyTemplate: '{"q":1}' })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
      />
    );
    expect(screen.getByLabelText(/body template/i)).toHaveValue('{"q":1}');

    await userEvent.click(screen.getByLabelText(/^method/i));
    await userEvent.click(
      await screen.findByRole("option", { name: /^get$/i })
    );

    // Field is gone (GET hides it).
    expect(screen.queryByLabelText(/body template/i)).not.toBeInTheDocument();

    // Flip back to POST — the textarea should be empty (no leaked value).
    await userEvent.click(screen.getByLabelText(/^method/i));
    await userEvent.click(
      await screen.findByRole("option", { name: /^post$/i })
    );
    expect(screen.getByLabelText(/body template/i)).toHaveValue("");
  });
});

describe("ApiEndpointForm — placeholder linting", () => {
  it("rejects submit when bodyTemplate references an unknown placeholder", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
          method: "POST",
          bodyTemplate: "{{lastSyncAt}}",
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() =>
      expect(
        screen.getByText(/unknown template variable "lastsyncat"/i)
      ).toBeInTheDocument()
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("accepts submit when bodyTemplate uses only known placeholders", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
          method: "POST",
          bodyTemplate: '{"page":{{pageNumber}}}',
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const submitted = onSubmit.mock.calls[0]![0] as EndpointDraft;
    expect(submitted.bodyTemplate).toBe('{"page":{{pageNumber}}}');
  });
});

describe("ApiEndpointForm — pagination", () => {
  it("renders the pagination strategy dropdown", () => {
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByLabelText(/pagination strategy/i)).toBeInTheDocument();
  });

  it("submits with the user-selected pagination strategy", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
          pagination: {
            ...EMPTY_PAGINATION_DRAFT,
            strategy: "cursor",
            cursorParam: "cursor",
            cursorPlacement: "query",
            cursorResponsePath: "meta.next",
          },
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const submitted = onSubmit.mock.calls[0]![0] as EndpointDraft;
    expect(submitted.pagination.strategy).toBe("cursor");
  });
});

describe("ApiEndpointForm — autofocus", () => {
  it("focuses the Entity label field when the modal opens", async () => {
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    await waitFor(() => {
      expect(screen.getByLabelText(/entity label/i)).toHaveFocus();
    });
  });
});

describe("ApiEndpointForm — Preview button", () => {
  it("is disabled until both Path and Method are filled in", async () => {
    const onPreview = jest
      .fn<
        (draft: EndpointDraft) => Promise<{ body: unknown; truncated: boolean }>
      >()
      .mockResolvedValue({ body: null, truncated: false });
    render(
      <ApiEndpointForm
        open
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
      />
    );
    // Initial draft has empty Path → button disabled.
    expect(
      screen.getByRole("button", { name: /preview endpoint response/i })
    ).toBeDisabled();

    // Fill in path → button becomes enabled (method defaults to GET).
    await userEvent.type(screen.getByLabelText(/^path$/i), "/users");
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /preview endpoint response/i })
      ).not.toBeDisabled();
    });
  });

  it("invokes onPreview with the current draft when clicked", async () => {
    const onPreview = jest
      .fn<
        (draft: EndpointDraft) => Promise<{ body: unknown; truncated: boolean }>
      >()
      .mockResolvedValue({ body: { ok: true }, truncated: false });

    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
      />
    );

    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );

    await waitFor(() => expect(onPreview).toHaveBeenCalledTimes(1));
    const submitted = onPreview.mock.calls[0]![0];
    expect(submitted.path).toBe("/users");
    expect(submitted.method).toBe("GET");
  });

  it("renders the raw response body in the preview pane on success", async () => {
    const onPreview = jest
      .fn<
        (draft: EndpointDraft) => Promise<{ body: unknown; truncated: boolean }>
      >()
      .mockResolvedValue({
        body: { data: { items: [{ id: "x", name: "Sample" }] } },
        truncated: false,
      });

    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
      />
    );

    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );

    await waitFor(() => {
      expect(screen.getByTestId("preview-raw")).toHaveTextContent(/"items"/);
    });
    expect(screen.getByTestId("preview-raw")).toHaveTextContent(/Sample/);
  });

  it("surfaces the preview error in an Alert when the SDK call rejects", async () => {
    const onPreview = jest
      .fn<
        (draft: EndpointDraft) => Promise<{ body: unknown; truncated: boolean }>
      >()
      .mockRejectedValue(new Error("Upstream unreachable"));

    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
      />
    );

    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /upstream unreachable/i
      );
    });
  });
});

describe("ApiEndpointForm — records source radio (mutual exclusion)", () => {
  it("renders Records path by default and hides the transform editor", () => {
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByRole("radio", { name: /records path/i })).toBeChecked();
    expect(
      screen.getByRole("textbox", { name: /records path/i })
    ).toBeInTheDocument();
    expect(screen.queryByTestId("transform-editor")).not.toBeInTheDocument();
  });

  it("opens in Advanced mode when an existing draft carries a transform", () => {
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
          transform: "data.items",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
      />
    );
    expect(screen.getByRole("radio", { name: /advanced/i })).toBeChecked();
    expect(screen.getByTestId("transform-editor")).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: /records path/i })
    ).not.toBeInTheDocument();
  });

  it("switching the radio swaps which input is rendered and clears the other", async () => {
    // `delay: null` removes the inter-event event-loop yields the direct
    // userEvent API applies; under a loaded CI runner those yields balloon
    // ~10x and trip the test timeout (the test is correct, just slow).
    const user = userEvent.setup({ delay: null });
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
          recordsPath: "data.items",
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );

    // Starts on recordsPath.
    expect(screen.getByRole("radio", { name: /records path/i })).toBeChecked();

    // Switch to Advanced.
    await user.click(screen.getByRole("radio", { name: /advanced/i }));
    expect(screen.getByRole("radio", { name: /advanced/i })).toBeChecked();
    expect(
      screen.queryByRole("textbox", { name: /records path/i })
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("transform-editor")).toBeInTheDocument();

    // Submit — recordsPath should have been cleared on the toggle.
    await user.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const submitted = onSubmit.mock.calls[0]![0] as EndpointDraft;
    expect(submitted.recordsPath).toBe("");
  }, 15000);
});

// ── AI suggest wiring ────────────────────────────────────────────────

describe("ApiEndpointForm — Suggest button + onSuggest wiring", () => {
  type OnSuggest = NonNullable<
    React.ComponentProps<typeof ApiEndpointForm>["onSuggest"]
  >;
  type SuggestResult = Awaited<ReturnType<OnSuggest>>;

  const makeOnPreview = (body: unknown) =>
    jest
      .fn<
        (draft: EndpointDraft) => Promise<{ body: unknown; truncated: boolean }>
      >()
      .mockResolvedValue({ body, truncated: false });

  it("does not render the Suggest button in recordsPath mode", () => {
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    expect(
      screen.queryByRole("button", { name: /^suggest$/i })
    ).not.toBeInTheDocument();
  });

  it("renders Suggest in transform mode, disabled until Preview captures a sample", async () => {
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "u",
          label: "U",
          path: "/x",
          transform: "data.items",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
      />
    );
    expect(screen.getByRole("button", { name: /^suggest$/i })).toBeDisabled();
  });

  it("enables Suggest after a successful Preview, then replaces the textarea on success", async () => {
    const onPreview = makeOnPreview({ data: { items: [{ id: 1 }] } });
    const onSuggest = jest.fn<OnSuggest>().mockResolvedValue({
      expression: "data.items",
      warning: null,
    } as SuggestResult);

    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "u",
          label: "U",
          path: "/x",
          transform: "stale",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
        onSuggest={onSuggest}
      />
    );

    // Initially disabled.
    expect(screen.getByRole("button", { name: /^suggest$/i })).toBeDisabled();

    // Click Preview to capture a sample response.
    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^suggest$/i })
      ).not.toBeDisabled()
    );

    await userEvent.click(screen.getByRole("button", { name: /^suggest$/i }));

    await waitFor(() => expect(onSuggest).toHaveBeenCalledTimes(1));
    const arg = onSuggest.mock.calls[0]![0];
    expect(arg.sampleResponse).toEqual({ data: { items: [{ id: 1 }] } });
    expect(arg.promptHint).toBeUndefined();

    // Textarea is replaced.
    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: /transform expression/i })
      ).toHaveValue("data.items");
    });
  });

  it("labels the suggestion with its model until the expression is edited (#1180)", async () => {
    const onPreview = makeOnPreview({ data: { items: [{ id: 1 }] } });
    const onSuggest = jest.fn<OnSuggest>().mockResolvedValue({
      expression: "data.items",
      warning: null,
      model: {
        modelId: "claude-haiku-4-5-20251001",
        displayName: "Claude Haiku 4.5",
        account: "platform",
      },
    } as SuggestResult);

    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "u",
          label: "U",
          path: "/x",
          transform: "stale",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
        onSuggest={onSuggest}
      />
    );

    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^suggest$/i })
      ).not.toBeDisabled()
    );
    await userEvent.click(screen.getByRole("button", { name: /^suggest$/i }));

    expect(
      await screen.findByRole("link", {
        name: /Suggested by Claude Haiku 4\.5 · Portals AI/,
      })
    ).toBeInTheDocument();

    fireEvent.change(
      screen.getByRole("textbox", { name: /transform expression/i }),
      { target: { value: "data.items[0]" } }
    );
    expect(
      screen.queryByRole("link", { name: /Suggested by/ })
    ).not.toBeInTheDocument();
  });

  it("drops the suggestion's label when switching away from transform mode (#1180)", async () => {
    const onPreview = makeOnPreview({ data: { items: [{ id: 1 }] } });
    const onSuggest = jest.fn<OnSuggest>().mockResolvedValue({
      expression: "data.items",
      warning: null,
      model: {
        modelId: "claude-haiku-4-5-20251001",
        displayName: "Claude Haiku 4.5",
        account: "platform",
      },
    } as SuggestResult);
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "u",
          label: "U",
          path: "/x",
          transform: "x",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
        onSuggest={onSuggest}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^suggest$/i })
      ).not.toBeDisabled()
    );
    await userEvent.click(screen.getByRole("button", { name: /^suggest$/i }));
    await screen.findByRole("link", { name: /Suggested by/ });

    await userEvent.click(screen.getByRole("radio", { name: /records path/i }));
    await userEvent.click(screen.getByRole("radio", { name: /transform/i }));
    expect(
      screen.queryByRole("link", { name: /Suggested by/ })
    ).not.toBeInTheDocument();
  });

  it("passes the trimmed hint via onSuggest's input arg", async () => {
    const onPreview = makeOnPreview({ data: {} });
    const onSuggest = jest.fn<OnSuggest>().mockResolvedValue({
      expression: "data",
      warning: null,
    } as SuggestResult);

    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "u",
          label: "U",
          path: "/x",
          transform: "stale",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
        onSuggest={onSuggest}
      />
    );

    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^suggest$/i })
      ).not.toBeDisabled()
    );

    // fireEvent.change instead of userEvent.type: the test only cares
    // that the hint round-trips through onSuggest with whitespace
    // trimmed; userEvent.type's per-keystroke rerender (32 chars × ~30
    // ms each on a slow CI runner) was tripping the test
    // timeout.
    fireEvent.change(
      screen.getByRole("textbox", { name: /suggestion hint/i }),
      { target: { value: "  one row per order line item  " } }
    );
    await userEvent.click(screen.getByRole("button", { name: /^suggest$/i }));

    await waitFor(() => expect(onSuggest).toHaveBeenCalledTimes(1));
    expect(onSuggest.mock.calls[0]![0].promptHint).toBe(
      "one row per order line item"
    );
  });

  it("surfaces a validation warning in the TransformEditor alert", async () => {
    const onPreview = makeOnPreview({ data: {} });
    const onSuggest = jest.fn<OnSuggest>().mockResolvedValue({
      expression: "data.items",
      warning: {
        kind: "validation-failed",
        message: "the expression returned 0 records",
      },
    } as SuggestResult);

    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "u",
          label: "U",
          path: "/x",
          transform: "stale",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
        onSuggest={onSuggest}
      />
    );

    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^suggest$/i })
      ).not.toBeDisabled()
    );
    await userEvent.click(screen.getByRole("button", { name: /^suggest$/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/the expression returned 0 records/i)
      ).toBeInTheDocument();
    });
  });

  it("clears the validation warning when the user edits the transform textarea", async () => {
    const onPreview = makeOnPreview({ data: {} });
    const onSuggest = jest.fn<OnSuggest>().mockResolvedValue({
      expression: "data.items",
      warning: {
        kind: "validation-failed",
        message: "the expression returned 0 records",
      },
    } as SuggestResult);

    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "u",
          label: "U",
          path: "/x",
          transform: "stale",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
        onSuggest={onSuggest}
      />
    );

    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^suggest$/i })
      ).not.toBeDisabled()
    );
    await userEvent.click(screen.getByRole("button", { name: /^suggest$/i }));
    await waitFor(() =>
      expect(
        screen.getByText(/the expression returned 0 records/i)
      ).toBeInTheDocument()
    );

    // User edits the textarea — warning should clear. `delay: null` drops the
    // per-keystroke event-loop yields so the typing doesn't push the test past
    // the timeout under CI load (#362).
    await userEvent.type(
      screen.getByRole("textbox", { name: /transform expression/i }),
      "_edited",
      { delay: null }
    );
    await waitFor(() => {
      expect(
        screen.queryByText(/the expression returned 0 records/i)
      ).not.toBeInTheDocument();
    });
  });

  it("renders the suggester FormAlert when onSuggest rejects", async () => {
    const onPreview = makeOnPreview({ data: {} });
    const onSuggest = jest.fn<OnSuggest>().mockRejectedValue(
      Object.assign(new Error("Haiku timed out"), {
        code: "REST_API_TRANSFORM_SUGGEST_FAILED",
      })
    );

    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "u",
          label: "U",
          path: "/x",
          transform: "stable",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
        onPreview={onPreview}
        onSuggest={onSuggest}
      />
    );

    await userEvent.click(
      screen.getByRole("button", { name: /preview endpoint response/i })
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^suggest$/i })
      ).not.toBeDisabled()
    );
    await userEvent.click(screen.getByRole("button", { name: /^suggest$/i }));

    await waitFor(() => {
      expect(screen.getByText(/haiku timed out/i)).toBeInTheDocument();
    });
    expect(
      screen.getByText(/rest_api_transform_suggest_failed/i)
    ).toBeInTheDocument();

    // Transform value should be unchanged from the initial.
    expect(
      screen.getByRole("textbox", { name: /transform expression/i })
    ).toHaveValue("stable");
  });
});

// #458 — the optional "Record total" probe section: a separate count request
// (query-param overrides + a dotted response path) that gives the sync
// progress meter its denominator.
describe("ApiEndpointForm — record total probe (#458)", () => {
  it("renders the two probe fields with the ArcGIS example in the helper copy", () => {
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByText(/count query parameters/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/count response path/i)).toBeInTheDocument();
    expect(screen.getByText("returnCountOnly")).toBeInTheDocument();
  });

  it("submitted draft carries the probe fields", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "parcels",
          label: "Parcels",
          path: "/query",
          totalCountParams: [newKeyValueRow("returnCountOnly", "true")],
          totalCountPath: "count",
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const submitted = onSubmit.mock.calls[0]![0] as EndpointDraft;
    expect(submitted.totalCountParams.map((r) => [r.key, r.value])).toEqual([
      ["returnCountOnly", "true"],
    ]);
    expect(submitted.totalCountPath).toBe("count");
  });

  it("blocks submit when count params are set without a response path", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "parcels",
          label: "Parcels",
          path: "/query",
          totalCountParams: [newKeyValueRow("returnCountOnly", "true")],
          totalCountPath: "",
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() =>
      expect(screen.getByText(/response path is required/i)).toBeInTheDocument()
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("an untouched probe section submits cleanly", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({ key: "users", label: "Users", path: "/users" })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });
});

// #789: a real Enter in a field submits the endpoint, exactly like Save.
describe("ApiEndpointForm — Enter", () => {
  it("submits on a real Enter in a field", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({ key: "users", label: "Users", path: "/users" })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await pressEnter(screen.getByRole("textbox", { name: /entity key/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  });
});

// #808: query params are rows in a table, never typed into Path.
describe("ApiEndpointForm — query parameters (#808)", () => {
  const named = (submitted: EndpointDraft) =>
    submitted.queryParams.map((r) => [r.key, r.value]);

  it("splits a pasted query string into decoded rows and a clean path", async () => {
    const user = userEvent.setup({ delay: null });
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    // The dialog auto-focuses Entity label; let it land so it can't blur Path.
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: /entity label/i })
      ).toHaveFocus()
    );
    const path = screen.getByRole("textbox", { name: /^path$/i });
    await user.click(path);
    await user.paste("/foo/bar?fooz=baz&foot=b%26t");

    expect(path).toHaveValue("/foo/bar");
    expect(screen.getByRole("textbox", { name: "Key 1" })).toHaveValue("fooz");
    expect(screen.getByRole("textbox", { name: "Value 2" })).toHaveValue("b&t");
    expect(screen.getByTestId("request-preview")).toHaveTextContent(
      "/foo/bar?fooz=baz&foot=b%26t"
    );
  });

  it("splits a typed query string when Path loses focus", async () => {
    const user = userEvent.setup({ delay: null });
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    // The dialog auto-focuses Entity label; let it land so it can't blur Path.
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: /entity label/i })
      ).toHaveFocus()
    );
    const path = screen.getByRole("textbox", { name: /^path$/i });
    await user.type(path, "/items?a=1");
    // Typing doesn't split mid-word.
    expect(path).toHaveValue("/items?a=1");
    fireEvent.blur(path);
    expect(path).toHaveValue("/items");
    expect(screen.getByRole("textbox", { name: "Key 1" })).toHaveValue("a");
  });

  it("migrates a draft opened with a query in its path, and saves it clean", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users?active=true&q=a%20b",
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    expect(screen.getByRole("textbox", { name: /^path$/i })).toHaveValue(
      "/users"
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const submitted = onSubmit.mock.calls[0]![0] as EndpointDraft;
    expect(submitted.path).toBe("/users");
    expect(named(submitted)).toEqual([
      ["active", "true"],
      ["q", "a b"],
    ]);
  });

  it("shows the encoded request line", () => {
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "q",
          label: "Q",
          path: "/q",
          queryParams: [
            newKeyValueRow("q", "a&b=c d#e"),
            newKeyValueRow("after", "{{cursor}}"),
          ],
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
      />
    );
    expect(screen.getByTestId("request-preview")).toHaveTextContent(
      "/q?q=a%26b%3Dc+d%23e&after={{cursor}}"
    );
  });

  it("blocks Save on a duplicate key, flagging the later row", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
          queryParams: [
            newKeyValueRow("f", "json"),
            newKeyValueRow("f", "csv"),
          ],
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() =>
      expect(screen.getByText("Duplicate key")).toBeInTheDocument()
    );
    expect(screen.getByRole("textbox", { name: "Key 2" })).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(screen.getByRole("textbox", { name: "Key 1" })).toHaveAttribute(
      "aria-invalid",
      "false"
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("Enter in a param field submits a valid form and never adds a row", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
          queryParams: [newKeyValueRow("active", "true")],
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await pressEnter(screen.getByRole("textbox", { name: "Value 1" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const submitted = onSubmit.mock.calls[0]![0] as EndpointDraft;
    expect(named(submitted)).toEqual([["active", "true"]]);
  });

  it("splits a typed query on Save even without a blur", async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({ key: "users", label: "Users" })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: /entity label/i })
      ).toHaveFocus()
    );
    await user.type(
      screen.getByRole("textbox", { name: /^path$/i }),
      "/users?where=1"
    );
    // Save is a dialog control, so this blur doesn't split; submit does.
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const submitted = onSubmit.mock.calls[0]![0] as EndpointDraft;
    expect(submitted.path).toBe("/users");
    expect(named(submitted)).toEqual([["where", "1"]]);
  });

  it("flags an unknown template placeholder on the value and blocks Save", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
          queryParams: [newKeyValueRow("filter", "{{page}}")],
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() =>
      expect(
        screen.getByText(/unknown template variable "page"/i)
      ).toBeInTheDocument()
    );
    expect(screen.getByRole("textbox", { name: "Value 1" })).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps an error with its row when a row above it is removed", async () => {
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "users",
          label: "Users",
          path: "/users",
          queryParams: [
            newKeyValueRow("ok", "1"),
            newKeyValueRow("", "orphan"),
            newKeyValueRow("fine", "2"),
          ],
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() =>
      expect(screen.getByText("Key is required")).toBeInTheDocument()
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Remove parameter ok" })
    );
    // The keyless row is now first, and still carries its error; the row
    // that moved into its old position doesn't inherit it.
    expect(screen.getByRole("textbox", { name: "Key 1" })).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(screen.getByRole("textbox", { name: "Key 2" })).toHaveAttribute(
      "aria-invalid",
      "false"
    );
  });

  it("names the count table's fields apart from the endpoint table's", () => {
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          key: "parcels",
          label: "Parcels",
          path: "/query",
          queryParams: [newKeyValueRow("f", "json")],
          totalCountParams: [newKeyValueRow("returnCountOnly", "true")],
          totalCountPath: "count",
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
      />
    );
    expect(screen.getAllByRole("textbox", { name: "Key 1" })).toHaveLength(1);
    expect(screen.getByRole("textbox", { name: "Count key 1" })).toHaveValue(
      "returnCountOnly"
    );
  });
});

describe("ApiEndpointForm — GraphQL (#1164)", () => {
  const graphqlDraft = (overrides: Partial<EndpointDraft> = {}) =>
    makeDraft({
      key: "issues",
      label: "Issues",
      path: "/graphql",
      method: "GRAPHQL",
      recordsPath: "data.issues.nodes",
      graphqlQuery:
        "query($after: String) { issues(after: $after) { nodes { id } } }",
      ...overrides,
    });

  it("switching to GraphQL shows the query and variables, and hides the body template and record total", async () => {
    render(<ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByText(/record total \(optional\)/i)).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/^method/i));
    await userEvent.click(
      await screen.findByRole("option", { name: /^graphql$/i })
    );
    expect(
      screen.getByRole("textbox", { name: /^query/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: /variables \(json\)/i })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/body template/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/record total \(optional\)/i)
    ).not.toBeInTheDocument();
  });

  it("switching to GraphQL resets a REST-only strategy to None", async () => {
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({
          pagination: { ...EMPTY_PAGINATION_DRAFT, strategy: "cursor" },
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
      />
    );
    expect(
      screen.getByRole("textbox", { name: /cursor parameter name/i })
    ).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/^method/i));
    await userEvent.click(
      await screen.findByRole("option", { name: /^graphql$/i })
    );
    expect(
      screen.queryByRole("textbox", { name: /cursor parameter name/i })
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText(/pagination strategy/i)).toHaveTextContent(
      /none/i
    );
  });

  it("submits a valid GraphQL endpoint with its query, variables and Relay paging", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={graphqlDraft({
          graphqlVariables: '{"first": 50}',
          pagination: {
            ...EMPTY_PAGINATION_DRAFT,
            strategy: "relay",
            pageInfoPath: "data.issues.pageInfo",
            maxPages: "3",
          },
        })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      method: "GRAPHQL",
      graphqlVariables: '{"first": 50}',
      pagination: { strategy: "relay", maxPages: "3" },
    });
  });

  it("blocks submit on invalid variables, naming them under the field", async () => {
    const onSubmit = jest.fn();
    render(
      <ApiEndpointForm
        open
        initial={graphqlDraft({ graphqlVariables: "{first: 50}" })}
        onSubmit={onSubmit}
        onClose={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: /variables \(json\)/i })
      ).toHaveAttribute("aria-invalid", "true")
    );
    expect(
      screen.getByText("Variables must be valid JSON.")
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("has no axe violations in GraphQL mode with Relay", async () => {
    render(
      <ApiEndpointForm
        open
        initial={graphqlDraft({
          pagination: { ...EMPTY_PAGINATION_DRAFT, strategy: "relay" },
        })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
      />
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });
});

describe("ApiEndpointForm — entity key follows the label (#1481)", () => {
  itKeepsTheKeyFollowingTheLabel({
    renderOpen: () => {
      const { rerender } = render(
        <ApiEndpointForm open onSubmit={jest.fn()} onClose={jest.fn()} />
      );
      return (open) =>
        rerender(
          <ApiEndpointForm
            open={open}
            onSubmit={jest.fn()}
            onClose={jest.fn()}
          />
        );
    },
    label: () => screen.getByRole("textbox", { name: /^Entity label/ }),
    key: () => screen.getByRole("textbox", { name: /^Entity key/ }),
  });

  it("never changes an existing endpoint's key from its label", () => {
    render(
      <ApiEndpointForm
        open
        initial={makeDraft({ key: "users", label: "Users", path: "/users" })}
        onSubmit={jest.fn()}
        onClose={jest.fn()}
      />
    );
    fireEvent.change(screen.getByRole("textbox", { name: /^Entity label/ }), {
      target: { value: "People" },
    });
    expect(screen.getByRole("textbox", { name: /^Entity key/ })).toHaveValue(
      "users"
    );
  });
});
