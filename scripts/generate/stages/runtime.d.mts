// Types for the parts of runtime.mjs that the wrapper's tests read.
export declare const RUNTIME_CLAIM_FIELDS: readonly string[];
export declare const EVIDENCE_CLAIM_FIELDS: readonly string[];
export declare const RUNTIME_CONTEXT_FIELDS: readonly string[];
export declare function runtimeClaim(family: string, claim: { readonly id: string; readonly subject?: string; readonly context?: { readonly role?: string } }): boolean;
export declare function runtimeItem(bundle: unknown, claim: unknown): Record<string, unknown>;
export declare function runtimeView(
    bundle: unknown,
    keep?: (family: string, claim: { readonly id: string; readonly subject?: string; readonly context?: { readonly role?: string } }) => boolean,
): Record<string, Record<string, unknown>>;
export declare function exportName(policyId: string, itemId?: string): string;
export declare function generate(options: { inputs: Map<string, string> }): Map<string, string>;
