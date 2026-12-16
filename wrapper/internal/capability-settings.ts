export function isLockCutoff(value: unknown): value is string {
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
        !Number.isFinite(Date.parse(value))) return false;
    const day = value.slice(0, 10);
    return new Date(day).toISOString().startsWith(day);
}

export const mirroredSettings = [
    ["timeApprovalEnabled", "approvalSettings.approvalEnabled"],
    ["schedulingEnabled", "schedulingSettings.enabled"],
] as const;

export function invalidSettings(read: (key: string) => unknown): readonly string[] | undefined {
    const cutoff = read("lockTimeEntries");
    if (cutoff != null && !isLockCutoff(cutoff)) return ["lockTimeEntries"];
    return mirroredSettings.find(([outer, inner]) => {
        const a = read(outer), b = read(inner);
        return a !== undefined && b !== undefined && a !== b;
    });
}
