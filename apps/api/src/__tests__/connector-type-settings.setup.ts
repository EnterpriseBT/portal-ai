/**
 * #1362: boot and the seed refuse an offered connector type without the
 * settings its flow needs, and the tests leave CONNECTOR_TYPES unset (all five
 * offered). Placeholders stand in for real keys; a value already set wins.
 * Loaded before any module by both jest configs' `setupFiles`.
 */
const PLACEHOLDERS: Record<string, string> = {
  UPLOAD_S3_BUCKET: "test-uploads",
  GOOGLE_OAUTH_CLIENT_ID: "test-google-client-id",
  GOOGLE_OAUTH_CLIENT_SECRET: "test-google-client-secret",
  GOOGLE_OAUTH_REDIRECT_URI:
    "http://localhost:3001/api/connectors/google-sheets/callback",
  GOOGLE_PICKER_API_KEY: "test-google-picker-key",
  GOOGLE_CLOUD_PROJECT_NUMBER: "000000000000",
  OAUTH_STATE_SECRET: "test-oauth-state-secret",
  MICROSOFT_OAUTH_CLIENT_ID: "test-microsoft-client-id",
  MICROSOFT_OAUTH_CLIENT_SECRET: "test-microsoft-client-secret",
  MICROSOFT_OAUTH_REDIRECT_URI:
    "http://localhost:3001/api/connectors/microsoft-excel/callback",
};

for (const [key, value] of Object.entries(PLACEHOLDERS)) {
  process.env[key] ||= value;
}

export {};
