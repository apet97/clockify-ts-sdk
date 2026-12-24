import type { SuccessOptions, Warning } from "../../result.js";

/** What the numbers of an invoice mean: 5000 is 50.00, and a tax or discount of 1000 is 10 %. */
export const INVOICE_UNITS = { amountUnit: "minor", percentUnit: "hundredths of a percent (1000 = 10 %)" } as const;
export const PAYMENT_UNITS = { amountUnit: "minor" } as const;
export const ITEM_UNITS = { amountUnit: "minor", quantityUnit: "hundredths (150 = 1.5)" } as const;
export const INVOICE_WITH_ITEMS_UNITS = { ...INVOICE_UNITS, ...ITEM_UNITS } as const;

const TAXES = [["tax", "taxAmount"], ["tax2", "tax2Amount"]] as const;

/**
 * Clockify stores a tax and charges nothing for it when the tax is not among the visible fields or no item has it
 * (money-items.json rows 33 to 54), so the amount looks final and lacks the tax.
 */
export function unchargedTaxes(invoice: unknown): Warning[] {
    const read = (invoice ?? {}) as Record<string, unknown>;
    const net = Number(read.subtotal ?? 0) - Number(read.discountAmount ?? 0);
    return TAXES.flatMap(([rate, charged]) => {
        const percent = Number(read[rate] ?? 0) / 100;
        if (read[charged] !== 0 || !(Math.abs(net * percent) >= 100)) return [];
        return [{
            code: "tax_not_charged",
            message: `This invoice has ${rate} ${percent} %, but ${charged} is 0: amount and balance do not include this tax. Check the invoice in Clockify before you send it.`,
        }];
    });
}

/** `options` with a warning for each tax that the invoice names and does not charge. */
export function withTaxWarnings(invoice: unknown, options: SuccessOptions = {}): SuccessOptions {
    const warnings = [...(options.warnings ?? []), ...unchargedTaxes(invoice)];
    return warnings.length === 0 ? options : { ...options, warnings };
}
