/**
 * `db:create-org` — provision a full organization for an EXISTING user
 * (#190, the portalai CLI's `org create` spawn target). Rides the same
 * ApplicationService transaction first-login provisioning uses.
 *
 * With `--send-email` (#1184), once the org is committed it emails the owner
 * that it's ready, when this process can send email; `emailed` in the output
 * says whether it went. A failed send never fails the command: the org exists.
 *
 * Usage: tsx src/db/create-org.ts --owner-email <email> --name <name>
 *          [--send-email]
 */
import { NAME_MAX_LENGTH, tooLongMessage } from "@portalai/core/contracts";

import { ApplicationService } from "../services/application.service.js";
import { MailerService } from "../services/mailer.service.js";
import { renderOrganizationReadyEmail } from "../emails/organization-ready.email.js";
import { inviteLinkBase } from "../utils/invite-link.util.js";
import { closeDatabase } from "./client.js";

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const ownerEmail = arg("--owner-email");
  const name = arg("--name")?.trim();
  if (!ownerEmail || !name) {
    throw new Error(
      "Usage: db:create-org -- --owner-email <email> --name <name>"
    );
  }
  // #801: the same name limit the API holds every other name to.
  if (name.length > NAME_MAX_LENGTH) {
    throw new Error(
      `Usage: db:create-org -- --name: ${tooLongMessage("Name", NAME_MAX_LENGTH)}`
    );
  }
  const sendEmail = process.argv.includes("--send-email");
  // Checked before provisioning, so a bad origin refuses before the org
  // exists rather than leaving one with no email.
  const signInUrl =
    sendEmail && MailerService.isEnabled() ? inviteLinkBase() : null;
  const result = await ApplicationService.createOrganizationForEmail(
    ownerEmail,
    name
  );
  let emailed = false;
  if (signInUrl) {
    const outcome = await MailerService.send(
      renderOrganizationReadyEmail({
        to: ownerEmail.trim().toLowerCase(),
        organizationName: result.organization.name,
        signInUrl,
      })
    );
    emailed = outcome.status === "sent";
    if (!emailed) {
      console.error(
        `The organization was created, but the ready email wasn't sent (${outcome.status === "failed" ? outcome.errorCode : "unknown"}).`
      );
    }
  }
  // #1114: `stationId` is the new org's Administrate station, the first one
  // provisioning creates, now that orgs have no default.
  console.log(
    JSON.stringify({
      organizationId: result.organization.id,
      stationId: result.stationIds[0] ?? null,
      emailed,
    })
  );
}

main()
  .then(async () => {
    await closeDatabase();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closeDatabase().catch(() => {});
    process.exit(1);
  });
