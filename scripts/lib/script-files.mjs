// What a script needs to know about files: whether Node started it, the hash of bytes, and a write that is never seen half done.
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Whether Node started this module itself: `isDirectInvocation(process.argv[1], import.meta.filename)`. Both paths are
 * resolved: a comparison of the plain ones fails for a checkout behind a link, and the script then ends with exit 0
 * having done nothing.
 */
export function isDirectInvocation(argv1, moduleFilename) {
    if (typeof argv1 !== "string" || typeof moduleFilename !== "string") return false;
    try {
        return realpathSync(argv1) === realpathSync(moduleFilename);
    } catch {
        return false;
    }
}

export function sha256Hex(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
}

/** Writes beside the destination and renames, so a reader sees the old file or the new one. */
export function writeFileAtomic(destination, bytes) {
    const directory = dirname(destination);
    mkdirSync(directory, { recursive: true });
    const temporary = join(directory, `.${basename(destination)}.tmp-${process.pid}`);
    try {
        writeFileSync(temporary, bytes, { flag: "wx" });
        renameSync(temporary, destination);
    } finally {
        rmSync(temporary, { force: true });
    }
}
