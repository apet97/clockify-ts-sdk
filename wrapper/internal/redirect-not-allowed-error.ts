import { brandErrorClass } from "../src/errors/brand.js";

export class RedirectNotAllowedError extends Error {
    readonly status: number | undefined;
    readonly location: string | undefined;

    constructor(message: string, status?: number, location?: string) {
        super(message);
        this.name = "RedirectNotAllowedError";
        this.status = status;
        this.location = location;
    }

    static blockedResponse(status: number, location?: string): RedirectNotAllowedError {
        return new RedirectNotAllowedError(
            `composedFetch: refusing to follow HTTP ${status} redirect` +
                (location != null ? ` to ${JSON.stringify(location.replace(/[?#][\s\S]*/, "?…"))}` : ""),
            status,
            location,
        );
    }

    static followNotAllowed(): RedirectNotAllowedError {
        return new RedirectNotAllowedError(
            "Cannot follow authenticated redirects.",
        );
    }
}
brandErrorClass(RedirectNotAllowedError, "RedirectNotAllowedError");
