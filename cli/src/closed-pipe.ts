/**
 * True for the write errors a closed stdout/stderr reader produces
 * (`clk115 … | head -1`): EPIPE on Linux and usually macOS, and ENOTCONN on
 * macOS when the socket-backed pipe is already torn down. Either way the
 * reader is gone and there is nothing left to report to.
 */
export function isClosedPipeError(err: { code?: string | undefined } | null | undefined): boolean {
    return err?.code === "EPIPE" || err?.code === "ENOTCONN";
}
