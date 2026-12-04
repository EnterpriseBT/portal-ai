/**
 * Recover a tab whose lazy chunk is gone (#1131).
 *
 * The hosted deploy keeps a superseded build's chunks for 30 days
 * (`scripts/publish-web-assets.mjs`), so a tab older than that can ask for one
 * that's been pruned. The CDN's SPA fallback answers the miss with
 * `index.html`, the dynamic import fails, and Vite fires `vite:preloadError`.
 * Reloading picks up the current build. It reloads at most once per
 * `CHUNK_RELOAD_WINDOW_MS`, so a chunk a reload can't fix fails as it did
 * before, instead of looping.
 */

export const CHUNK_RELOAD_KEY = "portalai-chunk-reload-at";
export const CHUNK_RELOAD_WINDOW_MS = 10_000;

export interface ChunkReloadWindow {
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  removeEventListener: (type: string, listener: (event: Event) => void) => void;
  location: { reload: () => void };
}

export interface ChunkReloadStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/** Reload once when a dynamic import fails. Returns the uninstaller. */
export function installChunkReloadRecovery(
  win: ChunkReloadWindow,
  storage: ChunkReloadStorage,
  now: () => number = Date.now
): () => void {
  // Storage can throw (private mode, blocked site data): fall back to this
  // page's memory, which still allows one reload.
  let reloadedThisPage = false;

  const lastReloadAt = (): number | null => {
    try {
      const value = storage.getItem(CHUNK_RELOAD_KEY);
      return value === null ? null : Number(value);
    } catch {
      return null;
    }
  };

  const listener = (event: Event): void => {
    const last = lastReloadAt();
    const recent =
      reloadedThisPage ||
      (last !== null && now() - last < CHUNK_RELOAD_WINDOW_MS);
    if (recent) return;

    reloadedThisPage = true;
    try {
      storage.setItem(CHUNK_RELOAD_KEY, String(now()));
    } catch {
      // Recorded in memory above.
    }
    event.preventDefault();
    win.location.reload();
  };

  win.addEventListener("vite:preloadError", listener);
  return () => win.removeEventListener("vite:preloadError", listener);
}
