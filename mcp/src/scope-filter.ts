export function scopeFilter(
    ids: string[],
    status: "ALL" | "ACTIVE" = "ALL",
): { contains: "CONTAINS"; ids: string[]; status: "ALL" | "ACTIVE" } {
    return { contains: "CONTAINS", ids, status };
}
