import {
  buildCsp,
  cspInputFromEnv,
  uploadOriginFor,
  CspConfigError,
  CHART_SANDBOX_CSP,
  DEFAULT_BASEMAP_ORIGINS,
  GOOGLE_ORIGINS,
  type CspInput,
} from "../../scripts/csp-policy.mjs";

/**
 * The web app's Content-Security-Policy builder (#1285). One pure function
 * whose output every surface sends (Vite, the image's nginx, CloudFront), so
 * these cases pin the policy itself; the surfaces only pin that they send it.
 */

/** Parse a policy value into directive → sources. */
const directives = (value: string): Record<string, string[]> =>
  Object.fromEntries(
    value.split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    })
  );

const policyFor = (env: Record<string, string | undefined>) =>
  buildCsp(cspInputFromEnv(env));

describe("cspInputFromEnv + buildCsp", () => {
  it("defaults to an enforced policy with the default basemap and a same-origin report endpoint", () => {
    const csp = policyFor({});
    const d = directives(csp.value);

    expect(csp.name).toBe("Content-Security-Policy");
    expect(d["default-src"]).toEqual(["'self'"]);
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["base-uri"]).toEqual(["'none'"]);
    expect(d["form-action"]).toEqual(["'self'"]);
    expect(d["font-src"]).toEqual(["'self'"]);
    expect(d["style-src"]).toEqual(["'self'", "'unsafe-inline'"]);
    expect(d["worker-src"]).toEqual(["'self'", "blob:"]);
    expect(d["script-src"]).toEqual(["'self'"]);
    for (const origin of DEFAULT_BASEMAP_ORIGINS) {
      expect(d["connect-src"]).toContain(origin);
      expect(d["img-src"]).toContain(origin);
    }
    expect(d["report-uri"]).toEqual(["/api/public/csp-report"]);
    expect(d["report-to"]).toEqual(["csp"]);
    expect(csp.reportingEndpoints).toBe('csp="/api/public/csp-report"');
  });

  it("pins the default basemap origins to CARTO's style, tile, glyph and sprite hosts and OSM", () => {
    expect([...DEFAULT_BASEMAP_ORIGINS].sort()).toEqual(
      [
        "https://basemaps.cartocdn.com",
        "https://tiles.basemaps.cartocdn.com",
        "https://tiles-a.basemaps.cartocdn.com",
        "https://tiles-b.basemaps.cartocdn.com",
        "https://tiles-c.basemaps.cartocdn.com",
        "https://tiles-d.basemaps.cartocdn.com",
        "https://tile.openstreetmap.org",
      ].sort()
    );
  });

  it("report-only changes only the header name", () => {
    const enforced = policyFor({ CSP_MODE: "enforce" });
    const reportOnly = policyFor({ CSP_MODE: "report-only" });
    expect(reportOnly.name).toBe("Content-Security-Policy-Report-Only");
    expect(reportOnly.value).toBe(enforced.value);
  });

  it("refuses an unknown CSP_MODE", () => {
    expect(() => cspInputFromEnv({ CSP_MODE: "off" })).toThrow(CspConfigError);
  });

  it("puts the API origin in connect-src and points the report endpoint at it", () => {
    const csp = policyFor({ API_ORIGIN: "https://api-dev.portalsai.io/" });
    const d = directives(csp.value);
    expect(d["connect-src"]).toContain("https://api-dev.portalsai.io");
    expect(d["report-uri"]).toEqual([
      "https://api-dev.portalsai.io/api/public/csp-report",
    ]);
    expect(csp.reportingEndpoints).toBe(
      'csp="https://api-dev.portalsai.io/api/public/csp-report"'
    );
  });

  it("an explicit CSP_REPORT_URI wins", () => {
    const d = directives(
      policyFor({ CSP_REPORT_URI: "https://reports.example.test/csp" }).value
    );
    expect(d["report-uri"]).toEqual(["https://reports.example.test/csp"]);
  });

  it("an OIDC issuer is allowed to connect and to frame (silent renew)", () => {
    const d = directives(
      policyFor({
        AUTH_PROVIDER: "oidc",
        OIDC_ISSUER: "https://idp.customer.test/realms/portal",
      }).value
    );
    expect(d["connect-src"]).toContain("https://idp.customer.test");
    expect(d["frame-src"]).toContain("https://idp.customer.test");
    // The renew iframe lands back on the app's own origin (redirect_uri), so
    // the app document must be frameable by itself, and only by itself.
    expect(d["frame-ancestors"]).toEqual(["'self'"]);
  });

  it("refuses OIDC with no issuer", () => {
    expect(() => cspInputFromEnv({ AUTH_PROVIDER: "oidc" })).toThrow(
      CspConfigError
    );
  });

  it("an Auth0 tenant is allowed to connect but never to frame", () => {
    for (const domain of [
      "tenant.us.auth0.com",
      "https://tenant.us.auth0.com",
    ]) {
      const d = directives(policyFor({ AUTH0_DOMAIN: domain }).value);
      expect(d["connect-src"]).toContain("https://tenant.us.auth0.com");
      expect(d["frame-src"]).toEqual(["'self'"]);
      expect(d["frame-ancestors"]).toEqual(["'none'"]);
    }
  });

  it("the upload origin is derived from the UPLOAD_S3_* the API uses", () => {
    const d = directives(
      policyFor({
        UPLOAD_S3_BUCKET: "portalai-dev-uploads",
        UPLOAD_S3_REGION: "us-east-1",
      }).value
    );
    expect(d["connect-src"]).toContain(
      "https://portalai-dev-uploads.s3.us-east-1.amazonaws.com"
    );
  });

  it("an explicit UPLOAD_ORIGIN wins over the derived one", () => {
    const d = directives(
      policyFor({
        UPLOAD_ORIGIN: "https://uploads.customer.test/",
        UPLOAD_S3_BUCKET: "b",
        UPLOAD_S3_REGION: "us-east-1",
      }).value
    );
    expect(d["connect-src"]).toContain("https://uploads.customer.test");
    expect(d["connect-src"].join(" ")).not.toContain("amazonaws.com");
  });

  it("BASEMAP_MODE=none allows no basemap host", () => {
    const d = directives(policyFor({ BASEMAP_MODE: "none" }).value);
    const all = Object.values(d).flat().join(" ");
    expect(all).not.toContain("cartocdn");
    expect(all).not.toContain("openstreetmap");
    expect(d["img-src"]).toEqual(["'self'", "data:", "blob:"]);
  });

  it("BASEMAP_MODE=custom allows exactly the style URLs' origins", () => {
    const d = directives(
      policyFor({
        BASEMAP_MODE: "custom",
        BASEMAP_STYLE_URL: "https://tiles.customer.test/styles/light.json",
        BASEMAP_STYLE_URL_DARK: "https://dark.customer.test/styles/dark.json",
      }).value
    );
    expect(d["connect-src"]).toEqual(
      expect.arrayContaining([
        "https://tiles.customer.test",
        "https://dark.customer.test",
      ])
    );
    expect(d["connect-src"].join(" ")).not.toContain("cartocdn");
  });

  it("BASEMAP_HOSTS wins for custom (a style that names other tile/glyph hosts)", () => {
    const d = directives(
      policyFor({
        BASEMAP_MODE: "custom",
        BASEMAP_STYLE_URL: "https://styles.customer.test/light.json",
        BASEMAP_HOSTS:
          "https://styles.customer.test, https://glyphs.customer.test/fonts",
      }).value
    );
    expect(d["img-src"]).toEqual(
      expect.arrayContaining([
        "https://styles.customer.test",
        "https://glyphs.customer.test",
      ])
    );
  });

  it("refuses custom with no style URL", () => {
    expect(() => cspInputFromEnv({ BASEMAP_MODE: "custom" })).toThrow(
      CspConfigError
    );
  });

  it("refuses an unknown BASEMAP_MODE", () => {
    expect(() => cspInputFromEnv({ BASEMAP_MODE: "satellite" })).toThrow(
      CspConfigError
    );
  });

  it.each([
    ["*"],
    ["https://*"],
    ["https://*.customer.test"],
    ["*.customer.test"],
    ["https://tiles.customer.test, https://*"],
  ])("refuses a wildcard basemap host: %s", (hosts) => {
    expect(() =>
      cspInputFromEnv({
        BASEMAP_MODE: "custom",
        BASEMAP_STYLE_URL: "https://styles.customer.test/light.json",
        BASEMAP_HOSTS: hosts,
      })
    ).toThrow(/BASEMAP_HOSTS/);
  });

  it.each([["data:"], ["javascript:alert(1)"], ["ftp://tiles.customer.test"]])(
    "refuses a host that isn't http(s): %s",
    (host) => {
      expect(() =>
        cspInputFromEnv({
          BASEMAP_MODE: "custom",
          BASEMAP_STYLE_URL: "https://styles.customer.test/light.json",
          BASEMAP_HOSTS: host,
        })
      ).toThrow(/BASEMAP_HOSTS/);
    }
  );

  it("refuses a wildcard in any origin input, not only basemap hosts", () => {
    expect(() =>
      cspInputFromEnv({ API_ORIGIN: "https://*.example.test" })
    ).toThrow(/API_ORIGIN/);
  });

  it("still takes a bare host with a port (an S3-compatible endpoint)", () => {
    const d = directives(
      policyFor({
        BASEMAP_MODE: "custom",
        BASEMAP_STYLE_URL: "https://styles.customer.test/light.json",
        BASEMAP_HOSTS: "tiles.customer.test:8443",
      }).value
    );
    expect(d["img-src"]).toContain("https://tiles.customer.test:8443");
  });

  it("refuses an origin it can't parse", () => {
    expect(() => cspInputFromEnv({ API_ORIGIN: "not a url" })).toThrow(
      CspConfigError
    );
  });

  it("Google hosts appear only when the Picker is configured", () => {
    const off = directives(policyFor({}).value);
    expect(Object.values(off).flat().join(" ")).not.toContain("google");

    const on = directives(policyFor({ CSP_GOOGLE: "on" }).value);
    expect(on["script-src"]).toEqual(
      expect.arrayContaining(GOOGLE_ORIGINS.script)
    );
    expect(on["connect-src"]).toEqual(
      expect.arrayContaining(GOOGLE_ORIGINS.connect)
    );
    expect(on["frame-src"]).toEqual(
      expect.arrayContaining(GOOGLE_ORIGINS.frame)
    );
  });

  it("CSP_GOOGLE=auto follows GOOGLE_OAUTH_CLIENT_ID's presence and never emits its value", () => {
    const value = policyFor({
      GOOGLE_OAUTH_CLIENT_ID: "1234-secretish.apps.googleusercontent.com",
    }).value;
    expect(value).toContain("https://apis.google.com");
    expect(value).not.toContain("1234-secretish");

    expect(
      policyFor({ CSP_GOOGLE: "off", GOOGLE_OAUTH_CLIENT_ID: "x" }).value
    ).not.toContain("google");
  });

  it("refuses an unknown CSP_GOOGLE", () => {
    expect(() => cspInputFromEnv({ CSP_GOOGLE: "yes" })).toThrow(
      CspConfigError
    );
  });

  it("dev inline-script hashes go to script-src only, and HMR origins to connect-src", () => {
    const input: CspInput = {
      ...cspInputFromEnv({}),
      dev: {
        inlineScriptHashes: ["sha256-abc123="],
        hmrOrigins: ["ws://localhost:3000"],
      },
    };
    const d = directives(buildCsp(input).value);
    expect(d["script-src"]).toEqual(["'self'", "'sha256-abc123='"]);
    expect(d["connect-src"]).toContain("ws://localhost:3000");
    expect(d["style-src"]).not.toContain("'sha256-abc123='");
  });

  it("never emits a wildcard, a bare scheme, unsafe-eval or inline scripts", () => {
    const everything = policyFor({
      API_ORIGIN: "https://api.example.test",
      AUTH_PROVIDER: "oidc",
      OIDC_ISSUER: "https://idp.example.test",
      UPLOAD_S3_BUCKET: "b",
      UPLOAD_S3_REGION: "eu-west-1",
      CSP_GOOGLE: "on",
    }).value;
    const d = directives(everything);
    const sources = Object.values(d).flat();
    expect(sources.some((s) => s.includes("*"))).toBe(false);
    expect(sources).not.toContain("https:");
    expect(sources).not.toContain("http:");
    expect(everything).not.toContain("'unsafe-eval'");
    expect(d["script-src"]).not.toContain("'unsafe-inline'");
  });

  it("de-duplicates and sorts origins after the keywords", () => {
    const d = directives(
      policyFor({
        API_ORIGIN: "https://z.example.test",
        UPLOAD_ORIGIN: "https://a.example.test",
        BASEMAP_MODE: "custom",
        BASEMAP_STYLE_URL: "https://a.example.test/style.json",
      }).value
    );
    expect(d["connect-src"]).toEqual([
      "'self'",
      "https://a.example.test",
      "https://z.example.test",
    ]);
  });

  it("pins the chart sandbox's own policy", () => {
    expect(CHART_SANDBOX_CSP).toBe(
      "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'"
    );
  });
});

