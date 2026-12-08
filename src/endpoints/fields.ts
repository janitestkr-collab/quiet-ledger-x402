import type { Schema } from "../schema.ts";
export const string = (maxLength: number, minLength = 0): Schema => ({ type: "string", minLength, maxLength });
export const integer = (maximum: number, minimum = 0): Schema => ({ type: "integer", minimum, maximum });
export const array = (items: Schema, maxItems: number): Schema => ({ type: "array", items, maxItems });
export const choice = (...values: string[]): Schema => ({ type: "string", enum: values });
export const expectedAddress: Schema = { type: "string", maxLength: 64, pattern: "^(?:0x[0-9A-Fa-f]{40})?$" };
export class InvalidProductInput extends Error {}
