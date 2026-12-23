/**
 * The generated behaviour model at run time: one compact view per operation,
 * every SDK policy, the label order and the context helper. Evidence stays in
 * `@apet97/clockify115-sdk/behavior-model.json`.
 */
import { OPERATIONS } from "./generated/behavior-data.js";
import { policy } from "./generated/behavior-policy.js";
import type { DeepReadonly } from "./internal/deep-freeze.js";
import { isRecord } from "./internal/is-record.js";
import { canonical } from "./internal/plan-digest.js";
import type { OPERATION_NAMES } from "./operations-data.js";

export { policy };

/** The SDK operation names, as in `@apet97/clockify115-sdk/operations`. */
export type OperationName = (typeof OPERATION_NAMES)[number];

/** Strongest first. A consumer never treats a weaker label as a stronger one. */
// owner-stated: the owner's own measurement, cited but not recorded here (for example the Free plan's isPublic rule).
export type EvidenceLabel = "observed" | "documented" | "owner-stated" | "inferred" | "unknown";
const ORDER: readonly EvidenceLabel[] = Object.freeze(["observed", "documented", "owner-stated", "inferred", "unknown"]);

export interface ClaimContext {
    readonly role?: string;
    readonly plan?: string;
    readonly tokenType?: string;
    readonly environment?: string;
    readonly region?: string;
    /** The profile time zone of the calling user. An add-on token calls as the user who installed the add-on. */
    readonly callerTimeZone?: string;
    readonly settings?: Readonly<Record<string, string | number | boolean | null>>;
    readonly state?: Readonly<Record<string, unknown>>;
    readonly request?: Readonly<Record<string, unknown>>;
}

export interface Claim<V = unknown> {
    readonly id: string;
    readonly label: EvidenceLabel;
    readonly value?: DeepReadonly<V>;
    readonly subject?: string;
    readonly field?: string;
    readonly of?: string;
    /** The conditions the claim depends on. */
    readonly context?: ClaimContext;
    /** Contexts in which the public audit saw the claim's supporting rows. */
    readonly seen?: readonly ClaimContext[];
    /** Recordings disagree in the same context. The claim then has no value and counts as unknown. */
    readonly conflict?: true;
}

export interface OperationBehavior {
    readonly operationId: string;
    readonly effect: readonly Claim[];
    readonly clears: readonly Claim[];
    readonly lag: readonly Claim[];
    readonly pageSize: readonly Claim[];
    readonly errors: readonly Claim[];
    readonly nullability: readonly Claim[];
    readonly repeatSafe: readonly Claim[];
}

export type BehaviorPolicy = typeof policy;

/** The compact generated view of one operation. An unknown name is a compile error. */
export function behavior(operation: OperationName): OperationBehavior {
    if (!Object.hasOwn(OPERATIONS, operation)) throw new TypeError(`Unknown Clockify operation ${operation}.`);
    return OPERATIONS[operation];
}

/** The weakest of the given labels; `unknown` when none is given. */
export function weakestLabel(...labels: readonly EvidenceLabel[]): EvidenceLabel {
    let weakest = 0;
    for (const label of labels) {
        const rank = ORDER.indexOf(label);
        if (rank < 0) throw new TypeError(`Unknown evidence label ${label}.`);
        weakest = Math.max(weakest, rank);
    }
    return labels.length ? (ORDER[weakest] ?? "unknown") : "unknown";
}

// Conditions a claim depends on. A different value means the claim says
// nothing about the asked context.
const CONDITIONS = ["role", "settings", "state", "request"] as const;
// Where evidence was gathered. Outside the seen contexts a claim is at best inferred.
const SCOPE = ["role", "plan", "tokenType", "environment", "region", "callerTimeZone"] as const;

// Key order carries no meaning in a condition: { archived, visibility } is the same state as { visibility, archived }.
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
// A workspace has many settings, and a claim names only those that it depends on. A state is compared as a whole: its
// keys also say what a probe sent or left out.
const differs = (key: (typeof CONDITIONS)[number], own: unknown, asked: unknown): boolean =>
    key === "settings" && isRecord(own) && isRecord(asked)
        ? Object.keys(own).some((name) => asked[name] !== undefined && !same(own[name], asked[name]))
        : !same(own, asked);

/**
 * The claim as it applies to `context`, or `undefined` when one of its
 * conditions differs. An observed claim keeps its label only when a seen
 * context matches every scope value asked for; otherwise it is `inferred`.
 * A documented claim for another plan, token, environment or region is
 * `inferred`. A conflict is `unknown`.
 */
export function inContext<V>(claim: Claim<V>, context: ClaimContext): Claim<V> | undefined {
    const own = claim.context ?? {};
    for (const key of CONDITIONS) {
        if (own[key] !== undefined && context[key] !== undefined && differs(key, own[key], context[key])) return undefined;
    }
    let label = claim.conflict ? "unknown" : claim.label;
    const asked = SCOPE.filter((key) => context[key] !== undefined);
    if (label === "observed") {
        const covered = (claim.seen ?? []).some((seen) => asked.every((key) => seen[key] === context[key]));
        if (!covered && (asked.length > 0 || !claim.seen?.length)) label = "inferred";
    } else if (label === "documented") {
        if (asked.some((key) => own[key] !== undefined && own[key] !== context[key])) label = "inferred";
    }
    return label === claim.label ? claim : Object.freeze({ ...claim, label });
}
