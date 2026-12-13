/**
 * Build-time icons for the pricing page (#1183).
 *
 * The site ships no client JS, so icons are inlined as SVG when the page is
 * built, from the same sources the app draws them with:
 *
 * - a toolpack's icon is MUI's outlined icon for the `iconSlug` the pack
 *   declares in core's registry, as the app's `ToolPackChip` draws it, with
 *   the puzzle piece for a pack the registry doesn't know;
 * - an AI provider's mark is core's brand file (`assets/icons`), as the
 *   app's `AiProviderLogo` draws it, with MUI's Hub icon for an
 *   OpenAI-compatible endpoint, which has no mark.
 *
 * Both are read from installed packages at build time, never fetched, and a
 * missing icon throws, so it fails the build rather than a published page.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import {
  BUILTIN_TOOLPACK_BY_SLUG,
  type AiConnectionType,
} from "@portalai/core/registries";

const require = createRequire(import.meta.url);

/** The icon custom (org-registered) packs declare (`toolpacks.router.ts`). */
const CUSTOM_PACK_ICON_SLUG = "Extension";

const PROVIDER_MARK_FILES: Partial<Record<AiConnectionType, string>> = {
  anthropic: "anthropic.svg",
  openai: "openai.svg",
  bedrock: "bedrock.svg",
  azure: "azure.svg",
  vertex: "vertex.svg",
};

const cache = new Map<string, string>();
const memo = (key: string, make: () => string): string => {
  let value = cache.get(key);
  if (value === undefined) {
    value = make();
    cache.set(key, value);
  }
  return value;
};

const kebab = (name: string): string =>
  name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** One MUI icon as inline SVG: its module's `jsx("path", {d: …})` calls,
 *  re-emitted as elements on MUI's 24-unit box. `className` is what the
 *  page sizes it by: an SVG with only a viewBox fills its container. */
function muiIcon(name: string, className: "icon" | "mark" = "icon"): string {
  return memo(`mui:${name}:${className}`, () => {
    const source = fs.readFileSync(
      require.resolve(`@mui/icons-material/${name}`),
      "utf8"
    );
    const elements = [...source.matchAll(/jsx\)?\("(\w+)", \{([^}]*)\}/g)].map(
      ([, tag, body]) => {
        const attrs = [...body.matchAll(/(\w+): "([^"]*)"/g)]
          .map(([, key, value]) => `${kebab(key)}="${value}"`)
          .join(" ");
        return `<${tag} ${attrs}/>`;
      }
    );
    if (elements.length === 0) {
      throw new Error(`site-icons: no shapes found in MUI icon ${name}`);
    }
    return (
      `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="${className}">` +
      elements.join("") +
      "</svg>"
    );
  });
}

/** A toolpack's icon, by pack slug. */
export function packIcon(packSlug: string): string {
  const pack = (
    BUILTIN_TOOLPACK_BY_SLUG as Record<string, { iconSlug: string } | undefined>
  )[packSlug];
  return muiIcon(`${pack?.iconSlug ?? CUSTOM_PACK_ICON_SLUG}Outlined`);
}

/** A provider's official mark, sized by the page's CSS. */
export function providerMark(provider: AiConnectionType): string {
  const file = PROVIDER_MARK_FILES[provider];
  // Sized as a mark, beside the other providers' marks.
  if (!file) return muiIcon("Hub", "mark");
  return memo(`mark:${provider}`, () => {
    const dir = path.join(
      path.dirname(require.resolve("@portalai/core")),
      "assets/icons"
    );
    const raw = fs.readFileSync(path.join(dir, file), "utf8");
    const svg = raw
      .replace(/<\?xml[\s\S]*?\?>/g, "")
      .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .trim();
    return svg.replace(/^<svg\b([^>]*)>/, (_, attrs: string) => {
      const kept = attrs.replace(/\s(width|height)="[^"]*"/g, "");
      return `<svg${kept} aria-hidden="true" focusable="false" class="mark">`;
    });
  });
}
