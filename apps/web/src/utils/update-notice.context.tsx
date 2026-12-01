import React, { createContext, useContext } from "react";

import { useAppVersion } from "./app-version.util";

/**
 * What the update banner says (#1128). `update-available`: a newer build is
 * deployed, and `release` names it when it's a release ("1.4.0").
 */
export type UpdateBannerNotice = {
  kind: "update-available";
  release: string | null;
};

export interface UpdateNotice {
  /** The banner is showing: a notice exists and hasn't been dismissed. */
  open: boolean;
  notice: UpdateBannerNotice | null;
  dismiss: () => void;
}

const CLOSED: UpdateNotice = { open: false, notice: null, dismiss: () => {} };

export const UpdateNoticeContext = createContext<UpdateNotice>(CLOSED);

/**
 * Owns the app-version poll once (#797), so the update banner and the skip
 * links ("Skip to notifications" while the notice is up) read one state.
 */
export const UpdateNoticeProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { updateAvailable, latestRelease, dismiss } = useAppVersion();
  const notice: UpdateBannerNotice | null = updateAvailable
    ? { kind: "update-available", release: latestRelease }
    : null;
  return (
    <UpdateNoticeContext.Provider
      value={{ open: notice !== null, notice, dismiss }}
    >
      {children}
    </UpdateNoticeContext.Provider>
  );
};

/** The update notice's state; closed when no provider is mounted. */
export function useUpdateNotice(): UpdateNotice {
  return useContext(UpdateNoticeContext);
}
