import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  LATEST_RELEASE_NOTE,
  RELEASE_NOTES,
  compareReleaseVersions,
  findReleaseNote,
  parseReleaseVersion,
  releaseVersionSlug,
  type ReleaseNoteRecord,
} from "../../content/release-notes.util.js";

const FIXTURE: ReleaseNoteRecord[] = [
  {
    version: "1.10.0",
    date: "2027-02-01",
    features: ["You can now pin a chart to a station."],
    updates: [],
    fixes: ["Charts load again after a sync."],
  },
  {
    version: "1.9.0",
    date: "2027-01-12",
    features: [],
    updates: ["Help search finds more phrasings."],
    fixes: [],
  },
];

/** The invariants every compiled record list holds (#1128). */
function expectValidRecords(records: readonly ReleaseNoteRecord[]): void {
  const versions = records.map((r) => r.version);
  expect(new Set(versions).size).toBe(versions.length);
  for (const r of records) {
    expect(r.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isNaN(Date.parse(`${r.date}T00:00:00Z`))).toBe(false);
    expect(
      r.features.length + r.updates.length + r.fixes.length
    ).toBeGreaterThan(0);
    for (const note of [...r.features, ...r.updates, ...r.fixes]) {
      expect(note.length).toBeGreaterThanOrEqual(1);
      expect(note.length).toBeLessThanOrEqual(300);
    }
  }
  for (let i = 1; i < records.length; i++) {
    expect(
      compareReleaseVersions(records[i - 1].version, records[i].version)
    ).toBeGreaterThan(0);
    expect(records[i - 1].date >= records[i].date).toBe(true);
  }
}

describe("parseReleaseVersion", () => {
  it("parses a version with or without its v prefix", () => {
    expect(parseReleaseVersion("1.4.0")).toEqual([1, 4, 0]);
    expect(parseReleaseVersion("v1.4.0")).toEqual([1, 4, 0]);
  });

  it("rejects anything that isn't MAJOR.MINOR.PATCH", () => {
    for (const bad of ["1.4", "1.4.0-rc1", "v", "", "x.y.z", "1.4.0 "]) {
      expect(parseReleaseVersion(bad)).toBeNull();
    }
  });
});

describe("compareReleaseVersions", () => {
  it("orders numerically, not textually", () => {
    expect(compareReleaseVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareReleaseVersions("1.9.9", "2.0.0")).toBeLessThan(0);
    expect(compareReleaseVersions("v1.4.0", "1.4.0")).toBe(0);
  });

  it("throws on a non-version", () => {
    expect(() => compareReleaseVersions("1.4", "1.4.0")).toThrow();
  });
});

describe("releaseVersionSlug", () => {
  it("turns a version into an anchor-safe slug", () => {
    expect(releaseVersionSlug("1.4.0")).toBe("1-4-0");
    expect(releaseVersionSlug("v1.10.2")).toBe("1-10-2");
  });
});

describe("findReleaseNote", () => {
  it("finds a record by version, with or without the v prefix", () => {
    expect(findReleaseNote("v1.9.0", FIXTURE)?.version).toBe("1.9.0");
    expect(findReleaseNote("1.9.1", FIXTURE)).toBeUndefined();
    expect(findReleaseNote("not-a-version", FIXTURE)).toBeUndefined();
  });
});

describe("RELEASE_NOTES", () => {
  it("holds the compiled-record invariants", () => {
    expectValidRecords(RELEASE_NOTES);
  });

  it("#1502: LATEST_RELEASE_NOTE is the newest record's version and date, and nothing else", () => {
    const newest = RELEASE_NOTES[0];
    expect(LATEST_RELEASE_NOTE).toEqual(
      newest ? { version: newest.version, date: newest.date } : undefined
    );
  });

  it("the invariants check catches an out-of-order list", () => {
    expectValidRecords(FIXTURE);
    expect(() => expectValidRecords([...FIXTURE].reverse())).toThrow();
  });
});

describe("the compiled data file", () => {
  // The renderer lives in the repo's Node-only release script (#1128). Its
  // output must load as TypeScript and equal the records it was given.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const libUrl = pathToFileURL(
    path.resolve(here, "../../../../../scripts/release-notes.lib.mjs")
  ).href;

  it("round-trips through the release script's renderer", async () => {
    const lib = (await import(libUrl)) as {
      renderDataFile: (records: ReleaseNoteRecord[]) => string;
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-notes-"));
    const file = path.join(dir, "release-notes.data.ts");
    fs.writeFileSync(file, lib.renderDataFile(FIXTURE));

    const loaded = (await import(pathToFileURL(file).href)) as {
      RELEASE_NOTES: ReleaseNoteRecord[];
    };
    expect(loaded.RELEASE_NOTES).toEqual(FIXTURE);
  });

  it("#1502: the newest-release module round-trips, and is undefined with no notes", async () => {
    const lib = (await import(libUrl)) as {
      renderLatestFile: (records: ReleaseNoteRecord[]) => string;
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-notes-"));
    const load = async (name: string, records: ReleaseNoteRecord[]) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, lib.renderLatestFile(records));
      return (
        (await import(pathToFileURL(file).href)) as {
          LATEST_RELEASE_NOTE: unknown;
        }
      ).LATEST_RELEASE_NOTE;
    };
    expect(await load("latest-a.ts", FIXTURE)).toEqual({
      version: "1.10.0",
      date: "2027-02-01",
    });
    expect(await load("latest-b.ts", [])).toBeUndefined();
  });

  it("the committed data file matches the renderer's shape", async () => {
    const lib = (await import(libUrl)) as {
      readDataFile: (source: string) => ReleaseNoteRecord[];
    };
    const source = fs.readFileSync(
      path.resolve(here, "../../content/release-notes.data.ts"),
      "utf8"
    );
    expect(lib.readDataFile(source)).toEqual([...RELEASE_NOTES]);
  });
});
