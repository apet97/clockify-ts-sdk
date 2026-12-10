import { isRecord } from "./is-record.js";

interface TaxedBody {
    taxPercent?: number | undefined;
    tax2Percent?: number | undefined;
    visibleZeroFields?: unknown;
}

/**
 * The tax guard of an invoice replacement, shared by `invoiceUpdate` and `invoiceUpdateBodyFromExisting`. A PUT
 * resets the taxes of the items, so a replacement that keeps a tax is refused (`unsafe`) when an item is taxed
 * differently from what the PUT would give it and the caller did not set `taxPercent`. A kept tax stays visible: TAX
 * is added to `visibleZeroFields` unless the caller set them.
 */
export function keepInvoiceTaxes<Body extends TaxedBody>(
    body: Body,
    current: unknown,
    patch: { taxPercent?: unknown; visibleZeroFields?: unknown },
    unsafe: (field: string) => Error,
): Body {
    const { taxPercent, tax2Percent } = body;
    if (!taxPercent && !tax2Percent) return body;
    const items = isRecord(current) ? current.items : undefined;
    const allowed = new Set(["TAX1", ...(taxPercent ? [] : ["NONE"]), ...(tax2Percent ? [] : ["TAX1TAX2"])]);
    const keepsTaxes = (item: unknown): boolean => isRecord(item) && typeof item.applyTaxes === "string" && allowed.has(item.applyTaxes);
    if (patch.taxPercent === undefined && Array.isArray(items) && !items.every(keepsTaxes)) {
        throw unsafe("items.applyTaxes");
    }
    const shown = [(body.visibleZeroFields as string | string[] | undefined) ?? []].flat();
    if (!taxPercent || patch.visibleZeroFields !== undefined || shown.includes("TAX")) return body;
    return { ...body, visibleZeroFields: [...shown, "TAX"] };
}
