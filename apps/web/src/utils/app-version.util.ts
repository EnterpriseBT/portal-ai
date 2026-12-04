import { useState, useEffect, useCallback } from "react";

const POLL_INTERVAL_MS = 60_000;

interface AppVersionState {
  updateAvailable: boolean;
  /** #1128: the newer build's release ("1.4.0"), null when it isn't one. */
  latestRelease: string | null;
  dismiss: () => void;
}

interface BuildStamp {
  version: string;
  release: string | null;
}

/** The deployed build (`/version.json`), or null when it can't be read. */
export async function fetchVersion(): Promise<BuildStamp | null> {
  try {
    const res = await fetch("/version.json", { cache: "no-cache" });
    if (!res.ok) return null;
    const data = await res.json();
    if (typeof data.version !== "string") return null;
    return {
      version: data.version,
      release: typeof data.release === "string" ? data.release : null,
    };
  } catch {
    return null;
  }
}

export function useAppVersion(
  pollInterval = POLL_INTERVAL_MS
): AppVersionState {
  const [initialVersion, setInitialVersion] = useState<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [latestRelease, setLatestRelease] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  // Capture the version at mount time
  useEffect(() => {
    fetchVersion().then((stamp) => {
      if (stamp) setInitialVersion(stamp.version);
    });
  }, []);

  // Poll for changes once we have the initial version
  useEffect(() => {
    if (!initialVersion) return;

    const id = setInterval(async () => {
      const latest = await fetchVersion();
      if (latest && latest.version !== initialVersion) {
        setUpdateAvailable(true);
        setLatestRelease(latest.release);
      }
    }, pollInterval);

    return () => clearInterval(id);
  }, [initialVersion, pollInterval]);

  const dismiss = useCallback(() => setDismissed(true), []);

  return {
    updateAvailable: updateAvailable && !dismissed,
    latestRelease,
    dismiss,
  };
}
