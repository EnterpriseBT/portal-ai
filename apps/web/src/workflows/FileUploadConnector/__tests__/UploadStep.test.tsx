import { jest } from "@jest/globals";

import {
  expectNoAxeViolations,
  fireEvent,
  render,
  screen,
} from "../../../__tests__/test-utils";
import userEvent from "@testing-library/user-event";

import { UploadStep } from "../UploadStep.component";
import type { UploadStepUIProps } from "../UploadStep.component";
import type { FileUploadProgress } from "../utils/file-upload-workflow.util";
import { SPREADSHEET_FILE_EXTENSIONS } from "../utils/file-upload-fixtures.util";

function makeProps(
  overrides: Partial<UploadStepUIProps> = {}
): UploadStepUIProps {
  return {
    files: [],
    onFilesChange: jest.fn(),
    uploadPhase: "idle",
    fileProgress: new Map<string, FileUploadProgress>(),
    overallUploadPercent: 0,
    parsePercent: 0,
    serverError: null,
    ...overrides,
  };
}

const SAMPLE_A = new File(["a,b,c"], "contacts.csv", { type: "text/csv" });
const SAMPLE_B = new File(["x,y"], "products.xlsx", {
  type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
});

describe("UploadStep — drop zone", () => {
  test("renders the drop zone with the spreadsheet accept list", () => {
    render(<UploadStep {...makeProps()} />);
    const dropzone = screen.getByTestId("dropzone");
    expect(dropzone).toBeInTheDocument();
    const input = screen.getByTestId("file-input") as HTMLInputElement;
    for (const ext of SPREADSHEET_FILE_EXTENSIONS) {
      expect(input.getAttribute("accept")).toContain(ext);
    }
  });

  test("shows the empty-state prompt when no files are selected", () => {
    render(<UploadStep {...makeProps()} />);
    expect(screen.getByText(/select.*spreadsheet/i)).toBeInTheDocument();
  });

  test("lists selected files with upload progress rows", () => {
    const fileProgress = new Map<string, FileUploadProgress>([
      [
        SAMPLE_A.name,
        { fileName: SAMPLE_A.name, loaded: 512, total: 1024, percent: 50 },
      ],
    ]);
    render(
      <UploadStep
        {...makeProps({
          files: [SAMPLE_A],
          uploadPhase: "uploading",
          fileProgress,
        })}
      />
    );
    expect(screen.getByText(SAMPLE_A.name)).toBeInTheDocument();
    const progressBars = document.querySelectorAll('[role="progressbar"]');
    expect(progressBars.length).toBeGreaterThan(0);
  });
});

describe("UploadStep — onFilesChange", () => {
  test("blocks duplicate filenames", async () => {
    const user = userEvent.setup();
    const onFilesChange = jest.fn();
    render(
      <UploadStep
        {...makeProps({
          files: [SAMPLE_A],
          onFilesChange,
        })}
      />
    );
    const input = screen.getByTestId("file-input") as HTMLInputElement;
    // Try to select the same file again.
    await user.upload(input, SAMPLE_A);
    expect(onFilesChange).not.toHaveBeenCalled();
  });

  test("appends new unique filenames", async () => {
    const user = userEvent.setup();
    const onFilesChange = jest.fn();
    render(
      <UploadStep
        {...makeProps({
          files: [SAMPLE_A],
          onFilesChange,
        })}
      />
    );
    const input = screen.getByTestId("file-input") as HTMLInputElement;
    await user.upload(input, SAMPLE_B);
    expect(onFilesChange).toHaveBeenCalledTimes(1);
    const next = onFilesChange.mock.calls[0][0] as File[];
    expect(next.map((f) => f.name)).toEqual([SAMPLE_A.name, SAMPLE_B.name]);
  });
});

describe("UploadStep — disabled states", () => {
  test('disables the drop zone while uploadPhase === "uploading"', () => {
    render(
      <UploadStep
        {...makeProps({
          files: [SAMPLE_A],
          uploadPhase: "uploading",
        })}
      />
    );
    const input = screen.getByTestId("file-input") as HTMLInputElement;
    expect(input).toBeDisabled();
  });

  test('disables the drop zone while uploadPhase === "parsing"', () => {
    render(
      <UploadStep
        {...makeProps({
          files: [SAMPLE_A],
          uploadPhase: "parsing",
        })}
      />
    );
    const input = screen.getByTestId("file-input") as HTMLInputElement;
    expect(input).toBeDisabled();
  });

  test('leaves the drop zone enabled while uploadPhase === "idle"', () => {
    render(<UploadStep {...makeProps()} />);
    const input = screen.getByTestId("file-input") as HTMLInputElement;
    expect(input).not.toBeDisabled();
  });
});

