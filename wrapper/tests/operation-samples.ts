import type { Operation, OperationInput, OperationSchema } from "../operations.js";

/** A value that fits a schema: every field when `full`, else only the required ones. */
export function sample(schema: OperationSchema, full: boolean, required = false): unknown {
    const { type } = schema;
    if (schema.format === "binary") return new Blob(["bytes"]);
    if (schema.anyOf) return sample(schema.anyOf[0]!, full);
    if (schema.enum) return schema.enum[0];
    if (type === "object" || schema.properties) {
        const own = Object.entries(schema.properties ?? {}).filter(
            ([name]) => full || schema.required?.includes(name),
        );
        return Object.fromEntries(own.map(([name, child]) => [name, sample(child, full, schema.required?.includes(name) === true)]));
    }
    if (type === "array") {
        const length = Math.max(schema.minItems ?? 0, full || required ? 1 : 0); // a required list needs one value
        return Array.from({ length }, () => sample(schema.items ?? {}, full));
    }
    if (type === "boolean") return false;
    if (type === "integer" || type === "number") return schema.minimum ?? 1;
    if (schema.pattern?.includes("#")) return "#aabbcc";
    // Clockify refuses a date-time or email that is not one (wrapper/input-limits.ts), so the samples are real ones.
    if (schema.format === "date-time") return "2024-01-01T00:00:00Z";
    if (schema.format === "email") return "someone@example.com";
    return "value".padEnd(schema.minLength ?? 0, "x");
}

/** An input for an operation that its own input checks accept. */
export function inputFor(operation: Operation, full: boolean): OperationInput {
    const built = sample(operation.input, full) as OperationInput;
    return operation.path.includes("{workspaceId}") ? { workspaceId: "w", ...built } : built;
}
