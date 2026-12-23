// Finds the recorded answer to a role in the caller's settings. The SDK's role check and the twin share this lookup, and each has its own
// data. `npm run model:roles` writes both data files, and the JavaScript copy of this file that the twin imports.

type Settings = Readonly<Record<string, unknown>>;

/** One recorded answer. Each number except the two rows is a place in a list of `RoleData`, and -1 stands for none. */
export type RoleRow = readonly [
    operation: number, role: number, state: number, decision: number, denial: number,
    /** The recorded request: the one with this denial, or an accepted one where nothing was refused. */
    file: number, row: number,
    fields: number,
    /** An accepted request beside the refused one. Only the twin's data has it. */
    acceptedFile?: number, acceptedRow?: number,
];

export interface RoleData {
    readonly roles: readonly string[];
    /** "own" and "others" are two kinds of "varies": accepted for the caller's own record only, or refused for that one. Only the SDK's data has them. */
    readonly decisions: readonly ("allow" | "deny" | "varies" | "own" | "others")[];
    readonly operations: readonly string[];
    /** The SDK action of each operation. */
    readonly actions: readonly (string | null)[];
    /** The settings that a recording was made in, each by its path in the workspace settings. */
    readonly states: readonly Settings[];
    /** Status, code and message. */
    readonly denials: readonly (readonly [number, number | null, string | null])[];
    readonly files: readonly string[];
    readonly fields: readonly Readonly<Record<string, string>>[];
    readonly rows: readonly RoleRow[];
    /** Refusals that one setting explains, each with that setting alone as its state. Only the SDK's data has them. */
    readonly bySetting?: readonly RoleRow[];
    /** A setting whose recorded value answers for no other value. It does not make a state more specific. */
    readonly limitedBy: string;
}

export interface MeasuredRoleAnswer {
    readonly decision: "allow" | "deny" | "varies" | "unknown";
    readonly operationId: string;
    readonly role: string;
    readonly denial?: { readonly status: number; readonly code?: number; readonly message?: string; readonly source: string };
    readonly source?: string;
    readonly fields?: Readonly<Record<string, string>>;
    /** No recorded state matched the settings; every recorded state of this role gave this answer. */
    readonly everyState?: boolean;
    /** With "varies": the role may do this for its own record, and each recorded request for another person was refused. The denial is one of these. */
    readonly ownOnly?: boolean;
    /** With "varies": the role is refused its own request, and no recording has one for each kind of other person. The denial is one of these. */
    readonly ownRefused?: boolean;
}

export interface RoleLookup {
    /** The official operationId of an SDK action, or the input unchanged. */
    operationId(action: string): string;
    /** The SDK action of an official operationId, or the input unchanged. */
    action(operationId: string): string;
    /**
     * The measured answer to a role, or to several roles joined with "+". Of the recorded states that agree with the settings, the most
     * specific ones decide. The answer is "unknown" when no measured request reached the role gate. Run the plan check first.
     */
    answer(operationId: string, role: string, settings?: Settings): MeasuredRoleAnswer;
}

/** Whether the settings have every recorded value: "set" stands for any text, and null also for a missing setting. */
const applies = (state: Settings, settings: Settings) => Object.entries(state).every(([path, recorded]) => {
    // No setting shows a workspace's role permissions. Profile "a" is those of a new workspace.
    const value = path === "roleProfile" ? settings.roleProfile ?? "a"
        : path.split(".").reduce<unknown>((parent, key) => (parent as Settings | null | undefined)?.[key], settings);
    if (recorded === "set") return typeof value === "string" && value.length > 0;
    return recorded === null ? value === null || value === undefined : value === recorded;
});

/**
 * `source` chooses the request that an answer names: "decisive" is the one behind the decision (for "varies" a refused one), and
 * "accepted" is one that Clockify accepted, or none.
 */
