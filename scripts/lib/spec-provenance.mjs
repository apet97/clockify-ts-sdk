import { createHash } from "node:crypto";

export function specProvenanceIssues(record, readFile) {
    const issues = [];
    for (const key of ["correctedLocal", "officialSnapshot"]) {
        const { path, sha256, bytes } = record?.[key] ?? {};
        if (typeof path !== "string" || !/^[0-9a-f]{64}$/.test(sha256 ?? "") || !Number.isInteger(bytes)) {
            issues.push(`${key} must record path, sha256 and bytes`);
            continue;
        }
        const content = readFile(path);
        const actual = createHash("sha256").update(content).digest("hex");
        if (actual !== sha256 || content.length !== bytes) {
            issues.push(
                `${path} is sha256 ${actual}, ${content.length} bytes; ${key} records sha256 ${sha256}, ${bytes} bytes`,
            );
        }
    }
    return issues;
}
