import { createHash } from "node:crypto";

/** Whether the official document is the one that the record names. The corrected one is generated: `npm run model:drift` checks it. */
export function specProvenanceIssues(record, readFile) {
    const { path, sha256, bytes } = record?.officialSnapshot ?? {};
    if (typeof path !== "string" || !/^[0-9a-f]{64}$/.test(sha256 ?? "") || !Number.isInteger(bytes)) {
        return ["officialSnapshot must record path, sha256 and bytes"];
    }
    const content = readFile(path);
    const actual = createHash("sha256").update(content).digest("hex");
    if (actual === sha256 && content.length === bytes) return [];
    return [`${path} is sha256 ${actual}, ${content.length} bytes; officialSnapshot records sha256 ${sha256}, ${bytes} bytes`];
}
