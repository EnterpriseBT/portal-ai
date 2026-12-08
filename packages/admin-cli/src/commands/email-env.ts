/**
 * Email config for the app scripts the CLI spawns (#1184): `member invite`
 * and `org create`. On an AWS env the script runs on the operator's machine,
 * so the CLI reads the env's settings from SSM and hands them over, and the
 * operator's own AWS session sends through SES (`iam.yml` grants it).
 *
 * - `email-from` missing means the env has email off: the provider is passed
 *   as `off` (explicitly, so apps/api's local `.env` can't switch it on for a
 *   deployed env), and the command still does its work (an invitation is still made and its
 *   link printed, since that's how it's shared without email).
 * - `email-configuration-set` is optional (bounce statuses need it).
 * - `web-app-url` is required: an invitation link built on anything else
 *   can't be opened, so its absence is "not configured" (exit 3).
 * - When email is on and this run sends, the operator's AWS credentials go
 *   over as env vars (#1238): the script loads apps/api's `.env`, whose placeholder AWS keys
 *   would otherwise shadow an `aws login` / profile / SSO session.
 *
 * Local envs read all of it from apps/api's `.env`.
 */

import {
  EnvNotConfiguredError,
  getParam,
  isAwsNotFound,
  operatorAwsEnv,
} from "@portalai/cli-env";
import type { EnvironmentDefinition } from "@portalai/cli-env";

/** An SSM value, or null when the parameter doesn't exist. */
async function optionalParam(
  def: EnvironmentDefinition,
  name: string
): Promise<string | null> {
  try {
    return await getParam(def, name);
  } catch (err) {
    if (isAwsNotFound(err)) return null;
    throw err;
  }
}

export async function appEmailEnv(
  def: EnvironmentDefinition,
  opts: { send: boolean }
): Promise<Record<string, string>> {
  if (!def.aws) return {};
  const webAppUrl = await optionalParam(def, "web-app-url");
  if (!webAppUrl) {
    throw new EnvNotConfiguredError(
      `WEB_APP_URL is not set for ${def.name} (SSM web-app-url) — set it with \`portalops vars set WEB_APP_URL <origin> --env ${def.name}\``
    );
  }
  const env: Record<string, string> = { WEB_APP_URL: webAppUrl };
  const from = await optionalParam(def, "email-from");
  if (!from) return { ...env, EMAIL_PROVIDER: "off" };
  env.EMAIL_PROVIDER = "ses";
  env.EMAIL_FROM = from;
  env.SES_REGION = def.aws.region;
  const configurationSet = await optionalParam(def, "email-configuration-set");
  if (configurationSet) env.SES_CONFIGURATION_SET = configurationSet;
  if (!opts.send) return env;
  return { ...env, ...(await operatorAwsEnv(def)) };
}
