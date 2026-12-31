/**
 * #1489: starting a bulk job ends the agent's turn, so each tool's
 * description says so, and none asks for a sentence the agent can no longer
 * write. Its mirror in core carries the same words.
 */
import { describe, it, expect } from "@jest/globals";

import { BUILTIN_TOOLPACKS } from "@portalai/core/registries";

import { BulkActionStartTool } from "../../tools/bulk-action-start.tool.js";
import { BulkGeocodeRecordsTool } from "../../tools/bulk-geocode-records.tool.js";
import { TransformEntityRecordsTool } from "../../tools/transform-entity-records.tool.js";

describe("bulk tools' descriptions (#1489)", () => {
  it.each([
    new TransformEntityRecordsTool(),
    new BulkGeocodeRecordsTool(),
    new BulkActionStartTool(),
  ])("$slug says that starting the job ends the turn", (tool) => {
    expect(tool.description).toContain(
      "Starting the job ends your turn: its outcome isn't known yet"
    );
    expect(tool.description).not.toMatch(
      /describe the job from it|say it's queued/
    );
    const mirrors = BUILTIN_TOOLPACKS.flatMap((p) => p.tools).filter(
      (t) => t.name === tool.slug
    );
    expect(mirrors.length).toBeGreaterThan(0);
    for (const mirror of mirrors) {
      expect(mirror.description).toBe(tool.description);
    }
  });
});
