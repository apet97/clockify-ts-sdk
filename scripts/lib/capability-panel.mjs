// Every distinct public action, role and entity shape is one question. No
// weighting by the number of times a fixture was rerun. Include every catalog
// action for every actor, even if there is no observation to learn from.
export function questionKey(action, role, entity) {
    return JSON.stringify([action, role, Object.keys(entity).sort().map((key) => [key, entity[key]])]);
}

export function questions(data, roles) {
    const panel = new Map();
    function add(action, role, entity) {
        const key = questionKey(action, role, entity);
        if (!panel.has(key)) panel.set(key, { action, role, entity });
    }
    for (const action of data.actions) {
        for (const role of roles) add(action, role, action === "auditLogReport.search" ? { subject: "self" } : {});
    }
    for (const [action, rule] of Object.entries(data.roleLimits ?? {})) {
        if (rule.subject) for (const role of Object.keys(rule.cases)) add(action, role, { subject: rule.subject });
    }
    for (const [action, role, , entity] of data.rows) add(action, role, entity);
    return panel;
}

export function uncovered(panel, profile, measured, canPerform) {
    const missing = [];
    for (const [key, { action, role, entity }] of panel) {
        if (measured.has(key)) continue;
        const result = canPerform(action, { ...profile, role, entity });
        if (result.status !== "unknown") missing.push({ action, role, entity, source: result.source });
    }
    return missing;
}
