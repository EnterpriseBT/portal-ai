import { jest } from "@jest/globals";

import {
  CHUNK_RELOAD_KEY,
  CHUNK_RELOAD_WINDOW_MS,
  installChunkReloadRecovery,
} from "../utils/chunk-reload.util";

// #1131: a deploy keeps the previous build's chunks for 30 days, so a tab
// older than that asks for a chunk that's gone. Vite fires `vite:preloadError`
// when a dynamic import fails; the app reloads once onto the current build.

type Listener = (event: Event) => void;

const makeWindow = () => {
  const listeners: Listener[] = [];
  const reload = jest.fn();
  const win = {
    addEventListener: jest.fn((type: string, fn: Listener) => {
      if (type === "vite:preloadError") listeners.push(fn);
    }),
    removeEventListener: jest.fn((type: string, fn: Listener) => {
      const i = listeners.indexOf(fn);
      if (type === "vite:preloadError" && i >= 0) listeners.splice(i, 1);
    }),
    location: { reload },
  };
  const fire = () => {
    const event = new Event("vite:preloadError", { cancelable: true });
    listeners.forEach((fn) => fn(event));
    return event;
  };
  return { win, reload, fire, listeners };
};

const makeStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
};

describe("installChunkReloadRecovery (#1131)", () => {
  it("reloads on the first failed chunk and records when", () => {
    const { win, reload, fire } = makeWindow();
    const storage = makeStorage();
    installChunkReloadRecovery(win, storage, () => 1_000);

    const event = fire();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(storage.data.get(CHUNK_RELOAD_KEY)).toBe("1000");
  });

  it("doesn't reload again within the window, so it can't loop", () => {
    const { win, reload, fire } = makeWindow();
    const storage = makeStorage();
    storage.setItem(CHUNK_RELOAD_KEY, "1000");
    installChunkReloadRecovery(
      win,
      storage,
      () => 1_000 + CHUNK_RELOAD_WINDOW_MS - 1
    );

    const event = fire();

    expect(reload).not.toHaveBeenCalled();
    // The error surfaces as it did before #1131.
    expect(event.defaultPrevented).toBe(false);
  });

  it("reloads again once the window has passed", () => {
    const { win, reload, fire } = makeWindow();
    const storage = makeStorage();
    storage.setItem(CHUNK_RELOAD_KEY, "1000");
    installChunkReloadRecovery(
      win,
      storage,
      () => 1_000 + CHUNK_RELOAD_WINDOW_MS + 1
    );

    fire();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("still reloads once when storage throws (private mode)", () => {
    const { win, reload, fire } = makeWindow();
    const storage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    installChunkReloadRecovery(win, storage, () => 1_000);

    fire();
    fire();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("the uninstaller removes the listener", () => {
    const { win, reload, fire, listeners } = makeWindow();
    const uninstall = installChunkReloadRecovery(
      win,
      makeStorage(),
      () => 1_000
    );

    uninstall();
    fire();

    expect(listeners).toHaveLength(0);
    expect(reload).not.toHaveBeenCalled();
  });
});
