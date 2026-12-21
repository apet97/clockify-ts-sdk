import type { Action, CapabilityEntity } from "../capabilities.js";
import { ensureClient, ensureProject, ensureTag, type NamedRecord } from "../ensure.js";
import type { Workspace } from "../scoped-client.js";
import { resendRefusedWrite } from "../write-outcome.js";

import type { IdInput } from "./domain-ids.js";
import { checkPermission } from "./intent-guard.js";
import { listForEnsure } from "./intent-resolve.js";

export interface EnsureIntentReceipt<K extends keyof typeof targets = keyof typeof targets> {
    resolved: { id: IdInput<K>; name: string };
    /** Only the caller that issued the POST records a sent request, including a rejected create followed by reuse. */
    sent: { action: Action; input: Record<string, unknown> } | null;
    returned: NamedRecord & { id: IdInput<K> };
    warnings: string[];
    created: boolean;
}

const targets = {
    project: { resource: "projects", ensure: ensureProject },
    tag: { resource: "tags", ensure: ensureTag },
    client: { resource: "clients", ensure: ensureClient },
} as const;

/** Resolve an active name, then check create permissions only when no unique existing record is available. */
export async function ensureNamed<K extends keyof typeof targets>(
    ws: Workspace,
    noun: K,
    name: string,
    scopeKey: string,
    hint?: CapabilityEntity,
): Promise<EnsureIntentReceipt<K>> {
    const trimmed = name.trim();
    if (!trimmed) throw new TypeError(`A ${noun} name is required.`);
    const { resource, ensure } = targets[noun];
    const action: Action = `${resource}.create`;
    const attempt: Pick<EnsureIntentReceipt, "sent" | "warnings"> = { sent: null, warnings: [] };
    const { entity, created } = await ensure<NamedRecord>({
        name: trimmed,
        scopeKey,
        list: () => listForEnsure(ws, noun, trimmed),
        create: (value) => {
            const actor = hint?.teamManagerCreation;
            const query = hint || noun === "project" ? { entity: {
                ...(actor !== undefined && { teamManagerCreation: actor }),
                ...(noun === "project" && { usesProjectDefault: true as const }),
            } } : {};
            attempt.warnings = checkPermission(action, ws.can(action, query));
            const input = { name: value };
            attempt.sent = { action, input };
            // Clockify's own rate-limit refusal applied nothing, so the create is sent again after a pause.
            return resendRefusedWrite(() => ws[resource].create(input));
        },
    });
    if (!created && attempt.sent) {
        attempt.warnings.push(`The create request was rejected. A second lookup found the matching ${noun}.`);
    }
    return { resolved: { id: entity.id, name: entity.name }, returned: entity, created, ...attempt };
}
