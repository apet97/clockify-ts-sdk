import { createHash } from "node:crypto";
const choices=["derive","heldOut","timing","other","interrupted"];
export const replayPools=Object.freeze([...choices,"historical"]);

export function registrationPool(pool) {
    if (!choices.includes(pool)) throw new Error("Expected an explicit recording pool from "+choices.join(", "));
    return pool;
}

export function assignmentHash(runs) {
    const hash=createHash("sha256"),seen=new Set();
    for (const {cassette,pool} of runs) {
        if (seen.has(cassette)) throw new Error("Repeated file in recording pool");
        registrationPool(pool);
        seen.add(cassette);
        hash.update(JSON.stringify([cassette,pool])+"\n");
    }
    return hash.digest("hex");
}

// Also pin the complete ledger separately in the frozen replay manifest.
// This check protects the registrar from carrying forward accidental edits.
export function verifyPools(elevation) {
    if (assignmentHash(elevation.runs)!==elevation.assignmentsSha256) {
        throw new Error("Unapproved recording pool change");
    }
}
