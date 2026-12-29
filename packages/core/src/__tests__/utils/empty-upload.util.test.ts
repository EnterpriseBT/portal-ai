import { emptyUploadMessage } from "../../utils/empty-upload.util";

describe("emptyUploadMessage (#1458)", () => {
  it("names one empty file", () => {
    expect(emptyUploadMessage(["template.csv"])).toBe(
      '"template.csv" has no data. Add rows to it, or upload a different file.'
    );
  });

  it("names several empty files in the order given", () => {
    expect(emptyUploadMessage(["b.csv", "a.xlsx"])).toBe(
      '"b.csv", "a.xlsx" have no data. Add rows to them, or upload different files.'
    );
  });

  it("quotes each name as given, spaces and all", () => {
    expect(emptyUploadMessage(["Q1 plan (draft).csv"])).toBe(
      '"Q1 plan (draft).csv" has no data. Add rows to it, or upload a different file.'
    );
  });
});
