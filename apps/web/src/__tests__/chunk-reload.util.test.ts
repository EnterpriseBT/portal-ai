import { jest } from "@jest/globals";

import { installChunkReloadRecovery } from "../utils/chunk-reload.util";

// #1131: a deploy keeps the previous builds' chunks for 30 days, so a tab
// older than that asks for one that's gone. Vite fires `vite:preloadError`
// when a dynamic import fails. The app reloads onto the new build only when
// one has been deployed since it booted: a failed import on the current build
// (a network blip) is left alone, and a reload can't loop, since the reloaded
// page boots on the deployed version.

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

/** Versions /version.json answers, in order (the boot read first). */
const versions = (...answers: (string | null)[]) => {
  const queue = [...answers];
  return jest.fn(async () => (queue.length > 1 ? queue.shift()! : queue[0]));
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("installChunkReloadRecovery (#1131)", () => {
  it("reloads when a newer build has been deployed since boot", async () => {
    const { win, reload, fire } = makeWindow();
    installChunkReloadRecovery(win, versions("build-1", "build-2"));

    fire();
    await settle();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("leaves a failed import on the current build alone (a network blip)", async () => {
    const { win, reload, fire } = makeWindow();
    installChunkReloadRecovery(win, versions("build-1", "build-1"));

    const event = fire();
    await settle();

    expect(reload).not.toHaveBeenCalled();
    // The error surfaces to the route as it did before #1131.
    expect(event.defaultPrevented).toBe(false);
  });

  it("doesn't reload when either version can't be read", async () => {
    const boot = makeWindow();
    installChunkReloadRecovery(boot.win, versions(null, "build-2"));
    boot.fire();
    const later = makeWindow();
    installChunkReloadRecovery(later.win, versions("build-1", null));
    later.fire();
    await settle();

    expect(boot.reload).not.toHaveBeenCalled();
    expect(later.reload).not.toHaveBeenCalled();
  });

  it("reloads once for a burst of failed imports", async () => {
    const { win, reload, fire } = makeWindow();
    installChunkReloadRecovery(win, versions("build-1", "build-2"));

    fire();
    fire();
    fire();
    await settle();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("the uninstaller removes the listener", async () => {
    const { win, reload, fire, listeners } = makeWindow();
    const uninstall = installChunkReloadRecovery(
      win,
      versions("build-1", "build-2")
    );

    uninstall();
    fire();
    await settle();

    expect(listeners).toHaveLength(0);
    expect(reload).not.toHaveBeenCalled();
  });
});
