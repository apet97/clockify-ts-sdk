export function isClosedPipeError(err: { code?: string | undefined } | null | undefined): boolean {
    return err?.code === "EPIPE" || err?.code === "ENOTCONN";
}
