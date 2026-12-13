/**
 * Build-time icons for the pricing page (#1183). The site ships no client
 * JS, so a pack's icon and a provider's mark are inlined as SVG at build,
 * from the same sources the app draws them with.
 */
import { describe, it, expect } from "@jest/globals";

import { BUILTIN_TOOLPACKS } from "@portalai/core/registries";

import { packIcon, providerMark } from "../site-icons.js";

describe("packIcon", () => {
  // The app draws each pack's declared `iconSlug` as MUI's outlined icon;
  // a pack whose icon can't be found fails the build, not the page.
  it.each(BUILTIN_TOOLPACKS.map((p) => [p.slug]))(
    "draws %s's declared icon",
    (slug) => {
      const svg = packIcon(slug);
      expect(svg).toMatch(/^<svg viewBox="0 0 24 24"/);
      expect(svg).toContain('aria-hidden="true"');
      expect(svg).toMatch(/<path d="[Mm][^"]+"/);
    }
  );

  it("draws an unknown pack with the custom-pack puzzle piece", () => {
    expect(packIcon("not_a_pack")).toBe(packIcon("org:any"));
  });
});

describe("providerMark", () => {
  it.each(["anthropic", "openai", "bedrock", "azure", "vertex"] as const)(
    "inlines %s's official mark, sized by CSS",
    (provider) => {
      const svg = providerMark(provider);
      expect(svg).toMatch(/^<svg /);
      expect(svg).toContain('aria-hidden="true"');
      expect(svg).toContain('class="mark"');
      // The file's own width/height would override the CSS size.
      expect(svg.match(/<svg[^>]*>/)?.[0]).not.toMatch(/\s(width|height)=/);
      expect(svg).not.toMatch(/<\?xml|<!--|<script/i);
    }
  );

  it("draws an OpenAI-compatible endpoint, which has no mark, as a neutral icon", () => {
    const svg = providerMark("openai-compatible");
    expect(svg).toMatch(/^<svg viewBox="0 0 24 24"/);
    // Sized like the other marks: an SVG with only a viewBox stretches to
    // its container's width.
    expect(svg).toContain('class="mark"');
  });
});
