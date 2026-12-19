/** Tests text against a generated error matcher from the behaviour model. */
export function matches(matcher: { readonly pattern: string; readonly flags: string }, text: string): boolean {
    return new RegExp(matcher.pattern, matcher.flags).test(text);
}
