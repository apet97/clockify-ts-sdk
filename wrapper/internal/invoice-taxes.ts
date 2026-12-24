import { money } from "../generated/behavior-policy.js";

import { isRecord } from "./is-record.js";

interface TaxedBody {
    taxPercent?: number | undefined;
    tax2Percent?: number | undefined;
    visibleZeroFields?: unknown;
}

const TAXES = [
    { percent: "taxPercent", stored: "tax", field: "TAX", lines: ["TAX1", "TAX1TAX2"] },
    { percent: "tax2Percent", stored: "tax2", field: "TAX_2", lines: ["TAX2", "TAX1TAX2"] },
] as const;

const fieldsOf = (value: unknown): unknown[] => [value ?? []].flat();

/**
 * The tax guard of an invoice replacement, shared by `invoiceUpdate` and `invoiceUpdateBodyFromExisting`. Clockify charges
 * a tax only while `visibleZeroFields` names it, and a PUT adds each tax that it starts to charge to every line of the
 * invoice. Another PUT changes no line (live-open-tax-lines.json). So an edit keeps `visibleZeroFields` as it is. A new
 * percentage in the patch is charged, unless the patch sets `visibleZeroFields` itself. A patch that only shows a stored
 * tax is refused (`unsafe`) when a line does not have that tax.
 */
export function keepInvoiceTaxes<Body extends TaxedBody>(
    body: Body,
    current: unknown,
    patch: { taxPercent?: unknown; tax2Percent?: unknown; visibleZeroFields?: unknown },
    unsafe: (field: string) => Error,
): Body {
    const held = isRecord(current) ? current : {};
    const shown = fieldsOf(body.visibleZeroFields);
    if (patch.visibleZeroFields === undefined) {
        const added = TAXES.filter(({ percent, stored, field }) =>
            patch[percent] !== undefined && body[percent] && body[percent] !== Number(held[stored] ?? 0) / money.invoicePercent && !shown.includes(field));
        return added.length === 0 ? body : { ...body, visibleZeroFields: [...shown, ...added.map(({ field }) => field)] };
    }
    const wasShown = fieldsOf(held.visibleZeroFields), items: unknown[] = Array.isArray(held.items) ? held.items : [];
    for (const { percent, field, lines } of TAXES) {
        if (!body[percent] || patch[percent] !== undefined || !shown.includes(field) || wasShown.includes(field)) continue;
        const hasTax = (item: unknown): boolean => isRecord(item) && (lines as readonly unknown[]).includes(item.applyTaxes);
        if (!items.every(hasTax)) throw unsafe("items.applyTaxes");
    }
    return body;
}
