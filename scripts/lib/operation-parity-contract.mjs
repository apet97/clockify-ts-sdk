// What the OpenAPI inventory, the codegen receipt and the reviewed records must agree on. The records are the names of
// the operations that the spec does not name, and the applicability of every anchor of the discrepancy ledger.

const duplicates = (values) => [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];

export const explicitlyNamed = ({ sdkGroup, sdkMethod }) => Boolean(sdkGroup && sdkMethod);
export const clientPath = ({ resource, methodName }) => `client.${resource}.${methodName}`;

// Every operation is generated once, under the name that the spec or else the reviewed classification gives it.
export function namingProblems({ classifications, inventory, receipt }) {
    const problems = [];
    const rowsById = (label, rows) => {
        for (const id of duplicates(rows.map(({ operationId }) => operationId))) problems.push(`${id}: duplicate ${label} rows`);
        return new Map(rows.map((row) => [row.operationId, row]));
    };
    const specified = rowsById("inventory", inventory.operations);
    const generated = rowsById("receipt", receipt.operations);
    const classified = rowsById("classification", classifications);

    if (receipt.ok !== true) problems.push("codegen receipt: not ok");
    for (const [label, { operationCount, operations }] of Object.entries({ inventory, receipt })) {
        if (operationCount !== operations.length) {
            problems.push(`${label}: operationCount is ${operationCount}, but there are ${operations.length} rows`);
        }
    }
    for (const [label, rows] of Object.entries({ receipt: generated, classification: classified })) {
        for (const id of rows.keys()) if (!specified.has(id)) problems.push(`${id}: ${label} row without an operation`);
    }
    for (const [id, operation] of specified) {
        const explicit = explicitlyNamed(operation);
        const classification = classified.get(id);
        const row = generated.get(id);
        if (!explicit && (operation.sdkGroup || operation.sdkMethod)) problems.push(`${id}: the spec names only a group or only a method`);
        if (explicit && classification) problems.push(`${id}: the spec names it, but it is classified as operationId-derived`);
        if (!explicit && !classification) problems.push(`${id}: operationId-derived without a reviewed classification`);
        if (!row) {
            problems.push(`${id}: not in the codegen receipt`);
            continue;
        }
        if (row.httpMethod !== operation.method || row.path !== operation.path) {
            problems.push(`${id}: the receipt has ${row.httpMethod} ${row.path}, the spec has ${operation.method} ${operation.path}`);
        }
        const name = explicit
            ? { resource: operation.sdkGroup, methodName: operation.sdkMethod }
            : { resource: classification?.generatedGroup, methodName: classification?.generatedMethod };
        if (clientPath(row) !== clientPath(name)) problems.push(`${id}: generated as ${clientPath(row)}, must be ${clientPath(name)}`);
    }
    return problems;
}

// Every anchor of the ledger is reviewed once, and some reviews must equal what the spec itself says.
export function anchorProblems({ anchors, inventory, ledgerIds, semanticExpectations }) {
    const problems = [];
    const known = new Set(inventory.operations.map(({ operationId }) => operationId));
    const byId = new Map(anchors.map((anchor) => [anchor.evidenceId, anchor]));
    for (const id of duplicates(anchors.map(({ evidenceId }) => evidenceId))) problems.push(`${id}: duplicate anchor`);
    for (const id of ledgerIds) if (!byId.has(id)) problems.push(`${id}: ledger anchor without a review`);

    for (const { evidenceId: id, applicability, operationIds, reason } of anchors) {
        if (!ledgerIds.has(id)) problems.push(`${id}: not in the discrepancy ledger`);
        if (applicability === "operation-specific") {
            if (operationIds.length === 0) problems.push(`${id}: operation-specific without an operation`);
            for (const operation of duplicates(operationIds)) problems.push(`${id}: lists ${operation} twice`);
            for (const operation of operationIds) if (!known.has(operation)) problems.push(`${id}: unknown operation ${operation}`);
        } else if (applicability === "not-operation-specific") {
            if (operationIds.length > 0) problems.push(`${id}: not operation-specific, but lists operations`);
            if (!reason?.trim()) problems.push(`${id}: not operation-specific without a reason`);
        } else {
            problems.push(`${id}: unknown applicability ${applicability}`);
        }
    }
    for (const [id, expected] of Object.entries(semanticExpectations)) {
        const { applicability, operationIds = [] } = byId.get(id) ?? {};
        const same = JSON.stringify([...operationIds].sort()) === JSON.stringify([...expected.operationIds].sort());
        if (applicability !== expected.applicability || !same) problems.push(`${id}: differs from what the spec says`);
    }
    return problems;
}
