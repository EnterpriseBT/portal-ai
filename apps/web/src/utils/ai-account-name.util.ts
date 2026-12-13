import type { AiAccount } from "@portalai/core/registries";

import type { RuntimeConfig } from "./runtime-config.util";

/** What a residency install's own AI account is called when its operator
 *  names none (`web.aiPlatformAccountName`). */
export const DEFAULT_INSTALL_ACCOUNT_NAME = "your organization's install";

/** What the org's own provider account is called when its name is unknown
 *  (the account was deleted after the result). */
export const DEFAULT_ORG_ACCOUNT_NAME = "your organization's account";

/**
 * The name an AI result's account is shown by (#1180): "Portals AI" on the
 * hosted service, and on a residency install the name its operator set, since
 * there the platform account is theirs, not ours. On the org's own provider
 * account (#1181), the name the org gave it.
 */
export function aiAccountName(
  account: AiAccount,
  config: RuntimeConfig,
  orgAccountName?: string | null
): string {
  if (account === "org") return orgAccountName || DEFAULT_ORG_ACCOUNT_NAME;
  if (config.deployMode !== "residency") return "Portals AI";
  return config.aiPlatformAccountName || DEFAULT_INSTALL_ACCOUNT_NAME;
}
