type Json = Record<string, unknown>;

export const clientRecord = (fields: Json = {}): Json => ({
    id: "c-1",
    name: "Existing",
    address: null,
    archived: false,
    ccEmails: null,
    currencyCode: "USD",
    email: null,
    note: null,
    ...fields,
});

export const taskRecord = (fields: Json = {}): Json => ({
    id: "t-1",
    name: "Existing",
    assigneeId: null,
    assigneeIds: [],
    billable: false,
    budgetEstimate: 0,
    estimate: "PT0S",
    status: "ACTIVE",
    userGroupIds: [],
    ...fields,
});
