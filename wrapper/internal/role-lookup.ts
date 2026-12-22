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
    readonly decisions: readonly ("allow" | "deny" | "varies")[];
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
    /** A setting whose recorded value answers for no other value. It does not make a state more specific. */
    readonly limitedBy?: string;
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
}

export interface RoleLookup {
    /** The official operationId of an SDK action, or the input unchanged. */
    operationId(action: string): string;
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
    const read = ([, , place, decision, denial, file, row, fields, acceptedFile, acceptedRow]: RoleRow) => {
        const state = data.states[place]!, limited = limitedBy !== undefined && limitedBy in state;
        return {
            state, limit: limited ? { [limitedBy]: state[limitedBy] } : {}, specific: Object.keys(state).length - Number(limited),
            decision: data.decisions[decision]!, denial: denialOf(denial), fields: data.fields[fields], request: cite(file, row),
            accepted: denial < 0 ? cite(file, row) : acceptedFile === undefined ? undefined : cite(acceptedFile, acceptedRow!),
        };
    };
    const agree = (answers: readonly { readonly decision: string }[]) => new Set(answers.map(({ decision }) => decision)).size === 1;

    return {
        operationId(action) {
            const place = data.actions.indexOf(action);
            return place < 0 ? action : data.operations[place]!;
        },
        answer(operationId, role, settings = {}) {
            const operation = data.operations.indexOf(operationId), roles = role.split("+").map((name) => data.roles.indexOf(name));
            const measured = data.rows.filter((row) => row[0] === operation && roles.includes(row[1])).map(read);
            const matching = measured.filter(({ state }) => applies(state, settings));
            const everyState = !matching.length;
            // Without a matching state, only an answer that all recorded states share counts, and none of them may be limited to another value.
            if (everyState && !(agree(measured) && measured.every(({ limit }) => applies(limit, settings)))) return { decision: "unknown", operationId, role };
            const most = Math.max(...matching.map(({ specific }) => specific));
            const deciding = everyState ? measured : matching.filter(({ specific }) => specific === most);
            const decision = agree(deciding) ? deciding[0]!.decision : "varies";

            const named = source === "accepted" ? deciding.find(({ accepted }) => accepted)?.accepted
                : (deciding.find((answer) => answer.decision === (decision === "varies" ? "deny" : decision)) ?? deciding[0]!).request;
            const refused = decision === "allow" ? undefined : deciding.find(({ denial }) => denial);
            const fields = decision === "allow" ? deciding.find((answer) => answer.fields)?.fields : undefined;
            return {
                decision, operationId, role, ...(named === undefined ? {} : { source: named }), ...(everyState ? { everyState } : {}),
                ...(refused ? { denial: { ...refused.denial!, source: refused.request } } : {}), ...(fields ? { fields } : {}),
            };
        },
    };
}
