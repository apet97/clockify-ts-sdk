/**
 * Refuses a field that a method does not know. The method would ignore it, and the record would be saved without the value.
 * `use` names the right field for a likely mistake.
 */
export function onlyKnownFields(input: object, known: Readonly<Record<string, true>>, use: Readonly<Record<string, string>> = {}): void {
    for (const key of Object.keys(input)) {
        if (Object.hasOwn(known, key)) continue;
        const hint = Object.hasOwn(use, key) ? `Use ${use[key]!}.` : `The fields are ${Object.keys(known).join(", ")}.`;
        throw new TypeError(`Unknown field ${JSON.stringify(key)}. ${hint}`);
    }
}
