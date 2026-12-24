// Behaviours the SDK and the add-on kit act on, each tied to the model entry it
// rests on (a claim, a policy, or a measured note in the corrected spec). The
// suite checks each one it can reach and says why it cannot check the others,
// so a change in any of them is reported instead of passing silently.

export const SDK_ASSUMPTIONS = Object.freeze([
    {
        id: "clears.project-billable",
        basis: "updateProject.omit.billable",
        source: "claim",
        statement: "A project PUT that omits billable resets it to false, so projectUpdate always sends billable.",
    },
    {
        id: "money.minor-units",
        basis: "updateProjectUserHourlyRate.reply",
        source: "claim",
        statement: "A rate amount is an integer in minor units and is stored unchanged (12345 stays 12345, not 123.45).",
    },
    {
        id: "paging.origin",
        basis: "paging.start",
        source: "policy",
        statement: "Page numbering starts at paging.start, page-size is honoured and consecutive pages do not overlap.",
    },
    {
        id: "paging.last-page",
        basis: "paging.walk",
        source: "policy",
        statement: "A Last-Page: true header is sent only on the last page; iterPages stops on it.",
    },
    {
        id: "paging.cap",
        basis: "paging.cap",
        source: "policy",
        statement: "A page size of paging.cap is accepted and never exceeded.",
    },
    {
        id: "entries.window",
        basis: "dates.entryWindow",
        source: "policy",
        statement: "timeEntries.listForUser with entryListBounds around an entry returns that entry.",
    },
    {
        id: "entries.wall-clock",
        basis: "dates.entryWindow",
        source: "spec",
        statement: "timeEntries.listForUser reads start and end as wall-clock time in the caller's zone and ignores Z (corrected spec, measured 2026-12-21).",
    },
    {
        id: "reports.seconds",
        basis: "generateDetailedReport.presence.response.totals:item.totalTime",
        source: "claim",
        statement: "A report gives time in whole seconds: an entry of one minute is 60 in its row and in the totals of the detailed and the summary report.",
    },
    {
        id: "errors.numeric-code",
        basis: "rest.error.numeric-code",
        source: "claim",
        statement: "A refusal is a JSON object with a numeric code and a message, which the SDK error mapping reads.",
    },
    {
        id: "rate.limit",
        basis: "rate.apiKey.TRIAL",
        source: "claim",
        statement: "The documented API-key request limit and its 429 reply (errors.rateStatus, retry.after429).",
        unchecked: "provoking a 429 would slow every other client of the workspace, so the suite never does",
    },
]);

/** The claims the SDK applies in every environment, so they are judged across environments. */
export const TRANSFERRED_CLAIMS = new Set(SDK_ASSUMPTIONS.filter((a) => a.source === "claim").map((a) => a.basis));

export const assumptionById = new Map(SDK_ASSUMPTIONS.map((a) => [a.id, a]));

/** A check row for an assumption. */
export function assumptionCheck(id, operationId, fields) {
    const assumption = assumptionById.get(id);
    return { operationId, check: "assumption", assumption: id, claim: assumption.basis, label: assumption.source, ...fields };
}

const pad = (n) => String(n).padStart(2, "0");

/** The wall-clock time of an instant in a zone, as milliseconds of the same wall time in UTC. */
export function wallClockMs(instantMs, timeZone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
        timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(instantMs)).map((p) => [p.type, p.value]));
    const iso = `${parts.year}-${parts.month}-${parts.day}T${pad(Number(parts.hour))}:${parts.minute}:${parts.second}.${String(instantMs % 1000).padStart(3, "0")}Z`;
    return Date.parse(iso);
}
