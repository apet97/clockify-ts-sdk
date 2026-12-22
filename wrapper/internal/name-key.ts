export function nameKey(value: string): string {
    return value.normalize("NFC").replace(/\s/gu, " ").trim().toLowerCase();
}

// The form in which Clockify stores a name, right for each of the 50 names in the recordings input-limits, input-limits-more,
// live-tag-spaces and live-tag-spaces-at-the-end: a run of white space is one space, each no-break space is one more, and none stays
// at an end. U+202F stays. A search finds the name only in this form (rows 32 and 33 of the last one). trim() would take more away.
export const storedName = (name: unknown) => typeof name === "string"
    ? name.replace(/[^\S\u00a0\u2007\u202f\ufeff]+/gu, " ").replace(/\u00a0/gu, " ").replace(/^ +| +$/gu, "") : "";
