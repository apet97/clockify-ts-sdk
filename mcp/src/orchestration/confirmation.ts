import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";

import type { ToolRisk } from "../tool-risk.js";

export interface IssuedConfirmation {
    confirmToken: string;
    previewHash: string;
    expiresAt: string;
}

export interface ConfirmationStore {
    issue(scope: ConfirmationScope, preview: unknown): Promise<IssuedConfirmation>;
    /** The preview behind an unused token of this very call, for the question to the person. The token stays. Undefined: `consume` would refuse it. */
    read(confirmToken: string, scope: ConfirmationScope): Promise<unknown>;
    consume(confirmToken: string, scope: ConfirmationScope): Promise<unknown>;
}

interface StoredConfirmation {
    owner: string | undefined;
    toolName: string;
    workspaceId: string;
    risk: ToolRisk;
    businessArgsHash: string;
    previewHash: string;
    preview: unknown;
    previewBytes: number;
    expiresAt: number;
}

type JsonRecord = Record<string, unknown>;

type ConfirmationConsumeOutcome =
    | { readonly kind: "missing_or_used" }
    | { readonly kind: "expired" }
    | { readonly kind: "scope_mismatch" }
    | { readonly kind: "integrity_failed" }
    | { readonly kind: "verified"; readonly preview: unknown };

type ConfirmationReason = "unavailable" | "expired" | "scope_mismatch";
const confirmationMessages: Record<ConfirmationReason, string> = {
    unavailable: "confirmation token was not issued, expired, or was already used",
    expired: "confirmation token expired",
    scope_mismatch: "confirmation token does not match this tool call",
};

const confirmationRecovery: Record<ConfirmationReason, string> = {
    unavailable: "Read back the affected records before starting a fresh preview. A previous write may have applied.",
    expired: "Start a fresh dry_run preview and review it before confirming.",
    scope_mismatch: "Check the tool and arguments, then start a fresh dry_run preview and review it before confirming.",
};

export class ConfirmationError extends Error {
    readonly hint: string;

    constructor(readonly confirmation: ConfirmationReason) {
        super(confirmationMessages[confirmation]);
        this.hint = confirmationRecovery[confirmation];
    }
}

const DEFAULT_MAX_ENTRIES = 256;
const DEFAULT_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const CONFIRM_TOKEN_BYTES = 32;

export interface ConfirmationScope {
    toolName: string;
    workspaceId: string;
    risk: ToolRisk;
    businessArgs: JsonRecord;
}

export class ConfirmationTokenStore implements ConfirmationStore {
    private readonly ttlMs: number;
    private readonly maxEntries: number;
    private readonly maxTotalBytes: number;
    private readonly now: () => number;
    private readonly tokens = new Map<string, StoredConfirmation>();
    private readonly bindingEntries: number;
    private readonly bindingBytes: number;
    private readonly holders = new Map<string, { tokens: Set<string>; bytes: number }>();
    private readonly expiredKeys = new Set<string>();
    private totalBytes = 0;

    constructor(
        options: {
            ttlMs?: number;
            maxEntries?: number;
            maxTotalBytes?: number;
            now?: () => number;
            bindingEntries?: number;
            bindingBytes?: number;
        } = {},
    ) {
        const suppliedTtl = options.ttlMs;
        this.ttlMs =
            typeof suppliedTtl === "number" && Number.isFinite(suppliedTtl) && suppliedTtl > 0
                ? suppliedTtl
                : DEFAULT_TTL_MS;
        this.maxEntries = positiveIntegerOr(options.maxEntries, DEFAULT_MAX_ENTRIES);
        this.maxTotalBytes = positiveIntegerOr(
            options.maxTotalBytes,
            DEFAULT_MAX_TOTAL_BYTES,
        );
        this.bindingEntries = positiveIntegerOr(options.bindingEntries, this.maxEntries);
        this.bindingBytes = positiveIntegerOr(options.bindingBytes, this.maxTotalBytes);
        this.now = options.now ?? (() => Date.now());
    }

    forBinding(binding: string, validatePreview?: (json: string) => void, owner = binding): ConfirmationStore {
        return {
            issue: (scope, preview) => this.issueBound(scope, preview, binding, validatePreview, owner),
            read: (token, scope) => this.read(token, scope, binding),
            consume: (token, scope) => this.consume(token, scope, binding),
        };
    }

    issue(scope: ConfirmationScope, preview: unknown): Promise<IssuedConfirmation> {
        return this.issueBound(scope, preview);
    }

    private async issueBound(
        scope: ConfirmationScope,
        preview: unknown,
        binding?: string,
        validatePreview?: (json: string) => void,
        owner?: string,
    ): Promise<IssuedConfirmation> {
        this.pruneExpired();
        const previewJson = requireCanonicalJson(preview);
        validatePreview?.(previewJson);
        const previewBytes = Buffer.byteLength(previewJson);
        if (previewBytes > this.maxTotalBytes) {
            throw new Error("confirmation preview exceeds the storage limit");
        }
        const confirmToken = randomBytes(CONFIRM_TOKEN_BYTES).toString("base64url");
        const expiresAtMs = this.now() + this.ttlMs;
        const storedPreview = canonicalClone(previewJson);
        const stored: StoredConfirmation = {
            owner,
            toolName: scope.toolName,
            workspaceId: scope.workspaceId,
            risk: scope.risk,
            businessArgsHash: hashCanonical(scope.businessArgs),
            previewHash: hashCanonical(storedPreview),
            preview: storedPreview,
            previewBytes,
            expiresAt: expiresAtMs,
        };
        const key = storageKey(binding, confirmToken);
        this.makeRoom(previewBytes, owner);
        if (owner !== undefined) {
            const holder = this.holders.get(owner) ?? { tokens: new Set<string>(), bytes: 0 };
            holder.tokens.add(key);
            holder.bytes += previewBytes;
            this.holders.set(owner, holder);
        }
        this.tokens.set(key, stored);
        this.totalBytes += previewBytes;
        return {
            confirmToken,
            previewHash: stored.previewHash,
            expiresAt: new Date(expiresAtMs).toISOString(),
        };
    }

