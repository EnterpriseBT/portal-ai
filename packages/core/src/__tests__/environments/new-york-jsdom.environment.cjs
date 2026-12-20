/* global process */
/**
 * jsdom with the browser's zone set to America/New_York, for a test that
 * needs a local daylight-saving gap (#1398). A test file's own
 * `process.env` is a copy, so the zone is set here, on the worker, and
 * restored on teardown: a worker runs other files after this one.
 */
const { TestEnvironment } = require("jest-environment-jsdom");

class NewYorkJsdomEnvironment extends TestEnvironment {
  async setup() {
    this.previousTz = process.env.TZ;
    process.env.TZ = "America/New_York";
    await super.setup();
  }

  async teardown() {
    if (this.previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = this.previousTz;
    await super.teardown();
  }
}

module.exports = NewYorkJsdomEnvironment;
