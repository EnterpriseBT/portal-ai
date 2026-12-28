import type { ZodType, z } from "zod";

export abstract class Tool<TSchema extends ZodType = ZodType> {
  abstract slug: string;
  abstract name: string;
  abstract description: string;

  abstract get schema(): TSchema;

  validate(input: unknown): z.infer<TSchema> {
    return this.schema.parse(input);
  }

  abstract build(...args: unknown[]): unknown;
}
