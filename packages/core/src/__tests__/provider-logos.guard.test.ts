/**
 * Provider-logo guard (#1269). The AI providers' marks are drawn inline,
 * many to a page, so a brand file must not reach outside itself: an id
 * repeats with every copy (a gradient or clip path that a hidden first copy
 * owns draws blank in Chrome and Safari), a `<style>` rule applies to the
 * whole page, and a `<title>` becomes the icon's accessible name.
 * `assets/icons/PROVIDER_LOGOS.md` records how each file was brought into
 * line.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const ICONS = path.join(process.cwd(), "src", "assets", "icons");
const PROVIDER_FILES = [
  "anthropic.svg",
  "openai.svg",
  "bedrock.svg",
  "azure.svg",
  "vertex.svg",
];

describe("provider logo files stay self-contained", () => {
  it.each(PROVIDER_FILES)("%s carries no id, stylesheet or title", (file) => {
    const svg = readFileSync(path.join(ICONS, file), "utf8");
    expect(svg).not.toMatch(/\sid=/);
    expect(svg).not.toMatch(/url\(#/);
    expect(svg).not.toMatch(/<style/);
    expect(svg).not.toMatch(/\sclass=/);
    expect(svg).not.toMatch(/<title/);
    expect(svg).toMatch(/viewBox="[^"]+"/);
  });
});
