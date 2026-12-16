const SCOPE_REFUSAL = /^"?Addon with id \S+ does not have permission ([A-Z]+(?:_[A-Z]+)+)\."?$/;
const NOT_ACCESSIBLE = "API is not accessible.";
const FINDINGS = { recorded: "scope", unreachable: "not-accessible", unverified: "inconclusive" };

export const documentedScopes = {};

function classify({ operation, withoutScopes: { status, message } }, cassette) {
    const scope = SCOPE_REFUSAL.exec(message)?.[1];
    if (status === 401 && scope) return { status: "recorded", scope, cassette };
    if (status === 401 && message === NOT_ACCESSIBLE) return { status: "unreachable", reason: message };
    if (status === 401 || status === 403 || status < 400)
        throw Error(`${operation}: cannot read the answer ${status} ${JSON.stringify(message)}`);
    return { status: "unverified" };
}

function readAnswer(answer, cassette) {
    const { operation, finding } = answer;
    const addonScope = classify(answer, cassette);
    if (finding.kind !== FINDINGS[addonScope.status] || finding.scope !== addonScope.scope)
        throw Error(`${operation}: the recorded finding ${JSON.stringify(finding)} does not agree with its message`);
    return addonScope;
}

function withDocumentation(operation, recorded, scope) {
    if (scope === undefined) return recorded;
    if (recorded.status === "unverified") return { status: "documented", scope };
    if (recorded.scope !== scope)
        throw Error(`${operation}: the documented scope ${scope} does not agree with the recording`);
    return recorded;
}

export function addonScopes({ operations, recording, cassette, documented = documentedScopes }) {
    const known = new Map(operations.map((operation) => [operation.name, operation]));
    const answers = new Map();
    for (const answer of recording.answers) {
        const operation = known.get(answer.operation);
        if (!operation) throw Error(`${answer.operation}: the recording names an operation that does not exist`);
        if (answers.has(answer.operation)) throw Error(`${answer.operation}: the recording has two answers`);
        if (answer.method !== operation.method || answer.path !== operation.path)
            throw Error(`${answer.operation}: recorded as ${answer.method} ${answer.path}, not ${operation.method} ${operation.path}`);
        answers.set(answer.operation, readAnswer(answer, cassette));
    }
    for (const name of Object.keys(documented))
        if (!known.has(name)) throw Error(`${name}: the documentation names an operation that does not exist`);
    return new Map(
        operations.map(({ name }) => {
            const recorded = answers.get(name);
            if (!recorded) throw Error(`${name}: the recording has no answer`);
            return [name, withDocumentation(name, recorded, documented[name])];
        }),
    );
}
