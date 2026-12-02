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

export function isParseArgsError(error: unknown): boolean {
    return (
        error instanceof TypeError &&
        "code" in error &&
        typeof error.code === "string" &&
        error.code.startsWith("ERR_PARSE_ARGS_")
    );
}
