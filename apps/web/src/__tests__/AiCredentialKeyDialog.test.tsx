import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, fireEvent, waitFor, expectNoAxeViolations } =
  await import("./test-utils");
const { AiCredentialKeyDialogUI } =
  await import("../components/AiCredentialKeyDialog.component");
const { AI_PROVIDERS } = await import("../stories/ai-models-fixtures");

const props = {
  open: true,
  replacing: null,
  providers: AI_PROVIDERS,
  isTesting: false,
  serverError: null,
  onSubmit: jest.fn(),
  onClose: jest.fn(),
};

const fillAdd = async (user: ReturnType<typeof userEvent.setup>) => {
  fireEvent.mouseDown(
    await screen.findByRole("combobox", { name: /Provider/ })
  );
  fireEvent.click(screen.getByRole("option", { name: "Anthropic" }));
  await user.type(screen.getByLabelText(/^Name/), "Acme key");
  await user.type(screen.getByLabelText(/^API key/), "sk-ant-123");
};

describe("AiCredentialKeyDialogUI (#1178)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("renders the add form when open", async () => {
    render(<AiCredentialKeyDialogUI {...props} />);
    expect(
      await screen.findByRole("dialog", { name: "Add provider account" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^API key/)).toHaveAttribute(
      "type",
      "password"
    );
  });

  it("shows each provider's logo beside its name, and the chosen one's", async () => {
    render(<AiCredentialKeyDialogUI {...props} />);
    const picker = await screen.findByRole("combobox", { name: /Provider/ });
    fireEvent.mouseDown(picker);
    const option = screen.getByRole("option", { name: "Anthropic" });
    expect(
      option.querySelector('svg[data-provider="anthropic"]')
    ).not.toBeNull();
    expect(
      screen.getByRole("option", { name: "OpenAI" }).querySelector("svg")
    ).not.toBeNull();
    await expectNoAxeViolations(screen.getByRole("listbox"));
    fireEvent.click(option);
    expect(
      picker.querySelector('svg[data-provider="anthropic"]')
    ).not.toBeNull();
  });

  it("does not render when closed", () => {
    render(<AiCredentialKeyDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("has no axe violations when open, and with a server error", async () => {
    const { rerender } = render(<AiCredentialKeyDialogUI {...props} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    rerender(
      <AiCredentialKeyDialogUI
        {...props}
        serverError={{
          message: "Anthropic refused the key",
          code: "AI_CREDENTIAL_TEST_FAILED",
        }}
      />
    );
    await screen.findByText(/refused the key/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("submits the form on Test and save", async () => {
    const onSubmit = jest.fn();
    render(<AiCredentialKeyDialogUI {...props} onSubmit={onSubmit} />);
    await fillAdd(user);
    await user.click(screen.getByRole("button", { name: "Test and save" }));
    expect(onSubmit).toHaveBeenCalledWith({
      provider: "anthropic",
      name: "Acme key",
      apiKey: "sk-ant-123",
    });
  });

  it("submits on a real Enter key press in the key field", async () => {
    const onSubmit = jest.fn();
    render(<AiCredentialKeyDialogUI {...props} onSubmit={onSubmit} />);
    await fillAdd(user);
    await user.type(screen.getByLabelText(/^API key/), "{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("shows field errors on an empty submit, marks them invalid, and submits nothing", async () => {
    const onSubmit = jest.fn();
    render(<AiCredentialKeyDialogUI {...props} onSubmit={onSubmit} />);
    await user.click(
      await screen.findByRole("button", { name: "Test and save" })
    );
    expect(await screen.findByText("Choose a provider")).toBeInTheDocument();
    expect(screen.getByText("Enter the key")).toBeInTheDocument();
    expect(screen.getByLabelText(/^API key/)).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(screen.getByLabelText(/^Name/)).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("marks its fields required", async () => {
    render(<AiCredentialKeyDialogUI {...props} />);
    await screen.findByRole("dialog");
    expect(screen.getByLabelText(/^Name/)).toBeRequired();
    expect(screen.getByLabelText(/^API key/)).toBeRequired();
  });

  it("Cancel from an empty required field closes without showing its error", async () => {
    const onClose = jest.fn();
    render(<AiCredentialKeyDialogUI {...props} onClose={onClose} />);
    // The dialog focuses Provider after opening; wait, or it takes focus
    // back from Name mid-test.
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: /Provider/ })).toHaveFocus()
    );
    await user.click(screen.getByLabelText(/^Name/));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Name is required/)).toBeNull();
  });

  it("shows the testing state and can't be dismissed while testing", async () => {
    const onClose = jest.fn();
    render(<AiCredentialKeyDialogUI {...props} onClose={onClose} isTesting />);
    expect(
      await screen.findByRole("button", { name: "Testing key…" })
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("renders a FormAlert for a failed test, and none without one", async () => {
    const { rerender } = render(
      <AiCredentialKeyDialogUI
        {...props}
        serverError={{
          message: "Anthropic refused the key",
          code: "AI_CREDENTIAL_TEST_FAILED",
        }}
      />
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "refused the key"
    );
    rerender(<AiCredentialKeyDialogUI {...props} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("starts clean after Cancel, and for each account replaced", async () => {
    const onSubmit = jest.fn();
    const a = {
      name: "Key A",
      provider: "anthropic" as const,
      providerName: "Anthropic",
    };
    const { rerender } = render(
      <AiCredentialKeyDialogUI {...props} replacing={a} onSubmit={onSubmit} />
    );
    await user.type(await screen.findByLabelText(/^API key/), "sk-old");
    rerender(
      <AiCredentialKeyDialogUI
        {...props}
        open={false}
        replacing={a}
        onSubmit={onSubmit}
      />
    );
    rerender(
      <AiCredentialKeyDialogUI
        {...props}
        replacing={{
          name: "Key B",
          provider: "openai",
          providerName: "OpenAI",
        }}
        onSubmit={onSubmit}
      />
    );
    expect(
      await screen.findByRole("dialog", { name: "Replace key for Key B" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^API key/)).toHaveValue("");
    await user.type(screen.getByLabelText(/^API key/), "sk-new{Enter}");
    expect(onSubmit).toHaveBeenCalledWith({
      provider: "openai",
      apiKey: "sk-new",
    });
  });

  it("replaces only the key, keeping the account's provider and name", async () => {
    const onSubmit = jest.fn();
    render(
      <AiCredentialKeyDialogUI
        {...props}
        replacing={{
          name: "Acme Anthropic key",
          provider: "anthropic",
          providerName: "Anthropic",
        }}
        onSubmit={onSubmit}
      />
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Replace key for Acme Anthropic key",
      })
    ).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /Provider/ })).toBeNull();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Provider:Anthropic");
    expect(
      dialog.querySelector('svg[data-provider="anthropic"]')
    ).not.toBeNull();
    await user.type(screen.getByLabelText(/^API key/), "sk-ant-new{Enter}");
    // Replace keeps the name: the body carries the provider and its key.
    expect(onSubmit).toHaveBeenCalledWith({
      provider: "anthropic",
      apiKey: "sk-ant-new",
    });
    expect(screen.queryByLabelText(/^Name/)).toBeNull();
  });

  const pickProvider = async (name: string) => {
    fireEvent.mouseDown(
      await screen.findByRole("combobox", { name: /Provider/ })
    );
    fireEvent.click(screen.getByRole("option", { name }));
  };

  it("asks for each provider's own fields, and switching provider drops the other's (#1181)", async () => {
    render(<AiCredentialKeyDialogUI {...props} />);
    await pickProvider("Amazon Bedrock");
    expect(screen.getByLabelText(/^Access key ID/)).toBeRequired();
    expect(screen.getByLabelText(/^Secret access key/)).toHaveAttribute(
      "type",
      "password"
    );
    expect(screen.getByLabelText(/^Region/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^API key/)).toBeNull();
    await user.type(screen.getByLabelText(/^Secret access key/), "secret");

    await pickProvider("Azure OpenAI");
    expect(screen.getByLabelText(/^Resource name/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^API key/)).toHaveValue("");
    expect(screen.queryByLabelText(/^Region/)).toBeNull();
    await expectNoAxeViolations(screen.getByRole("dialog"));
  });

  it("shows the request contract's errors and submits only a valid body (#1181)", async () => {
    const onSubmit = jest.fn();
    render(<AiCredentialKeyDialogUI {...props} onSubmit={onSubmit} />);
    await pickProvider("Amazon Bedrock");
    await user.type(screen.getByLabelText(/^Name/), "Acme AWS");
    await user.type(
      screen.getByLabelText(/^Access key ID/),
      "AKIAIOSFODNN7EXAMPLE"
    );
    await user.type(screen.getByLabelText(/^Secret access key/), "s3cret");
    await user.type(screen.getByLabelText(/^Region/), "Virginia");
    await user.click(screen.getByRole("button", { name: "Test and save" }));
    expect(
      await screen.findByText("Use an AWS region, such as us-east-1")
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Region/)).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(onSubmit).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/^Region/));
    await user.type(screen.getByLabelText(/^Region/), "us-east-1{Enter}");
    expect(onSubmit).toHaveBeenCalledWith({
      provider: "bedrock",
      name: "Acme AWS",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "s3cret",
      region: "us-east-1",
    });
  });

  it("reads Vertex's service account key file into the body (#1181)", async () => {
    const onSubmit = jest.fn();
    render(<AiCredentialKeyDialogUI {...props} onSubmit={onSubmit} />);
    await pickProvider("Google Vertex AI");
    await user.type(screen.getByLabelText(/^Name/), "Acme GCP");
    const json = '{"type":"service_account","project_id":"acme"}';
    await user.upload(
      screen.getByLabelText(/^Service account key file/),
      new File([json], "acme-key.json", { type: "application/json" })
    );
    expect(await screen.findByText("Read acme-key.json")).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Location/), "us-central1{Enter}");
    expect(onSubmit).toHaveBeenCalledWith({
      provider: "vertex",
      name: "Acme GCP",
      serviceAccountJson: json,
      location: "us-central1",
    });
  });

  it("says a missing key file is needed (#1181)", async () => {
    render(<AiCredentialKeyDialogUI {...props} />);
    await pickProvider("Google Vertex AI");
    await user.click(screen.getByRole("button", { name: "Test and save" }));
    expect(
      await screen.findByText("Add the service account key file")
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Service account key file/)).toHaveAttribute(
      "aria-invalid",
      "true"
    );
  });
});
