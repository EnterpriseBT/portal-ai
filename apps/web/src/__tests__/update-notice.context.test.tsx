import { jest } from "@jest/globals";
import type { FC } from "react";

// ── Mocks ───────────────────────────────────────────────────────────

const mockUseAppVersion = jest.fn<
  () => {
    updateAvailable: boolean;
    latestRelease: string | null;
    dismiss: () => void;
  }
>();

jest.unstable_mockModule("../utils/app-version.util", () => ({
  useAppVersion: mockUseAppVersion,
}));

const { render, screen } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const {
  UpdateNoticeProvider,
  useRegisterReleaseArrival,
  useRegisterUpdateNoticeHidden,
  useUpdateNotice,
} = await import("../utils/update-notice.context");
const { SkipLinks } = await import("../components/SkipLinks.component");

/** Registers an arrival the way the root route does. */
const Arrival: FC<{
  version: string | null;
  acknowledge: () => Promise<void>;
}> = ({ version, acknowledge }) => {
  useRegisterReleaseArrival({ version, acknowledge });
  return null;
};

/** Reports the current route's flag the way the root route does (#1296). */
const Hidden: FC<{ hidden: boolean }> = ({ hidden }) => {
  useRegisterUpdateNoticeHidden(hidden);
  return null;
};

/** Shows the shared notice and exposes its two actions. */
const Probe: FC = () => {
  const { open, notice, dismiss, openNotes } = useUpdateNotice();
  return (
    <div>
      <span data-testid="open">{String(open)}</span>
      <span data-testid="notice">{JSON.stringify(notice)}</span>
      <button type="button" onClick={dismiss}>
        dismiss
      </button>
      <button type="button" onClick={openNotes}>
        open notes
      </button>
    </div>
  );
};

const noUpdate = () =>
  mockUseAppVersion.mockReturnValue({
    updateAvailable: false,
    latestRelease: null,
    dismiss: jest.fn(),
  });

describe("UpdateNoticeProvider — release arrival (#1128)", () => {
  it("announces a registered arrival with a link to its notes", () => {
    noUpdate();
    render(
      <UpdateNoticeProvider>
        <Arrival version="1.4.0" acknowledge={jest.fn(async () => {})} />
        <Probe />
      </UpdateNoticeProvider>
    );

    expect(screen.getByTestId("open")).toHaveTextContent("true");
    expect(JSON.parse(screen.getByTestId("notice").textContent!)).toEqual({
      kind: "release-arrival",
      release: "1.4.0",
      notesHref: "/help?tab=version-history#version-history-entry-1-4-0",
    });
  });

  it("lets an available update win over an arrival", () => {
    mockUseAppVersion.mockReturnValue({
      updateAvailable: true,
      latestRelease: "1.5.0",
      dismiss: jest.fn(),
    });
    render(
      <UpdateNoticeProvider>
        <Arrival version="1.4.0" acknowledge={jest.fn(async () => {})} />
        <Probe />
      </UpdateNoticeProvider>
    );

    expect(JSON.parse(screen.getByTestId("notice").textContent!)).toEqual({
      kind: "update-available",
      release: "1.5.0",
    });
  });

  it("acknowledges the arrival on dismiss", async () => {
    noUpdate();
    const user = userEvent.setup();
    const acknowledge = jest.fn(async () => {});
    render(
      <UpdateNoticeProvider>
        <Arrival version="1.4.0" acknowledge={acknowledge} />
        <Probe />
      </UpdateNoticeProvider>
    );

    await user.click(screen.getByRole("button", { name: "dismiss" }));
    expect(acknowledge).toHaveBeenCalledTimes(1);
  });

  it("acknowledges the arrival when its notes are opened", async () => {
    noUpdate();
    const user = userEvent.setup();
    const acknowledge = jest.fn(async () => {});
    render(
      <UpdateNoticeProvider>
        <Arrival version="1.4.0" acknowledge={acknowledge} />
        <Probe />
      </UpdateNoticeProvider>
    );

    await user.click(screen.getByRole("button", { name: "open notes" }));
    expect(acknowledge).toHaveBeenCalledTimes(1);
  });

  it("announces nothing with no arrival registered", () => {
    noUpdate();
    render(
      <UpdateNoticeProvider>
        <Arrival version={null} acknowledge={jest.fn(async () => {})} />
        <Probe />
      </UpdateNoticeProvider>
    );

    expect(screen.getByTestId("open")).toHaveTextContent("false");
    expect(screen.getByTestId("notice")).toHaveTextContent("null");
  });
});

describe("UpdateNoticeProvider — held back on chrome-less routes (#1296)", () => {
  it("holds back an arrival while the route hides the notice", () => {
    noUpdate();
    render(
      <UpdateNoticeProvider>
        <Hidden hidden />
        <Arrival version="1.4.0" acknowledge={jest.fn(async () => {})} />
        <Probe />
      </UpdateNoticeProvider>
    );

    expect(screen.getByTestId("open")).toHaveTextContent("false");
    expect(screen.getByTestId("notice")).toHaveTextContent("null");
  });

  it("holds back an available update while the route hides the notice", () => {
    mockUseAppVersion.mockReturnValue({
      updateAvailable: true,
      latestRelease: "1.5.0",
      dismiss: jest.fn(),
    });
    render(
      <UpdateNoticeProvider>
        <Hidden hidden />
        <Probe />
      </UpdateNoticeProvider>
    );

    expect(screen.getByTestId("open")).toHaveTextContent("false");
  });

  it("shows the held-back arrival on the next route, unacknowledged", () => {
    noUpdate();
    const acknowledge = jest.fn(async () => {});
    const { rerender } = render(
      <UpdateNoticeProvider>
        <Hidden hidden />
        <Arrival version="1.4.0" acknowledge={acknowledge} />
        <Probe />
      </UpdateNoticeProvider>
    );

    rerender(
      <UpdateNoticeProvider>
        <Hidden hidden={false} />
        <Arrival version="1.4.0" acknowledge={acknowledge} />
        <Probe />
      </UpdateNoticeProvider>
    );

    expect(screen.getByTestId("open")).toHaveTextContent("true");
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it("stays held back while any reporter still hides it", () => {
    noUpdate();
    const { rerender } = render(
      <UpdateNoticeProvider>
        <Hidden hidden />
        <Hidden hidden />
        <Arrival version="1.4.0" acknowledge={jest.fn(async () => {})} />
        <Probe />
      </UpdateNoticeProvider>
    );

    rerender(
      <UpdateNoticeProvider>
        <Hidden hidden={false} />
        <Hidden hidden />
        <Arrival version="1.4.0" acknowledge={jest.fn(async () => {})} />
        <Probe />
      </UpdateNoticeProvider>
    );
    expect(screen.getByTestId("open")).toHaveTextContent("false");

    rerender(
      <UpdateNoticeProvider>
        <Hidden hidden={false} />
        <Hidden hidden={false} />
        <Arrival version="1.4.0" acknowledge={jest.fn(async () => {})} />
        <Probe />
      </UpdateNoticeProvider>
    );
    expect(screen.getByTestId("open")).toHaveTextContent("true");
  });

  it("offers no skip link to the notifications while held back", () => {
    noUpdate();
    render(
      <UpdateNoticeProvider>
        <Hidden hidden />
        <Arrival version="1.4.0" acknowledge={jest.fn(async () => {})} />
        <SkipLinks />
      </UpdateNoticeProvider>
    );

    expect(
      screen.queryByRole("link", { name: "Skip to notifications" })
    ).not.toBeInTheDocument();
  });
});
