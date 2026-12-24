/** An error whose message tells the administrator what to correct. It names a setting, never its value. */
export class OperatorError extends Error {}

const LISTENER_ACTION_BY_CODE: Readonly<Record<string, string>> = {
    EADDRINUSE: "Another process uses the port. Stop it, or set another CLOCKIFY_MCP_PORT.",
    EADDRNOTAVAIL: "This computer does not have the address in CLOCKIFY_MCP_BIND_HOST.",
    EACCES: "The service may not use this port. Set CLOCKIFY_MCP_PORT to 1024 or higher.",
    ENOTFOUND: "The name in CLOCKIFY_MCP_BIND_HOST is unknown. Set an address of this computer, such as 127.0.0.1.",
};

const POSTGRES_ACTION_BY_CODE: Readonly<Record<string, string>> = {
    ECONNREFUSED: "PostgreSQL does not answer. Check that it runs, and check its host and port.",
    ENOTFOUND: "The name of the PostgreSQL host is unknown. Check PGHOST or the database URL file.",
    "28P01": "PostgreSQL refused the password of this role.",
    "28000": "PostgreSQL refused this role. Check that the role exists and may connect.",
    "3D000": "The PostgreSQL database does not exist.",
    "42501": "The PostgreSQL role lacks a right that this command needs. Check its grants.",
};

/**
 * What the administrator can do about an error, or undefined for one whose text may hold a secret. The same system code
 * means another setting when the service opens its own port than when it connects to PostgreSQL.
 */
export function operatorAction(error: unknown, step: "listener" | "postgresql"): string | undefined {
    if (error instanceof OperatorError) return error.message;
    if (error instanceof Error && "code" in error && typeof error.code === "string") {
        return (step === "listener" ? LISTENER_ACTION_BY_CODE : POSTGRES_ACTION_BY_CODE)[error.code];
    }
    return undefined;
}
