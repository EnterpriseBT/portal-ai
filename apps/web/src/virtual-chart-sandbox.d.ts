/**
 * The chart sandbox document's URL (#1285): `/assets/chart-sandbox-<hash>.html`
 * in a build, a dev-server path under `vite`. Provided by vite.config.ts's
 * chartSandbox() plugin.
 */
declare module "virtual:chart-sandbox-url" {
  const url: string;
  export default url;
}
