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
                (location != null ? ` to ${JSON.stringify(withoutQueryOrFragment(location))}` : "") +
                " — auth headers are not re-sent across redirects; every Clockify endpoint answers with a direct 2xx/4xx.",
            status,
            location,
        );
    }

    static followNotAllowed(): RedirectNotAllowedError {
        return new RedirectNotAllowedError(
            "createClockifyClient: redirect follow is not allowed for authenticated requests.",
        );
    }
}
brandErrorClass(RedirectNotAllowedError, "RedirectNotAllowedError");


function withoutQueryOrFragment(location: string): string {
    const cut = location.search(/[?#]/);
    return cut === -1 ? location : `${location.slice(0, cut)}?…`;
}
