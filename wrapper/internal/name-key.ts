export function nameKey(value: string): string {
    return value.normalize("NFC").replace(/\s/gu, " ").trim().toLowerCase();
}

/** The text without each `part` at its end. A regular expression such as / +$/ takes quadratic time for a long run that is not at the end. */
export function withoutEnd(text: string, part: string): string {
    let end = text.length;
    while (text.endsWith(part, end)) end -= part.length;
    return text.slice(0, end);
}

// The form in which Clockify stores a name, right for each of the 50 names in the recordings input-limits, input-limits-more,
// live-tag-spaces and live-tag-spaces-at-the-end: a run of white space is one space, each no-break space is one more, and none stays
// at an end. U+202F stays. A search finds the name only in this form (rows 32 and 33 of the last one). trim() would take more away.
export const storedName = (name: unknown) => typeof name === "string"
    ? withoutEnd(name.replace(/[^\S\u00a0\u2007\u202f\ufeff]+/gu, " ").replace(/\u00a0/gu, " ").replace(/^ +/u, ""), " ") : "";