    async read(confirmToken: string, scope: ConfirmationScope, binding?: string): Promise<unknown> {
        const stored = this.tokens.get(storageKey(binding, confirmToken));
        const outcome = stored && this.verifyStored(stored, scope);
        return outcome?.kind === "verified" ? outcome.preview : undefined;
    }

    async consume(confirmToken: string, scope: ConfirmationScope, binding?: string): Promise<unknown> {
        const outcome = this.transitionConsume(confirmToken, scope, binding);
        switch (outcome.kind) {
            case "missing_or_used":
                throw new ConfirmationError("unavailable");
            case "expired":
            case "scope_mismatch":
                throw new ConfirmationError(outcome.kind);
            case "integrity_failed":
                throw new Error("confirmation token preview integrity check failed");
            case "verified":
                return outcome.preview;
        }
    }

    private transitionConsume(
        confirmToken: string,
        scope: ConfirmationScope,
        binding: string | undefined,
    ): ConfirmationConsumeOutcome {
        const key = storageKey(binding, confirmToken);
        const stored = this.tokens.get(key);
        if (!stored) return this.expiredKeys.delete(key) ? { kind: "expired" } : { kind: "missing_or_used" };
        this.deleteStored(key, stored);
        return this.verifyStored(stored, scope);
    }

    private verifyStored(stored: StoredConfirmation, scope: ConfirmationScope): ConfirmationConsumeOutcome {
        if (this.now() >= stored.expiresAt) return { kind: "expired" };
        if (
            stored.toolName !== scope.toolName ||
            stored.workspaceId !== scope.workspaceId ||
            stored.risk !== scope.risk ||
            stored.businessArgsHash !== hashCanonical(scope.businessArgs)
        ) {
            return { kind: "scope_mismatch" };
        }
        if (stored.previewHash !== hashCanonical(stored.preview)) {
            return { kind: "integrity_failed" };
        }
        return { kind: "verified", preview: stored.preview };
    }

    pruneExpired(): void {
        const now = this.now();
        for (const [token, stored] of this.tokens) {
            if (now < stored.expiresAt) continue;
            this.deleteStored(token, stored);
            this.expiredKeys.add(token);
            if (this.expiredKeys.size > this.maxEntries) this.expiredKeys.delete(this.expiredKeys.values().next().value!);
        }
    }

    private makeRoom(previewBytes: number, owner: string | undefined): void {
        const holder = owner === undefined ? undefined : this.holders.get(owner);
        const entries = holder?.tokens.size ?? 0;
        const atCapacity = () => new Error(
            "confirmation preview storage is at capacity; consume or wait for an existing token to expire",
        );
        if (entries >= this.bindingEntries || (holder?.bytes ?? 0) + previewBytes > this.bindingBytes) {
            throw atCapacity();
        }
        let evicted = false;
        while (this.tokens.size >= this.maxEntries || this.totalBytes + previewBytes > this.maxTotalBytes) {
            let heaviest: typeof holder;
            for (const candidate of this.holders.values()) {
                if (!heaviest || candidate.tokens.size > heaviest.tokens.size ||
                    (candidate.tokens.size === heaviest.tokens.size && candidate.bytes > heaviest.bytes)) {
                    heaviest = candidate;
                }
            }
            if (owner === undefined || !heaviest || (!evicted && entries >= heaviest.tokens.size)) {
                throw atCapacity();
            }
            const oldest = heaviest.tokens.values().next().value!;
            this.deleteStored(oldest, this.tokens.get(oldest)!);
            evicted = true;
        }
    }

    private deleteStored(token: string, stored: StoredConfirmation): void {
        if (!this.tokens.delete(token)) return;
        if (stored.owner !== undefined) {
            const holder = this.holders.get(stored.owner)!;
            holder.tokens.delete(token);
            holder.bytes -= stored.previewBytes;
            if (holder.tokens.size === 0) this.holders.delete(stored.owner);
        }
        this.totalBytes = Math.max(0, this.totalBytes - stored.previewBytes);
    }
}

function storageKey(binding: string | undefined, token: string): string {
    return JSON.stringify([binding, token]);
}

export function hashCanonical(value: unknown): string {
    return createHash("sha256").update(requireCanonicalJson(value)).digest("hex");
}

export function canonicalJson(value: unknown): string | undefined {
    return JSON.stringify(sortValue(value));
}

function requireCanonicalJson(value: unknown): string {
    const json = canonicalJson(value);
    if (json === undefined) {
        throw new Error("confirmation preview must be JSON serializable");
    }
    return json;
}

function canonicalClone(json: string): unknown {
    return JSON.parse(json) as unknown;
}

function positiveIntegerOr(value: number | undefined, fallback: number): number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0
        ? value
        : fallback;
}

function sortValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((item) => sortValue(item));
    if (!value || typeof value !== "object") return value;
    const sorted = Object.create(null) as JsonRecord;
    for (const key of Object.keys(value).sort()) {
        const next = (value as JsonRecord)[key];
        if (next !== undefined) sorted[key] = sortValue(next);
    }
    return sorted;
}
