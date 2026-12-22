import type { Context } from "./client.js";
import { canonicalJson } from "./orchestration/confirmation.js";
import { GuidedError } from "./workspace-diagnostics.js";

export interface LineRef {
    readonly invoiceId: string;
    readonly order: number;
}

type Line = Readonly<Record<string, unknown>>;

/** What the preview of a delete keeps. */
export interface PreviewedLine {
    readonly line: Line;
    /** The lines of the invoice with this content, this one included. Nothing but the position tells them apart. */
    readonly equalLines: number;
}

const content = ({ order: _order, ...fields }: Line) => canonicalJson(fields);

/**
 * An invoice line has no ID. A delete names it by its position, and Clockify then renumbers the lines after it. For a
 * position without a line Clockify answers with success and deletes nothing (live-invoice-parts.json, rows 114 to 117).
 */
async function lineAt(ctx: Context, { invoiceId, order }: LineRef): Promise<PreviewedLine | undefined> {
    const invoice: { items?: readonly object[] | null } = await ctx.client.invoices.get({ workspaceId: ctx.workspaceId, invoiceId });
    const lines: readonly Line[] = (invoice.items ?? []).map((item) => ({ ...item }));
    const line = lines.find((item) => item.order === order);
    return line && { line, equalLines: lines.filter((item) => content(item) === content(line)).length };
}

const readLinesAgain = ({ invoiceId }: LineRef, hint: string) =>
    ({ hint, tool: "clockify_invoices_items_list", args: { invoiceId }, retryable: false });

/** The line that a delete names, for its preview. */
export async function lineToDelete(ctx: Context, ref: LineRef): Promise<PreviewedLine> {
    const line = await lineAt(ctx, ref);
    if (line !== undefined) return line;
    throw new GuidedError("not_found", `Invoice ${ref.invoiceId} has no line ${ref.order}.`,
        readLinesAgain(ref, "Read the lines and their order values, then preview the delete of one of them."));
}

/**
 * Runs before each send of a delete: the position must still hold the line of the preview, in every field. When the invoice
 * has fewer equal lines than in the preview, someone deleted one of them, and this position can hold the one that must stay.
 */
export async function confirmLine(ctx: Context, ref: LineRef, previewed: PreviewedLine): Promise<void> {
    const now = await lineAt(ctx, ref);
    const same = now !== undefined && content(now.line) === content(previewed.line);
    if (same && now.equalLines >= previewed.equalLines) return;
    const change = same
        ? `it had ${previewed.equalLines} lines like line ${ref.order}, and now it has ${now.equalLines}`
        : `line ${ref.order} is no longer the line of the preview`;
    throw new GuidedError("conflict", `Invoice ${ref.invoiceId} changed since the preview: ${change}. This call deleted nothing.`,
        readLinesAgain(ref, "A deleted line renumbers the lines after it, so read the lines again. If a line must still go, run this tool again with dry_run:true and the order value that the line has now."));
}
