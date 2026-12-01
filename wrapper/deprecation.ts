import { hostEnvVar } from "./internal/host-env.js";

const seen = new Set<string>();

export function warnOnce(key: string, message: string): void {
    if (seen.has(key)) return;
    seen.add(key);
    if (hostEnvVar("NODE_ENV") === "test") return;
    console.warn(`[clockify-sdk-ts-115] DEPRECATION: ${message}`);
}

/** Reset the dedup state. Test-only helper; not part of the public
 *  contract. Exported because the alternative (poking the module's
 *  private `seen` Set from a test) is worse. */
export function _resetWarnOnceForTests(): void {
    seen.clear();
}
