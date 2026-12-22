import { realpathSync } from "node:fs";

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
