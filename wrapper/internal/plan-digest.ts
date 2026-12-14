import { isRecord } from "./is-record.js";

function dataField(record: object, key: string): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("Plans require enumerable data properties and dense arrays.");
    }
    return descriptor.value;
}

function copyJson(value: unknown, ancestors: Set<object>, orderKeys: boolean): unknown {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value;
    if (typeof value !== "object") throw new TypeError("Plan value cannot round-trip through JSON.");
    if (ancestors.has(value)) throw new TypeError("Plans cannot contain circular references.");
    ancestors.add(value);
    const prototype: unknown = Object.getPrototypeOf(value);
    const keys = Reflect.ownKeys(value);
    let copy: object;
    if (Array.isArray(value)) {
        // A plain dense array owns exactly its indices and length. Check the count before iterating a sparse input.
        const length: unknown = Object.getOwnPropertyDescriptor(value, "length")?.value;
        if (prototype !== Array.prototype || length !== keys.length - 1) {
            throw new TypeError("Plan arrays must be dense and have no extra properties.");
        }
        copy = Array.from({ length }, (_, index) => copyJson(dataField(value, String(index)), ancestors, orderKeys));
    } else {
        if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Plans require plain JSON records.");
        if (orderKeys && keys.every(key => typeof key === "string")) keys.sort();
        copy = Object.fromEntries(keys.map((key) => {
            if (typeof key !== "string" || ["__proto__", "constructor", "prototype", "toJSON"].includes(key)) {
                throw new TypeError("Unsafe plan property.");
            }
            return [key, copyJson(dataField(value, key), ancestors, orderKeys)];
        }));
    }
    ancestors.delete(value);
    return Object.freeze(copy);
}

/** Detach and freeze the exact JSON data to inspect, hash and send before the first asynchronous step. */
export function snapshotJson<T>(value: T, orderKeys = false): T {
    return copyJson(value, new Set(), orderKeys) as T;
}

// Sort keys at serialization time so that even integer-like names use lexical order.
export function canonical(value: unknown): string {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (isRecord(value)) {
        const fields = Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical(value[key]));
        return "{" + fields.join(",") + "}";
    }
    return JSON.stringify(value);
}

/** Stable journal identity for a plan. A digest does not authenticate its author. */
export async function planDigest(value: unknown): Promise<string> {
    const bytes = new TextEncoder().encode(canonical(snapshotJson(value)));
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
