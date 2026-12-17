import { pathToFileURL } from "node:url";

import { parseId, parseReceiptFileId } from "@apet97/clockify115-sdk/domain";
import { operations } from "@apet97/clockify115-sdk/operations";

import { failRun, roleNames, runElevation } from "./elevation.mjs";
import { identify } from "./elevation-entities.mjs";
import { dottedReceiptId, receiptBytes, recompressedReceipt } from "./elevation-receipt-bytes.mjs";

const action = "expenses.downloadReceipt";
const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);

/**
 * Keeps only a bounded size and a recognized file type on a disagreement.
 * Never logs, hashes or persists the content of a downloaded file.
 */
export async function compare(response) {
    const reader = response?.stream()?.getReader();
    if (!reader) return "missing-stream";
    const chunks = [];
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > 65536) return "larger-than-limit";
            chunks.push(value);
        }
        const bytes = Buffer.concat(chunks);
        if (receiptBytes.equals(bytes)) return "exact-test-png";
        if (recompressedReceipt(bytes)) return "recompressed-test-png";
        const type = bytes.subarray(0, 8).equals(receiptBytes.subarray(0, 8)) ? "png" :
            bytes[0] === 255 && bytes[1] === 216 ? "jpeg" : bytes[0] === 123 ? "json" :
                bytes[0] === 60 ? "markup" : bytes[0] === 37 ? "document" : "other";
        return "unmatched-" + type + "-" + length;
    } catch {
        return "unreadable-stream";
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

async function download(ctx, role, entity, ref, verify, counts) {
    const { clients, workspaceId, workspace, calls, mark, last } = ctx;
    const ws = clients[role].workspace(workspaceId);
    const expected = verify && ws.can(action, {
        role, plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings, entity,
    });
    const start = calls();
    mark("receipt-attempt", { entity });
    let result = "receipt-unverified";
    try {
        result = await compare(await ws.expenses.downloadReceipt(ref));
    } catch (error) {
        if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
    }
    const row = last();
    if (calls() !== start + 1 || row.role !== role || row.operationId !== operations().get(action)?.operationId) {
        throw new Error("operation_mismatch");
    }
    const confirmed = result === "exact-test-png" || result === "recompressed-test-png";
    const status = row.status === 200 && confirmed ? "supported" : row.status === 403 ? "restricted" : "unknown";
    if (status !== "unknown") row.case = "probe";
    row.observed = status === "restricted" ? "receipt-refused" : result;
    if (status === "unknown") console.info("Receipt", result);
    counts[status]++;
    if (verify && expected.status !== status) counts.mismatches++;
}

export async function probeReceipt(ctx, verify = false) {
    const { workspaceId, workspace, clients, prefix } = ctx;
    const settings = workspace.workspaceSettings;
    if (!id(workspaceId) || workspace.id !== workspaceId || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        settings.expensesEnabled !== true || settings.lockTimeEntries || settings.automaticLock ||
        settings.forceProjects || settings.forceTasks || settings.forceTags) throw new Error("receipt_baseline_required");
    const owner = clients.owner.workspace(workspaceId);
    const actors = await identify(ctx, owner);
    return probeReceiptForActors(ctx, actors, verify);
}

export async function probeReceiptForActors(ctx, actors, verify = false) {
    const { workspaceId, clients, prefix, mark } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const userId = actors.get("owner");
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const name = prefix + "receipt";
    mark("receipt-category");
    const category = await owner.expenseCategories.create({ name });
    const categoryId = category?.id;
    if (!id(categoryId) || category.workspaceId !== workspaceId || category.name !== name ||
        category.archived !== false) throw new Error("unexpected_receipt_category");
    try {
        const notes = prefix + "owner-self";
        mark("receipt-create");
        const created = await owner.expenses.create({
            amount: 1, billable: false, userId, categoryId, notes,
            date: new Date(Date.now() - 600000).toISOString().slice(0, 19) + "Z",
            file: new File([receiptBytes], "zz-sdk-test.png", { type: "image/png" }),
        });
        const expenseId = created?.id;
        function identity(row) {
            if (!id(expenseId) || row?.id !== expenseId || row.workspaceId !== workspaceId ||
                row.userId !== userId || row.categoryId !== categoryId || row.notes !== notes) {
                throw new Error("unexpected_receipt_expense");
            }
        }
        identity(created);
        try {
            mark("receipt-confirm");
            const current = await owner.expenses.get({ expenseId });
            identity(current);
            const fileId = created.fileId;
            if (!id(fileId)) {
                const shape = typeof fileId !== "string" ? "missing" : fileId.length === 0 ? "empty" :
                    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(fileId) ? "uuid" :
                        /^[a-z0-9_-]+$/i.test(fileId) ? "simple" : /^[a-z0-9_.-]+$/i.test(fileId) ? "dotted" : "other";
                const agrees = current.fileId === fileId;
                ctx.last().observed = "receipt-id-" + shape + "-length-" + (fileId?.length ?? 0) +
                    "-matched-" + agrees + "-filename-" + (current.fileName === "zz-sdk-test.png");
                console.info(ctx.last().observed);
            }
            if ((!id(fileId) && !dottedReceiptId(fileId)) || current.fileId !== fileId || [created, current].some((row) =>
                row.billable !== false || row.locked || row.projectId || row.taskId ||
                (row.quantity !== undefined && row.quantity !== 1))) throw new Error("unconfirmed_receipt");
            const attachment = id(fileId) ? parseId("file", fileId) : parseReceiptFileId(fileId);
            for (const role of roleNames) {
                const subject = actors.get(role) === userId ? "self" : "other";
                await download(ctx, role, { subject, billable: false, project: false, receipt: true },
                    { expenseId: parseId("expense", expenseId), fileId: attachment }, verify, counts);
            }
        } finally {
            mark("receipt-cleanup-expense");
            await owner.expenses.delete({ expenseId });
        }
    } finally {
        mark("receipt-cleanup-category");
        const archived = await owner.expenseCategories.archive({ categoryId, archived: true });
        if (archived?.id !== categoryId || archived.workspaceId !== workspaceId || archived.name !== name ||
            archived.archived !== true) throw new Error("receipt_archive_unverified");
        await owner.expenseCategories.delete({ categoryId });
    }
    if (counts.mismatches) throw new Error("receipt_predictions_changed");
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const verify = process.argv.includes("--verify");
    if (process.argv.slice(2).some((flag) => flag !== "--verify")) failRun(new Error("invalid_receipt_flag"));
    else await runElevation(verify ? "capabilities-validation" : "capabilities", "receipt", async (ctx) => {
        console.info("Receipt observations", await probeReceipt(ctx, verify));
    }).catch(failRun);
}
