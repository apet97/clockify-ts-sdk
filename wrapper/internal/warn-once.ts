import { hostEnvVar } from "./host-env.js";

const seen = new Set<string>();

export function warnOnce(key: string, message: string): void {
    if (seen.has(key)) return;
    seen.add(key);
    if (hostEnvVar("NODE_ENV") === "test") return;
    console.warn(`[@apet97/clockify115-sdk] ${message}`);
}

export function _resetWarnOnceForTests(): void {
    seen.clear();
}
