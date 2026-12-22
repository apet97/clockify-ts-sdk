import type { OperationSchema } from "../operations.js";

/** What a value must be when it is not null. The catalog writes a field that can be null as its form beside `{ type: "null" }`. */
export function formBesideNull(schema: OperationSchema): OperationSchema {
    const forms = schema.anyOf?.filter(({ type }) => type !== "null") ?? [];
    return forms.length === 1 && forms.length < schema.anyOf!.length ? forms[0]! : schema;
}
