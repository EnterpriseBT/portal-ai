/**
 * Recover a tab whose lazy chunk is gone (#1131).
 *
 * The hosted deploy keeps each build's chunks for 30 days after a newer build
 * replaces it (`scripts/publish-web-assets.mjs`), so a tab older than that can
 * ask for one that's been pruned. The CDN's SPA fallback answers the miss with
 * `index.html`, the dynamic import fails, and Vite fires `vite:preloadError`.
 *
 * The listener reloads only when `/version.json` names a different build than
 * the one this page booted on, which is the case where a reload helps. A
 * failed import on the current build (a network blip) is left to the route's
 * error handling as before, so unsaved work isn't thrown away, and a reload
 * can't loop: the reloaded page boots on the deployed version. It needs no
 * storage, and it never calls `preventDefault`, so the import still rejects
 * and nothing renders a half-loaded module while the reload starts.
 */

export interface ChunkReloadWindow {
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  removeEventListener: (type: string, listener: (event: Event) => void) => void;
  location: { reload: () => void };
}

/** Reads the deployed build's version (`/version.json`), or null on failure. */
export type ReadDeployedVersion = () => Promise<string | null>;

/** Reload when a dynamic import fails after a newer deploy. Returns the uninstaller. */
export function installChunkReloadRecovery(
  win: ChunkReloadWindow,
  readVersion: ReadDeployedVersion
): () => void {
  // The build this page booted on.
  const booted = readVersion().catch(() => null);
  let reloading = false;
  let checking = false;

  const listener = (): void => {
    if (reloading || checking) return;
    checking = true;
    void (async () => {
      try {
        const [bootVersion, deployed] = await Promise.all([
          booted,
          readVersion().catch(() => null),
        ]);
        if (bootVersion && deployed && bootVersion !== deployed) {
          reloading = true;
          win.location.reload();
        }
      } finally {
        checking = false;
      }
    })();
  };

  win.addEventListener("vite:preloadError", listener);
  return () => win.removeEventListener("vite:preloadError", listener);
}