// #1458: a file the parse refused can be taken off the list, so the next
// one uploads on its own.
describe("UploadStep — removing a file", () => {
  test("each listed file has a remove control named by the file", async () => {
    const user = userEvent.setup();
    const onRemoveFile = jest.fn();
    render(
      <UploadStep
        {...makeProps({ files: [SAMPLE_A, SAMPLE_B], onRemoveFile })}
      />
    );
    await user.click(
      screen.getByRole("button", { name: `Remove ${SAMPLE_B.name}` })
    );
    expect(onRemoveFile).toHaveBeenCalledWith(SAMPLE_B.name);
    expect(
      screen.getByRole("button", { name: `Remove ${SAMPLE_A.name}` })
    ).toBeInTheDocument();
  });

  test("is offered after a refusal", () => {
    render(
      <UploadStep
        {...makeProps({
          files: [SAMPLE_A],
          uploadPhase: "error",
          onRemoveFile: jest.fn(),
          serverError: {
            message:
              '"contacts.csv" has no data. Add rows to it, or upload a different file.',
            code: "FILE_UPLOAD_PARSE_EMPTY",
          },
        })}
      />
    );
    expect(
      screen.getByRole("button", { name: `Remove ${SAMPLE_A.name}` })
    ).toBeEnabled();
  });

  // After Back from the draw step, the workbook and its regions still use
  // every listed file's sheets.
  test("isn't offered once the upload has parsed", () => {
    render(
      <UploadStep
        {...makeProps({
          files: [SAMPLE_A],
          uploadPhase: "parsed",
          onRemoveFile: jest.fn(),
        })}
      />
    );
    expect(
      screen.queryByRole("button", { name: `Remove ${SAMPLE_A.name}` })
    ).not.toBeInTheDocument();
  });

  test.each(["uploading", "parsing"] as const)(
    "is disabled while %s",
    (uploadPhase) => {
      render(
        <UploadStep
          {...makeProps({
            files: [SAMPLE_A],
            uploadPhase,
            onRemoveFile: jest.fn(),
          })}
        />
      );
      expect(
        screen.getByRole("button", { name: `Remove ${SAMPLE_A.name}` })
      ).toBeDisabled();
    }
  );
});

describe("UploadStep — server error", () => {
  test("renders FormAlert when serverError is set", () => {
    render(
      <UploadStep
        {...makeProps({
          serverError: {
            message: "Parse failed — unknown format",
            code: "UPLOAD_PARSE_ERROR",
          },
        })}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Parse failed — unknown format"
    );
    expect(screen.getByRole("alert")).toHaveTextContent("UPLOAD_PARSE_ERROR");
  });

  test("does not render FormAlert when serverError is null", () => {
    render(<UploadStep {...makeProps()} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("UploadStep — validation errors", () => {
  test('sets aria-invalid="true" on the file input when errors.files is set', () => {
    render(
      <UploadStep
        {...makeProps({
          errors: { files: "Please select at least one file" },
        })}
      />
    );
    const input = screen.getByTestId("file-input") as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByText("Please select at least one file")
    ).toBeInTheDocument();
  });

  test("does not set aria-invalid when errors.files is absent", () => {
    render(<UploadStep {...makeProps()} />);
    const input = screen.getByTestId("file-input") as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).not.toBe("true");
  });
});

describe("UploadStep — onRetry", () => {
  test("renders a Retry button when onRetry is provided and phase is error", async () => {
    const user = userEvent.setup();
    const onRetry = jest.fn();
    render(
      <UploadStep
        {...makeProps({
          files: [SAMPLE_A],
          uploadPhase: "error",
          onRetry,
          serverError: {
            message: "Network error",
            code: "NETWORK_ERROR",
          },
        })}
      />
    );
    const retry = screen.getByRole("button", { name: /retry/i });
    await user.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("does not render a Retry button when onRetry is omitted", () => {
    render(
      <UploadStep
        {...makeProps({
          files: [SAMPLE_A],
          uploadPhase: "error",
        })}
      />
    );
    expect(
      screen.queryByRole("button", { name: /retry/i })
    ).not.toBeInTheDocument();
  });
});

describe("UploadStep — the drop zone by keyboard (#795)", () => {
  test("is a button named by its visible text and described by the accepted formats", () => {
    render(<UploadStep {...makeProps()} />);
    const button = screen.getByRole("button", {
      name: "Choose files or drop them here",
    });
    expect(button).toBe(screen.getByTestId("dropzone"));
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveAccessibleDescription(/Accepted formats:.*\.csv/);
  });

  test.each(["{Enter}", " "])(
    "%s on it opens the file chooser",
    async (key) => {
      render(<UploadStep {...makeProps()} />);
      const input = screen.getByTestId("file-input") as HTMLInputElement;
      const click = jest.spyOn(input, "click").mockImplementation(() => {});
      screen
        .getByRole("button", { name: "Choose files or drop them here" })
        .focus();
      await userEvent.keyboard(key);
      expect(click).toHaveBeenCalledTimes(1);
    }
  );

  test("a drop on it still delivers the files", () => {
    const onFilesChange = jest.fn();
    render(<UploadStep {...makeProps({ onFilesChange })} />);
    fireEvent.drop(screen.getByTestId("dropzone"), {
      dataTransfer: { files: [SAMPLE_A] },
    });
    expect(onFilesChange).toHaveBeenCalled();
  });

  test("while busy, a drop over it is still prevented, so the browser can't open the file", () => {
    render(<UploadStep {...makeProps({ uploadPhase: "uploading" })} />);
    const button = screen.getByTestId("dropzone");
    expect(button).toBeDisabled();
    // A disabled button takes no pointer events: the drop lands on what's
    // under it, which must prevent the browser's default.
    const target = button.parentElement!;
    expect(fireEvent.dragOver(target)).toBe(false);
    expect(
      fireEvent.drop(target, { dataTransfer: { files: [SAMPLE_A] } })
    ).toBe(false);
  });

  test("a field error is part of its description", () => {
    render(
      <UploadStep
        {...makeProps({ errors: { files: "Choose at least one file" } })}
      />
    );
    expect(
      screen.getByRole("button", { name: "Choose files or drop them here" })
    ).toHaveAccessibleDescription(/Choose at least one file/);
  });

  test("has no axe violations", async () => {
    const { container } = render(<UploadStep {...makeProps()} />);
    await expectNoAxeViolations(container);
  });
});
