import { renderCspHeadersConf } from "../../scripts/render-csp-headers.mjs";
import { CspConfigError } from "../../scripts/csp-policy.mjs";

/**
 * The web image's response headers (#1285): rendered at container start from
 * the install's env into an nginx include, so each install's policy names its
 * own identity provider, upload store and basemap.
 */
describe("renderCspHeadersConf", () => {
  const lines = (conf: string) =>
    conf.split("\n").filter((line) => line.startsWith("add_header"));

  it("sends the enforced policy, the reporting endpoint and COOP, always", () => {
    const conf = renderCspHeadersConf({
      AUTH_PROVIDER: "oidc",
      OIDC_ISSUER: "https://idp.customer.test/realms/portal",
      BASEMAP_MODE: "none",
    });
    const headers = lines(conf);

    expect(headers).toHaveLength(3);
    for (const line of headers) expect(line.endsWith(" always;")).toBe(true);
    expect(headers[0]).toMatch(/^add_header Content-Security-Policy "/);
    expect(headers[0]).toContain("frame-src 'self' https://idp.customer.test");
    expect(headers[1]).toBe(
      'add_header Reporting-Endpoints "csp=\\"/api/public/csp-report\\"" always;'
    );
    expect(headers[2]).toBe(
      'add_header Cross-Origin-Opener-Policy "same-origin-allow-popups" always;'
    );
  });

  it("names the report-only header in report-only mode", () => {
    const [csp] = lines(
      renderCspHeadersConf({ CSP_MODE: "report-only", BASEMAP_MODE: "none" })
    );
    expect(csp).toMatch(/^add_header Content-Security-Policy-Report-Only "/);
  });

  it("allows exactly a custom basemap's origins", () => {
    const [csp] = lines(
      renderCspHeadersConf({
        BASEMAP_MODE: "custom",
        BASEMAP_STYLE_URL: "https://tiles.customer.test/{z}/{x}/{y}.png",
      })
    );
    expect(csp).toContain("https://tiles.customer.test");
    expect(csp).not.toContain("cartocdn");
    expect(csp).not.toContain("openstreetmap");
  });

  it("escapes nothing it can't: the value holds no double quote or newline", () => {
    const conf = renderCspHeadersConf({});
    const [csp] = lines(conf);
    const value = csp.slice(
      'add_header Content-Security-Policy "'.length,
      -'" always;'.length
    );
    expect(value).not.toMatch(/["\n\\]/);
  });

  it("throws on a config it can't turn into a policy, so the container stops", () => {
    expect(() => renderCspHeadersConf({ BASEMAP_MODE: "custom" })).toThrow(
      CspConfigError
    );
  });
});
