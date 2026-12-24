import { inputRequired, inputResponse, type InputRequiredResult, type McpServer, type ServerContext } from "@modelcontextprotocol/server";

import type { Context } from "./client.js";
import { isRecord } from "./is-record.js";
import { oneLine, recordsInWords, type RecordsInWords } from "./records-in-words.js";
import type { ToolRisk } from "./tool-risk.js";
import { GuidedError } from "./workspace-diagnostics.js";

/** The servers of runs without a person, such as a nightly job: nobody would answer, so the `confirm_token` alone confirms. */
const unattended = new WeakSet<McpServer>();

export function configureUnattended(server: McpServer): void {
    unattended.add(server);
}

/** A client of 2026 declares its capabilities on each request, an earlier one once in `initialize`. Stateless HTTP does not see the latter. */
export function clientCapabilities(server: McpServer, extra: ServerContext): unknown {
    const envelope: Record<string, unknown> | undefined = extra.mcpReq.envelope;
    return envelope?.["io.modelcontextprotocol/clientCapabilities"] ?? server.server.getClientCapabilities();
}

/** Whether the host shows the person a question before this write. An empty `elicitation` means forms, as in the protocol of 2025. */
export function asksPerson(server: McpServer, extra: ServerContext, risk: ToolRisk): boolean {
    if ((risk !== "destructive" && risk !== "privileged") || unattended.has(server)) return false;
    const capabilities = clientCapabilities(server, extra);
    const elicitation = isRecord(capabilities) ? capabilities.elicitation : undefined;
    return isRecord(elicitation) && ("form" in elicitation || !("url" in elicitation));
}

const QUESTION = "confirm";

/** What the person answered. The host puts the answer into the request; the model cannot. Undefined: not asked yet. */
export function personsAnswer(extra: ServerContext): "accept" | "decline" | "cancel" | undefined {
    const answer = inputResponse(extra.mcpReq.inputResponses, QUESTION);
    if (answer.kind !== "elicit") return undefined;
    return answer.action === "accept" && answer.content?.[QUESTION] !== true ? "decline" : answer.action;
}

export function askPerson(title: string, args: unknown, preview: unknown, records: RecordsInWords): InputRequiredResult {
    return inputRequired({
        inputRequests: {
            [QUESTION]: inputRequired.elicit({
                message: [`The assistant asks to do this in Clockify: ${title}.`, ...inWords(args, preview, records)].join("\n"),
                requestedSchema: { type: "object", properties: { [QUESTION]: { type: "boolean", title: "Yes, do it" } }, required: [QUESTION] },
            }),
        },
    });
}

/** `withdrawn`: this call took the unused token away, so no call can have sent its write. */
export function notConfirmed(answer: "decline" | "cancel" | undefined, withdrawn = true): GuidedError {
    if (!withdrawn) {
        return new GuidedError("aborted", `The person ${answer === "decline" ? "said no" : "closed the question without an answer"}. This call sent nothing, but another call may have used its confirm_token.`, {
            hint: "Read the record back before you say what happened. Do not send this change again, unless the user asks for it now.", retryable: false,
        });
    }
    return answer === "decline"
        ? new GuidedError("aborted", "The person said no. Nothing was sent to Clockify.", {
            hint: "Do not send this call again, unless the user asks for it now.", retryable: false,
        })
        : new GuidedError("aborted", "The person closed the question without an answer. Nothing was sent to Clockify.", {
            hint: "Ask the user. If they want it, run this call with dry_run:true, then confirm with the new token.", retryable: false,
        });
}

/** The records that a write names, in words. A preview with `about` has read its record already. */
export async function recordsOf(ctx: Context, args: unknown, preview: unknown): Promise<RecordsInWords> {
    const { about, request, removed } = isRecord(preview) ? preview : {};
    // A curated preview has the removed people as objects with their names, an exact one has only their IDs.
    return isRecord(about) ? { lines: [], ids: new Set() } : recordsInWords(ctx, [args, request, { removed: [removed].flat().filter((id) => typeof id === "string") }]);
}

const MAX_LINES = 20;
const MAX_VALUE_CHARS = 200;
/** A warning can name everybody who loses something. */
const MAX_WARNING_CHARS = 600;
/** They say nothing to the person who decides. `baseline` is the record as it was read, to notice a change. */
const UNSAID = new Set(["action", "baseline", "entity", "host", "workspaceId"]);

/**
 * The preview as lines of `field: value`, the names of its records and its warnings first. A preview that describes its
 * record in `about` shows that, and no IDs.
 */
function inWords(args: unknown, preview: unknown, records: RecordsInWords): string[] {
    const lines = new Set<string>();
    const say = (value: unknown, field: string, max = MAX_VALUE_CHARS): void => {
        if (value === null || value === undefined || value === "" || UNSAID.has(field)) return;
        if (Array.isArray(value) && value.some((item) => typeof item === "object")) {
            for (const item of value) say(item, field, max);
        } else if (isRecord(value)) {
            for (const [key, item] of Object.entries(value)) say(item, key, max);
        } else if ([value].flat().length === 0 || ![value].flat().every((item) => records.ids.has(item as string))) {
            const text = Array.isArray(value) ? value.join(", ") || "none" : typeof value === "string" ? value : JSON.stringify(value);
            lines.add(`${field}: ${oneLine(text, max)}`);
        }
    };
    const { about, warnings, warning, ...rest } = isRecord(preview) ? preview : { about: undefined, preview };
    if (isRecord(about)) {
        say(about, "about");
        say(warnings ?? warning, "warning");
    } else {
        for (const line of records.lines) lines.add(line);
        say(warnings ?? warning, "warning", MAX_WARNING_CHARS);
        say(args, "arguments");
        say(rest, "preview");
    }
    const all = [...lines];
    return all.length > MAX_LINES ? [...all.slice(0, MAX_LINES), `and ${all.length - MAX_LINES} more`] : all;
}
