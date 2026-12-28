/**
 * Public surface of the demo custom webhook toolpack (#510).
 *
 * `handler` is the Lambda function-URL entry point (the deployed artifact sets
 * `Handler: index.handler`).
 */

/** @keep the Lambda handler, named in infra/cloudformation/demo-toolpack.yml */
export { handler } from "./handler.js";
