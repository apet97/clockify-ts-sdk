import { inputRequired, inputResponse, type InputRequiredResult, type McpServer, type ServerContext } from "@modelcontextprotocol/server";

import { isRecord } from "./is-record.js";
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

export function askPerson(title: string, args: unknown, preview: unknown): InputRequiredResult {
    return inputRequired({
        inputRequests: {
            [QUESTION]: inputRequired.elicit({
                message: [`The assistant asks to do this in Clockify: ${title}.`, ...inWords(args, preview)].join("\n"),
                requestedSchema: { type: "object", properties: { [QUESTION]: { type: "boolean", title: "Yes, do it" } }, required: [QUESTION] },
            }),
        },
    });
}

export function notConfirmed(answer: "decline" | "cancel" | undefined): GuidedError {
    return answer === "decline"
        ? new GuidedError("aborted", "The person said no. Nothing was sent to Clockify.", {
            hint: "Do not send this call again, unless the user asks for it now.", retryable: false,
        })
        : new GuidedError("aborted", "The person closed the question without an answer. Nothing was sent to Clockify.", {
            hint: "Ask the user. If they want it, run this call with dry_run:true, then confirm with the new token.", retryable: false,
        });
}

const MAX_LINES = 20;
const MAX_VALUE_CHARS = 200;
/** They say nothing to the person who decides. */
const UNSAID = new Set(["action", "entity", "host", "workspaceId"]);

/** The preview as lines of `field: value`. A preview that describes its record in `about` shows that, and no IDs. */
function inWords(args: unknown, preview: unknown): string[] {
    const lines = new Set<string>();
    const say = (value: unknown, field: string): void => {
        if (value === null || value === undefined || value === "" || UNSAID.has(field)) return;
        if (Array.isArray(value) && value.some((item) => typeof item === "object")) {
            for (const item of value) say(item, field);
        } else if (isRecord(value)) {
            for (const [key, item] of Object.entries(value)) say(item, key);
        } else {
            // One line for each field: the text of a record cannot add lines of its own to the question.
            const text = (Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value : JSON.stringify(value)).replace(/[\p{C}\p{Z}]+/gu, " ").trim();
            lines.add(`${field}: ${text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}...` : text}`);
        }
    };
    if (isRecord(preview) && isRecord(preview.about)) {
        say(preview.about, "about");
        say(preview.warnings ?? preview.warning, "warning");
    } else {
        say(args, "arguments");
        say(preview, "preview");
    }
    const all = [...lines];
    return all.length > MAX_LINES ? [...all.slice(0, MAX_LINES), `and ${all.length - MAX_LINES} more fields`] : all;
}
