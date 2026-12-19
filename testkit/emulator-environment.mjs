// Validate a live environment switch completely before anything changes.
import { RATES } from "./emulator-behavior.generated.mjs";

export const emulatorPlans = Object.freeze(Object.keys(RATES.apiKey));
const lagResources = ["tags", "clients", "projects", "tasks", "timeEntries"];
const patchKeys = ["plan", "settings", "currencies", "timeZone", "lag", "token", "planGates", "decisions"];
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const maxLagMs = 86_400_000;

function knownZone(timeZone) {
    try {
        return typeof timeZone === "string" && new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone !== undefined;
    } catch {
        return false;
    }
}

function currencyList(list) {
    if (!Array.isArray(list) || !list.length || list.length > 50) throw new TypeError("Supply one to 50 currencies.");
    const codes = new Set();
    const rows = list.map((row) => {
        if (!plain(row) || typeof row.code !== "string" || !/^[A-Z]{3}$/.test(row.code) ||
            (row.isDefault !== undefined && typeof row.isDefault !== "boolean") ||
            Object.keys(row).some(key => key !== "code" && key !== "isDefault")) {
            throw new TypeError("Each currency needs a three-letter upper-case code and an optional boolean isDefault.");
        }
        if (codes.has(row.code)) throw new TypeError("Duplicate currency " + row.code + ".");
        codes.add(row.code);
        return { code: row.code, isDefault: row.isDefault === true };
    });
    if (rows.filter(row => row.isDefault).length !== 1) throw new TypeError("Mark exactly one currency as the default.");
    return rows;
}

/** Return a normalized copy of a configure() patch or throw without side effects. */
export function environmentPatch(patch) {
    if (!plain(patch)) throw new TypeError("Supply an environment patch object.");
    const unknownKey = Object.keys(patch).find(key => !patchKeys.includes(key));
    if (unknownKey !== undefined) throw new TypeError("Unknown environment switch " + JSON.stringify(unknownKey) + ".");
    const out = {};
    if (patch.plan !== undefined) {
        if (!emulatorPlans.includes(patch.plan)) throw new TypeError("Use one of the modeled plans: " + emulatorPlans.join(", ") + ".");
        out.plan = patch.plan;
    }
    if (patch.settings !== undefined) {
        if (!plain(patch.settings)) throw new TypeError("Supply workspace settings as an object.");
        out.settings = structuredClone(patch.settings);
    }
    if (patch.currencies !== undefined) out.currencies = currencyList(patch.currencies);
    if (patch.timeZone !== undefined) {
        if (!knownZone(patch.timeZone)) throw new TypeError("Use an IANA time zone such as Europe/Belgrade.");
        out.timeZone = patch.timeZone;
    }
    if (patch.lag !== undefined) {
        if (!plain(patch.lag)) throw new TypeError("Supply lag as milliseconds per resource.");
        out.lag = {};
        for (const [resource, delay] of Object.entries(patch.lag)) {
            if (!lagResources.includes(resource) || !Number.isSafeInteger(delay) || delay < 0 || delay > maxLagMs) {
                throw new TypeError("Lag needs a known resource and an integer delay from 0 to " + maxLagMs + " ms.");
            }
            out.lag[resource] = delay;
        }
    }
    if (patch.token !== undefined) {
        if (patch.token !== "valid" && patch.token !== "expired") throw new TypeError("Set token to valid or expired.");
        out.token = patch.token;
    }
    if (patch.planGates !== undefined) {
        if (patch.planGates !== "abstain" && patch.planGates !== "refuse") throw new TypeError("Set planGates to abstain or refuse.");
        out.planGates = patch.planGates;
    }
    if (patch.decisions !== undefined) {
        if (patch.decisions !== "recorded" && patch.decisions !== "model") throw new TypeError("Set decisions to recorded or model.");
        out.decisions = patch.decisions;
    }
    return out;
}

/** Workspace role bindings for a local roster user that holds one emulator role. */
export function roleBindings(role) {
    switch (role) {
        case "owner": return [{ role: "WORKSPACE_ADMIN" }, { role: "OWNER" }];
        case "admin": return [{ role: "WORKSPACE_ADMIN" }];
        case "member": return [];
        case "team_manager": return [{ role: "TEAM_MANAGER" }];
        case "project_manager": return [{ role: "PROJECT_MANAGER" }];
        case "team_manager+project_manager": return [{ role: "TEAM_MANAGER" }, { role: "PROJECT_MANAGER" }];
        default: throw new TypeError("Unknown emulator role " + JSON.stringify(role) + ".");
    }
}

/** The documented plan gate text (claim text.plan). Its status is not recorded, so the reply is synthetic. */
export const planGateBody = Object.freeze({ code: 403, message: "Wrong subscription plan" });

/** The body an expired credential receives. No recording holds one, so the reply is labelled synthetic. */
export function expiredTokenBody(tokenType) {
    return tokenType === "addonToken" ? { code: 4017, message: "Invalid or expired add-on token." } :
        { code: 401, message: "Invalid or expired API key." };
}
