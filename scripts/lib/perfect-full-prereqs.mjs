export function parsePerfectFullPrereqs(perfectFullLine) {
    const afterColon = perfectFullLine.slice(perfectFullLine.indexOf(":") + 1).trim();
    return afterColon.length === 0 ? [] : afterColon.split(/\s+/);
}

export function perfectFullRunsLocalMutation(perfectFullLine) {
    return parsePerfectFullPrereqs(perfectFullLine).includes("mutation");
}
