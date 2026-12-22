import type { Context } from "./client.js";
import { canonicalJson } from "./orchestration/confirmation.js";
import { GuidedError } from "./workspace-diagnostics.js";

export interface LineRef {
    readonly invoiceId: string;
    readonly order: number;
}

/**
 * An invoice line has no ID. A delete names it by its position, and Clockify then renumbers the lines after it. For a
 * position without a line Clockify answers with success and deletes nothing (live-invoice-parts.json, rows 114 to 117).
 */
async function lineAt(ctx: Context, { invoiceId, order }: LineRef): Promise<unknown> {
    const { items }: { items?: ReadonlyArray<{ order?: number }> } =
        await ctx.client.invoices.get({ workspaceId: ctx.workspaceId, invoiceId });
    return items?.find((item) => item.order === order);
}

const readLinesAgain = ({ invoiceId }: LineRef, hint: string) =>
    ({ hint, tool: "clockify_invoices_items_list", args: { invoiceId }, retryable: false });

/** The line that a delete names, for its preview. */
export async function lineToDelete(ctx: Context, ref: LineRef): Promise<unknown> {
    const line = await lineAt(ctx, ref);
    if (line !== undefined) return line;
    throw new GuidedError("not_found", `Invoice ${ref.invoiceId} has no line ${ref.order}.`,
        readLinesAgain(ref, "Read the lines and their order values, then preview the delete of one of them."));
}

/** Runs before each send of a delete: the position must still hold the line of the preview, in every field. */
export async function confirmLine(ctx: Context, ref: LineRef, previewed: unknown): Promise<void> {
    const now = await lineAt(ctx, ref);
    if (now !== undefined && canonicalJson(now) === canonicalJson(previewed)) return;
    throw new GuidedError("conflict", `Line ${ref.order} of invoice ${ref.invoiceId} is no longer the line of the preview. Nothing was deleted.`,
        readLinesAgain(ref, "A deleted line renumbers the lines after it. Read the lines again, then preview the delete with the order value that the line has now."));
}
