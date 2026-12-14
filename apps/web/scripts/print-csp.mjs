// Prints the web app's Content-Security-Policy for the install described by
// the environment (#1285), as one JSON line:
//   {"name":"Content-Security-Policy","value":"…","reportingEndpoints":"…"}
// The SaaS deploy workflows run it before the frontend stack deploy and pass
// the fields to CloudFront (infra/cloudformation/frontend.yml). It exits 1 on
// a config it can't turn into a policy, so a deploy never ships a permissive
// one.

import { buildCsp, cspInputFromEnv, CspConfigError } from "./csp-policy.mjs";

try {
  process.stdout.write(
    `${JSON.stringify(buildCsp(cspInputFromEnv(process.env)))}\n`
  );
} catch (error) {
  if (!(error instanceof CspConfigError)) throw error;
  process.stderr.write(`print-csp: ${error.message}\n`);
  process.exit(1);
}