export function createRoleLookup(data: RoleData, { source }: { readonly source: "decisive" | "accepted" }): RoleLookup {
    const { limitedBy } = data;
    const cite = (file: number, row: number) => `${data.files[file]!}#/rows/${row}`;
    const denialOf = (place: number) => {
        const denial = data.denials[place];
        if (!denial) return undefined;
        const [status, code, message] = denial;
        return { status, ...(code === null ? {} : { code }), ...(message === null ? {} : { message }) };
    };
    const read = ([, role, place, kindOf, denial, file, row, fields, acceptedFile, acceptedRow]: RoleRow) => {
        const state = data.states[place]!, limited = limitedBy in state, kind = data.decisions[kindOf]!;
        return {
            role, state, limit: limited ? { [limitedBy]: state[limitedBy] } : {}, specific: Object.keys(state).length - Number(limited),
            kind, decision: kind === "own" || kind === "others" ? "varies" as const : kind,
            denial: denialOf(denial), fields: data.fields[fields], request: cite(file, row),
            accepted: denial < 0 ? cite(file, row) : acceptedFile === undefined ? undefined : cite(acceptedFile, acceptedRow!),
        };
    };
    const agree = (answers: readonly { readonly decision: string }[]) => new Set(answers.map(({ decision }) => decision)).size === 1;

    return {
        operationId(action) {
            const place = data.actions.indexOf(action);
            return place < 0 ? action : data.operations[place]!;
        },
        action(operationId) {
            return data.actions[data.operations.indexOf(operationId)] ?? operationId;
        },
        answer(operationId, role, settings = {}) {
            const operation = data.operations.indexOf(operationId), roles = role.split("+").map((name) => data.roles.indexOf(name));
            const rowsOf = (rows: readonly RoleRow[]) => rows.filter((row) => row[0] === operation && roles.includes(row[1])).map(read);
            const measured = rowsOf(data.rows);
            // A row that was recorded with another value of the limiting setting says nothing here.
            const elsewhere = measured.filter(({ limit }) => !applies(limit, settings)), here = measured.filter((answer) => !elsewhere.includes(answer));
            const recorded = here.filter(({ state }) => applies(state, settings));
            // The refusal of a setting outweighs each answer of its role, except where a matching state of the role names that setting too.
            const bySetting = rowsOf(data.bySetting ?? []).filter(({ role: place, state }) => applies(state, settings) &&
                !recorded.some((other) => other.role === place && Object.keys(state).every((path) => path in other.state)));
            const matching = [...recorded.filter((answer) => !bySetting.some((other) => other.role === answer.role)), ...bySetting], everyState = !matching.length;
            const most = Math.max(...matching.map(({ specific }) => specific));
            const deciding = everyState ? here : matching.filter(({ specific }) => specific === most);
            const unknown = { decision: "unknown", operationId, role } as const;
            // Without a matching state, only an answer that all recorded states share counts.
            if (everyState && !agree(deciding)) return unknown;
            const decision = agree(deciding) ? deciding[0]!.decision : "varies";
            // Two roles together may do what one of them may. So a refusal does not hold for both when one was recorded only with another value.
            const unheard = (place: number) => !deciding.some((answer) => answer.role === place) && elsewhere.some((answer) => answer.role === place);
            if (decision === "deny" && roles.some(unheard)) return unknown;

            const named = source === "accepted" ? deciding.find(({ accepted }) => accepted)?.accepted
                : (deciding.find((answer) => answer.decision === (decision === "varies" ? "deny" : decision)) ?? deciding[0]!).request;
            const refused = decision === "allow" ? undefined : deciding.find(({ denial }) => denial);
            const fields = decision === "allow" ? deciding.find((answer) => answer.fields)?.fields : undefined;
            const all = (wanted: string) => deciding.every(({ kind }) => kind === wanted);
            return {
                decision, operationId, role, ...(named === undefined ? {} : { source: named }), ...(everyState ? { everyState } : {}),
                ...(refused ? { denial: { ...refused.denial!, source: refused.request } } : {}),
                ...(all("own") ? { ownOnly: true } : {}), ...(all("others") ? { ownRefused: true } : {}), ...(fields ? { fields } : {}),
            };
        },
    };
}
