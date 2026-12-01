type Json = Record<string, unknown>;

export const clientRecord = (fields: Json = {}): Json => ({
    id: "c-1",
    name: "Acme",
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
    name: "Task",
    assigneeId: null,
    assigneeIds: [],
    billable: false,
    budgetEstimate: 0,
    estimate: "PT0S",
    status: "ACTIVE",
    userGroupIds: [],
    ...fields,
});

export const entryRecord = <Fields extends Json>(fields: Fields) => ({
    billable: false,
    customFieldValues: [],
    description: "",
    projectId: null,
    tagIds: null,
    taskId: null,
    type: "REGULAR",
    ...fields,
});

export const policyRecord = (fields: Json = {}): Json => ({
    automaticAccrual: null,
    automaticTimeEntryCreation: null,
    color: null,
    icon: null,
    negativeBalance: null,
    ...fields,
});
