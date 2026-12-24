type Row = Record<string, unknown>;

/*
 * Clockify answers many calls with a whole workspace or project, and either holds the hourly and cost rate of every member.
 * A tool passes on the rates of the people whom the call is about, and says in `meta.leftOut` where the others are.
 */

function membershipsOf(record: unknown): Row[] {
    const memberships = (record as { memberships?: unknown } | null | undefined)?.memberships;
    return Array.isArray(memberships) ? memberships as Row[] : [];
}

/** The membership of one person, from the workspace or project that Clockify answered. */
export function membershipOf(record: unknown, userId: string): Row {
    return { ...membershipsOf(record).find((member) => member.userId === userId), userId };
}

export function withoutMembers(workspace: object): { data: object; note: { leftOut?: string } } {
    const count = membershipsOf(workspace).length;
    const data = Object.fromEntries(Object.entries(workspace).filter(([field]) => field !== "memberships"));
    return { data, note: count === 0 ? {} : { leftOut: `${count} memberships with their rates: clockify_api_workspaces_get has them.` } };
}

export function withoutMemberRates<Project>(projects: readonly Project[]): { data: Project[]; note: { leftOut?: string } } {
    let leftOut = false;
    const data = projects.map((project) => {
        const members = membershipsOf(project);
        if (!members.some((member) => member.hourlyRate || member.costRate)) return project;
        leftOut = true;
        return { ...project, memberships: members.map((member) => Object.fromEntries(Object.entries(member).filter(([field]) => field !== "hourlyRate" && field !== "costRate"))) };
    });
    return { data, note: leftOut ? { leftOut: "The rates of the members: clockify_projects_memberships_list has them." } : {} };
}
