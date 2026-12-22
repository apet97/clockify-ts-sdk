import { projectEvidence } from "../../testkit/cassettes.mjs";
import { matchRoute } from "../../testkit/emulator-admission.mjs";

const workspace = "000000000000000000000001";
const invoiceHeader = (body, index) => ({ number: "Withheld " + index, issuedDate: "2026-12-01T00:00:00Z", dueDate: "2026-12-08T00:10:00Z" });
const choices = ({ type }) => /^DROPDOWN_/.test(type) ? { allowedValues: ["First choice", "Second choice"] } : {};
const report = () => ({ type: "SUMMARY", filter: { exportType: "JSON_V1", dateRangeStart: "2099-06-01T00:00:00Z",
    dateRangeEnd: "2099-06-08T00:00:00Z", summaryFilter: { groups: ["USER"] } } });
const holiday = () => ({ datePeriod: { startDate: "2099-06-01", endDate: "2099-06-01" } });
const hook = () => ({ url: "https://never-contact.invalid/receive", triggerSource: [] });
const labels = Object.fromEntries(["amount", "billFrom", "billTo", "description", "discount", "dueDate", "issueDate", "itemType", "notes", "paid",
    "quantity", "subtotal", "tax", "tax2", "total", "totalAmountDue", "unitPrice"].map(key => [key, "Withheld " + key]));
// The status of a request depends on its period: the unit of the policy, the balance and the working days decide it.
const period = () => ({ timeOffPeriod: undefined });
// Clockify asks for the record that the role covers (write-errors-people.json). No row says which record it was.
const managed = () => ({ entityId: undefined });

/**
 * The fields that Clockify refuses a body without (spec/evidence/recordings/write-errors-*.json and omissions-*.json), each with a
 * valid value, or undefined where the recording cannot show which value is valid. The update of a shared report needs no type, so
 * only a masked one was sent.
 */
const needed = {
    "invoices.create": invoiceHeader, "invoices.update": invoiceHeader,
    // The recorder keeps the two numbers of a line only when they are 100 and 0.
    "invoiceItems.create": () => ({ itemType: "Service", applyTaxes: "NONE", quantity: 100, unitPrice: 1000 }),
    "invoicePayments.create": () => ({ paymentDate: "2026-12-01T00:00:00Z" }),
    "invoiceSettings.update": () => ({ labels }),
    "customFields.createForWorkspace": choices, "customFields.updateForWorkspace": choices,
    "sharedReports.create": report, "sharedReports.update": ({ type }) => type === "redacted" ? { type: "SUMMARY" } : {},
    "reports.attendance": () => ({ attendanceFilter: { page: 1, pageSize: 5 } }),
    "holidays.create": holiday, "holidays.update": holiday,
    "balanceAssignment.createBalanceAssignment": () => ({ balance: 1 }),
    "webhooks.create": hook, "webhooks.update": hook,
    "timeEntries.getMultipleTimeEntries": () => ({ timeEntryIds: undefined }),
    "timeOff.submit": period, "timeOff.submitForUser": period,
    "users.giveRole": managed, "users.removeRole": managed,
    "users.updateUserCustomFieldValue": ({ value }) => value === "redacted" ? { value: "Withheld value" } : {},
};

/**
 * The same for a field inside a part of the body. The part for automatic entries needs its default entities, also when it switches the
 * entries off (live-holiday-parts.json rows 1, 3, 6 and 8). The recorders dropped the empty object that the probes sent.
 */
const neededInside = { automaticTimeEntryCreation: { defaultEntities: {} } };

/**
 * The body to replay for a recorded request. Where the recorder dropped or masked a needed field, `body` has a valid value in its
 * place. `withheld` names the lost fields that have none: such a row says nothing about the twin. The recorder's own field list
 * decides, so a needed field that the recorder keeps and the body lacks was not sent. After a 400 or a server error the lost field
 * can be the cause, so that body stays as it is. `mode` is the recorder's mode (projection.mjs).
 */
export function sentBody(row, mode = {}, index = 0) {
    const body = row.request?.body;
    const sent = { body, withheld: [] };
    if (!body || typeof body !== "object" || Array.isArray(body) || row.status == null || row.status === 400 || row.status >= 500) return sent;
    const action = matchRoute({ method: row.method, path: row.request.path })?.action;
    const { clean } = projectEvidence(workspace, mode);
    const keeps = (key, value) => {
        const kept = clean({ [key]: value });
        return Object.hasOwn(kept, key) && kept[key] !== "redacted" && !mode.unretained?.has(key);
    };
    const lost = Object.entries(needed[action]?.(body, index) ?? {}).filter(([key, value]) =>
        (!Object.hasOwn(body, key) || body[key] === "redacted") && !keeps(key, value));
    sent.withheld = lost.filter(([, value]) => value === undefined).map(([key]) => key);
    for (const [part, fields] of Object.entries(neededInside)) {
        const inside = Object.entries(fields).filter(([key, value]) =>
            body[part] && typeof body[part] === "object" && !Object.hasOwn(body[part], key) && !Object.hasOwn(clean({ [part]: { [key]: value } })[part] ?? {}, key));
        if (inside.length) lost.push([part, { ...body[part], ...Object.fromEntries(inside) }]);
    }
    if (lost.length && !sent.withheld.length) sent.body = { ...body, ...Object.fromEntries(lost) };
    return sent;
}

const pngSignature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/**
 * The form of a recorded expense write. Clockify takes no JSON there. `note` stands in for notes that the recorder left out, if there were any. The recorder of the
 * cassettes kept only the name of a receipt. Clockify reads the type of a file from its content, so a PNG stands in for that file. `receipt` tells that the answer
 * shows a receipt, also when the request shows none. It gets the name that a report of such an expense shows (report-surface-attendance-expenses-shared.json rows 122
 * and 125).
 */
export function sentForm(body, note, receipt = false) {
    const form = new FormData();
    for (const [key, value] of Object.entries(body)) {
        if (key !== "file") form.append(key, String(value));
        else if (value?.base64 !== undefined) form.append(key, new File([Buffer.from(value.base64, "base64")], value.name, { type: value.type }));
        else form.append(key, new File([pngSignature], String(value), { type: "image/png" }));
    }
    if (note && !form.has("notes")) form.append("notes", note);
    if (receipt && !form.has("file")) form.append("file", new File([pngSignature], "receipt.png", { type: "image/png" }));
    return form;
}

/** Whether the recorder lost a field of the body that no valid value can stand in for. */
export const withheldBody = (row, mode) => sentBody(row, mode).withheld.length > 0;
