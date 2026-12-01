import { realpathSync } from "node:fs";

export function resolvesToModule(
    argvPath: string | undefined,
    moduleFilename: string,
): boolean {
    try {
        return argvPath !== undefined && realpathSync(argvPath) === moduleFilename;
    } catch {
        return false;
    }
}
