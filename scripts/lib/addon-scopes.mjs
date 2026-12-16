const SCOPE_REFUSAL = /^("?)Addon with id \S+ does not have permission (?<scope>[A-Z]+(?:_[A-Z]+)+)\.\1$/;
const NOT_ACCESSIBLE = "API is not accessible.";
const FINDINGS = { recorded: "scope", unreachable: "not-accessible", unverified: "inconclusive" };

export const documentedScopes = {};

function checkStatus(operation, field, result) {
    if (!Number.isInteger(result?.status) || result.status < 100 || result.status > 599)
        throw Error(`${operation}: ${field}.status must be an integer HTTP status`);
}

function classify({ operation, withoutScopes }, cassette) {
    checkStatus(operation, "withoutScopes", withoutScopes);
    const { status, message } = withoutScopes;
    if (typeof message !== "string") throw Error(`${operation}: withoutScopes.message must be text`);
    const scope = SCOPE_REFUSAL.exec(message)?.groups.scope;
    if ((status === 401 || status === 403) && scope) return { status: "recorded", scope, cassette };
    if (status === 401 && message === NOT_ACCESSIBLE) return { status: "unreachable", reason: message };
    if (status === 401 || status === 403 || status < 400)
        throw Error(`${operation}: cannot read the answer ${status} ${JSON.stringify(message)}`);
    return { status: "unverified" };
}

function checkGranted({ operation, granted }, addonScope) {
    if (granted === undefined) return;
    checkStatus(operation, "granted", granted);
    const { token, status, code, message, finding } = granted;
    if ((token !== "reads" && token !== "writes") || typeof code !== "string" ||
        (message !== undefined && typeof message !== "string"))
        throw Error(`${operation}: invalid granted token, code or message`);
    if (addonScope.status !== "recorded" || !addonScope.scope.endsWith(token === "reads" ? "_READ" : "_WRITE") ||
        status === 401 || finding !== undefined || message === NOT_ACCESSIBLE || SCOPE_REFUSAL.test(message))
        throw Error(`${operation}: the granted answer contradicts the recorded finding`);
}

function readAnswer(answer, cassette) {
    const { operation, finding } = answer;
    const addonScope = classify(answer, cassette);
    if (finding?.kind !== FINDINGS[addonScope.status] || finding.scope !== addonScope.scope)
        throw Error(`${operation}: the recorded finding ${JSON.stringify(finding)} does not agree with its message`);
    checkGranted(answer, addonScope);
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
        if (answer.service !== operation.service)
            throw Error(`${answer.operation}: recorded service ${answer.service} differs from ${operation.service}`);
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
