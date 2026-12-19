interface ErrorMatcher {
    readonly id: string;
    readonly pattern: string;
    readonly flags: string;
}

/** Tests text with the behaviour model's error matcher `id`; an ID the model lacks matches nothing. */
export function matchesError(matchers: readonly ErrorMatcher[], id: string, text: string): boolean {
    const matcher = matchers.find((item) => item.id === id);
    return matcher !== undefined && new RegExp(matcher.pattern, matcher.flags).test(text);
}
