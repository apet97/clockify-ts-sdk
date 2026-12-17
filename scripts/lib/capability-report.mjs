import { isDeepStrictEqual as equal } from "node:util";

/**
 * The controls keep the target, date range, filters, subject and role fixed. The local controls also have to contain
 * time. An empty report could hide the target. Compilation additionally needs the same cost request to succeed with the
 * workspace cost switch on, under otherwise identical settings.
 */
export function costReportControls(run, index, action) {
    const row = run.rows[index];
    if (!["reports.summary", "reports.detailed", "reports.weekly"].includes(action) ||
        row.case !== "probe" || row.method !== "POST" || row.status !== 400 || row.code !== 501 ||
        run.settings[row.settings]?.isCostRateActive !== false || !["COST", "PROFIT"].includes(row.entity?.measure) ||
        row.request?.body?.amountShown !== row.entity.measure) return;
    const controls = [];
    for (const measure of ["HIDE_AMOUNT", "EARNED"]) {
        const entity = { ...row.entity, measure };
        const request = { ...row.request, body: { ...row.request.body, amountShown: measure } };
        const control = run.rows.findIndex((other) =>
            other.case === "probe" && other.status === 200 && other.operationId === row.operationId &&
            other.role === row.role && other.plan === row.plan && other.region === row.region &&
            other.tokenType === row.tokenType && other.settings === row.settings &&
            other.method === row.method && other.path === row.path && equal(entity, other.entity) &&
            equal(request, other.request) && other.response?.totals?.length === 1 &&
            other.response.totals[0].entriesCount > 0 && other.response.totals[0].totalTime > 0);
        if (control < 0) return;
        controls.push(control);
    }
    return controls;
}