describe("uploadOriginFor", () => {
  it("AWS S3 with no endpoint uses the regional virtual-host bucket origin", () => {
    expect(uploadOriginFor({ bucket: "uploads", region: "eu-west-1" })).toBe(
      "https://uploads.s3.eu-west-1.amazonaws.com"
    );
  });

  // The API passes forcePathStyle to the SDK only with an endpoint
  // (buildS3ClientConfig), and the chart defaults it to true.
  it("AWS S3 with no endpoint ignores forcePathStyle, as the API's client does", () => {
    expect(
      uploadOriginFor({
        bucket: "uploads",
        region: "us-east-1",
        forcePathStyle: true,
      })
    ).toBe("https://uploads.s3.us-east-1.amazonaws.com");
  });

  // The SDK addresses a bucket that isn't one DNS label path-style.
  it.each(["uploads.acme.corp", "ab", "Uploads"])(
    "AWS S3 bucket %s, which can't be a virtual host, uses the regional endpoint",
    (bucket) => {
      expect(uploadOriginFor({ bucket, region: "eu-west-1" })).toBe(
        "https://s3.eu-west-1.amazonaws.com"
      );
    }
  );

  it("an endpoint with a bucket that can't be a virtual host is the endpoint's origin", () => {
    expect(
      uploadOriginFor({
        endpoint: "https://s3.customer.test",
        bucket: "uploads.acme.corp",
        forcePathStyle: false,
      })
    ).toBe("https://s3.customer.test");
  });

  it("a path-style endpoint is the endpoint's origin", () => {
    expect(
      uploadOriginFor({
        endpoint: "https://s3.customer.test/",
        bucket: "portalai-uploads",
        forcePathStyle: true,
      })
    ).toBe("https://s3.customer.test");
  });

  it("a virtual-host endpoint puts the bucket in front of the endpoint host", () => {
    expect(
      uploadOriginFor({
        endpoint: "http://minio.local:9000",
        bucket: "uploads",
        forcePathStyle: false,
      })
    ).toBe("http://uploads.minio.local:9000");
  });

  it("nothing configured is no upload origin", () => {
    expect(uploadOriginFor({})).toBeNull();
    expect(cspInputFromEnv({}).uploadOrigin).toBeNull();
  });
});
