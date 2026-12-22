# Proposed corrections to the Clockify OpenAPI document

Generated from the Clockify SDK's reviewed corrections. Do not edit by hand: change `spec/model/corrections.json` and regenerate.

Document: https://docs.clockify.me/openapi.json, captured 2026-12-18, 1328545 bytes, SHA-256 `e39ef34bf9f6a89946b4b111762f330447936de964d6574691c8e4b509c23d02`.

## Counts

| Item | Count |
| --- | ---: |
| Corrections offered | 234 |
| Observed in recordings | 209 |
| Documented by Clockify's own text | 25 |
| JSON Patch operations | 575 |
| Official operations changed | 169 |
| Local deviations not offered | 65 |
| Upstream resolutions | 0 |
| Prose inconsistencies | 2 |
| Regularities, not offered | 84 |

Reserved recordings, aggregate only: 64 held-out and 0 other facet checks still contradict the proposal. They are reported, not used to write corrections.

## Limits of this evidence

1. Recordings can loosen the official schema. They cannot tighten it. The 84 regularities in list D are narrower forms that held in every retained reply; none is offered as a correction.
2. Of the 148983 citable rows, 115170 form the original Trial elevation corpus, recorded with one API key on a Trial workspace in the global region, and 2880 come from developer-workspace sessions, recorded with one API key on an Enterprise workspace in the global region. The other 30933 are historical status-only, interrupted and timing rows from the Trial setup. Supplemental add-on scope recordings are not cited here.
3. The recorder keeps a fixed list of field names written from the earlier SDK spec. A field Clockify returns that is not on the list cannot be found in these recordings.
4. Recorded requests were built by the SDK's own client. They show what Clockify accepted (119460 accepted requests), not what else it accepts or refuses. The recording check is strong for replies and weak for requests.
5. No REST recording of the original corpus keeps an error message, so no correction here rests on one. This does not apply to the supplemental add-on scope recordings, which do keep message templates.
6. 21988 of 119460 successful replies in the citable rows store no body. They show a status and nothing else.
7. How far the SDK's own corrected file differed from the official document was unknown before Sprint 1.1 measured it. Measured: 174 of 175 routes differ (parameter sets 168, response sets 159, request bodies 96, security 8; groups overlap). Nothing is offered because the old file had it.
8. The official document moves. The 2026-12-18 capture changed the resolved responses of 23 operations and 5 schemas against the 2026-11-29 capture. Every correction tests the exact 2026-12-18 bytes (SHA-256 e39ef34bf9f6a89946b4b111762f330447936de964d6574691c8e4b509c23d02) and fails by itself when that text changes.

## How to apply

`clockify.proposed.openapi.json` is the captured document with every correction applied, in Clockify's own names. `corrections.json` holds the same decisions and the complete patch in application order. Each entry's patch starts with `test` operations that state what the document says today, so it fails by itself if that text has changed.

## Corrections

### AccountStatus: widens the declared type

- ID: `account-status-type`. Label: observed. Witness rows: 223.
- Operations: `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/AccountStatus/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/AccountStatus/example`: `ACTIVE`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/info → 200, `[].status: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/info → 200, `[].status: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/info → 200, `[].status: <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### addInvoiceItem responses: declares the recorded reply statuses

- ID: `add-invoice-item-responses-status`. Label: observed. Witness rows: 171.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1items/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### addUser responses: declares the recorded reply statuses

- ID: `add-user-responses-status`. Label: observed. Witness rows: 6.
- Operations: `addUser` (POST /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{userGroupId}~1users/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: POST /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: POST /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### addUsersCostRate responses: declares the recorded reply statuses

- ID: `add-users-cost-rate-responses-status`. Label: observed. Witness rows: 189.
- Operations: `addUsersCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1users~1{userId}~1cost-rate/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### addUsersHourlyRate responses: declares the recorded reply statuses

- ID: `add-users-hourly-rate-responses-status`. Label: observed. Witness rows: 188.
- Operations: `addUsersHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1users~1{userId}~1hourly-rate/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### addUsersToProject responses: declares the recorded reply statuses

- ID: `add-users-to-project-responses-status`. Label: observed. Witness rows: 181.
- Operations: `addUsersToProject` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1memberships/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### ApplyTaxes: a string value

- ID: `apply-taxes-type`. Label: documented. Witness rows: 0.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: The schema's own example and its only alternative are strings, while it declares type object, which no published value satisfies.
- `/components/schemas/ApplyTaxes/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/ApplyTaxes/example`: `TAX1TAX2`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### AssignmentDtoV1 taskId: allows null

- ID: `assignment-dto-v1-task-id-nullable`. Label: observed. Witness rows: 633.
- Operations: `copyAssignment` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy), `createRecurring` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring), `deleteRRecurringAssignment` (DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}), `editRecurring` (PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}), `editRecurringPeriod` (PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/AssignmentDtoV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].taskId: null`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### AssignmentHydratedDtoV1 taskId: allows null

- ID: `assignment-hydrated-dto-v1-task-id-nullable`. Label: observed. Witness rows: 933.
- Operations: `getAllAssignments` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/all).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/AssignmentHydratedDtoV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/all → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/all → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/all → 200, `[].taskId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### AutomaticLockDtoV1: allows null

- ID: `automatic-lock-dto-v1-nullable`. Label: observed. Witness rows: 1789.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/AutomaticLockDtoV1/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.automaticLock: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.automaticLock: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.automaticLock: null`, recorded 2026-12-13.
- Also reaches 5 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### AutomaticTimeEntryCreationDto: allows null

- ID: `automatic-time-entry-creation-dto-nullable`. Label: observed. Witness rows: 834.
- Operations: `createPolicy` (POST /v1/workspaces/{workspaceId}/time-off/policies), `deleteHoliday` (DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId}), `findPoliciesForWorkspace` (GET /v1/workspaces/{workspaceId}/time-off/policies), `getPolicy` (GET /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicyStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/AutomaticTimeEntryCreationDto/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `automaticTimeEntryCreation: null`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `automaticTimeEntryCreation: null`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `automaticTimeEntryCreation: null`, recorded 2026-12-13.
- Also reaches 2 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CalculationType: a string value

- ID: `calculation-type-type`. Label: documented. Witness rows: 0.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: The schema's own example and its only alternative are strings, while it declares type object, which no published value satisfies.
- `/components/schemas/CalculationType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/CalculationType/example`: `INVOICE_BASED`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### changeInvoiceStatus responses: declares the recorded reply statuses

- ID: `change-invoice-status-responses-status`. Label: observed. Witness rows: 162.
- Operations: `changeInvoiceStatus` (PATCH /v1/workspaces/{workspaceId}/invoices/{invoiceId}/status).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1status/patch/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1status/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/invoices/{invoiceId}/status → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/invoices/{invoiceId}/status → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/invoices/{invoiceId}/status → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### changeTimeOffRequestStatus responses: declares the recorded reply statuses

- ID: `change-time-off-request-status-responses-status`. Label: observed. Witness rows: 40.
- Operations: `changeTimeOffRequestStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests~1{requestId}/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### copyAssignment responses: declares the recorded reply statuses

- ID: `copy-assignment-responses-status`. Label: observed. Witness rows: 145.
- Operations: `copyAssignment` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1{assignmentId}~1copy/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CostRateDtoV1: allows null

- ID: `cost-rate-dto-v1-nullable`. Label: observed. Witness rows: 36326.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `addUsersCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate), `addUsersHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate), `addUsersToProject` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `createNewProject` (POST /v1/workspaces/{workspaceId}/projects), `createProjectFromTemplate` (POST /v1/workspaces/{workspaceId}/projects/from-template), `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `createWorkspace` (POST /v1/workspaces), `deleteProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}), `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}), `getProjects` (GET /v1/workspaces/{workspaceId}/projects), `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate), `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateEstimate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate), `updateIsProjectTemplate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template), `updateMemberships` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `updateProject` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}), `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/CostRateDtoV1/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `costRate: null`, recorded 2026-12-15.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `costRate: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `costRate: null`, recorded 2026-12-13.
- Also reaches 13 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createApprovalForOtherDeprecated responses: declares the recorded reply statuses

- ID: `create-approval-for-other-deprecated-responses-status`. Label: observed. Witness rows: 2.
- Operations: `createApprovalForOtherDeprecated` (POST /v1/workspaces/{workspaceId}/approval-requests/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1users~1{userId}/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId} → 403, `status 403 (body not quoted)`, recorded undated.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId} → 403, `status 403 (body not quoted)`, recorded undated.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createApprovalForOtherWithType responses: declares the recorded reply statuses

- ID: `create-approval-for-other-with-type-responses-status`. Label: observed. Witness rows: 2.
- Operations: `createApprovalForOtherWithType` (POST /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/{type}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1users~1{userId}~1{type}/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/{type} → 403, `status 403 (body not quoted)`, recorded undated.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/{type} → 403, `status 403 (body not quoted)`, recorded undated.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createBalanceAssignment responses: declares the recorded reply statuses

- ID: `create-balance-assignment-responses-status`. Label: observed. Witness rows: 9.
- Operations: `createBalanceAssignment` (POST /v1/workspaces/{workspaceId}/time-off/balance/assignment).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1assignment/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/balance/assignment → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/balance/assignment → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/balance/assignment → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createClient responses: declares the recorded reply statuses

- ID: `create-client-responses-status`. Label: observed. Witness rows: 45.
- Operations: `createClient` (POST /v1/workspaces/{workspaceId}/clients).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/clients → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: POST /v1/workspaces/{workspaceId}/clients → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: POST /v1/workspaces/{workspaceId}/clients → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createExpenseCategory responses: declares the recorded reply statuses

- ID: `create-expense-category-responses-status`. Label: observed. Witness rows: 183.
- Operations: `createExpenseCategory` (POST /v1/workspaces/{workspaceId}/expenses/categories).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses/categories → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses/categories → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses/categories → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createExpense responses: declares the recorded reply statuses

- ID: `create-expense-responses-status`. Label: observed. Witness rows: 364.
- Operations: `createExpense` (POST /v1/workspaces/{workspaceId}/expenses).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createForOthers responses: declares the recorded reply statuses

- ID: `create-for-others-responses-status`. Label: observed. Witness rows: 447.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createHoliday responses: declares the recorded reply statuses

- ID: `create-holiday-responses-status`. Label: observed. Witness rows: 374.
- Operations: `createHoliday` (POST /v1/workspaces/{workspaceId}/holidays).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createInvoicePayment responses: declares the recorded reply statuses

- ID: `create-invoice-payment-responses-status`. Label: observed. Witness rows: 3.
- Operations: `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1payments/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createInvoice responses: declares the recorded reply statuses

- ID: `create-invoice-responses-status`. Label: observed. Witness rows: 172.
- Operations: `createInvoice` (POST /v1/workspaces/{workspaceId}/invoices).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createMany responses: declares the recorded reply statuses

- ID: `create-many-responses-status`. Label: observed. Witness rows: 4.
- Operations: `createMany` (POST /v1/workspaces/{workspaceId}/templates).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1templates/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createNewProject responses: declares the recorded reply statuses

- ID: `create-new-project-responses-status`. Label: observed. Witness rows: 50.
- Operations: `createNewProject` (POST /v1/workspaces/{workspaceId}/projects).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createNewTag responses: declares the recorded reply statuses

- ID: `create-new-tag-responses-status`. Label: observed. Witness rows: 29.
- Operations: `createNewTag` (POST /v1/workspaces/{workspaceId}/tags).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/tags → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: POST /v1/workspaces/{workspaceId}/tags → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: POST /v1/workspaces/{workspaceId}/tags → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createPolicy responses: declares the recorded reply statuses

- ID: `create-policy-responses-status`. Label: observed. Witness rows: 378.
- Operations: `createPolicy` (POST /v1/workspaces/{workspaceId}/time-off/policies).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createProjectFromTemplate responses: declares the recorded reply statuses

- ID: `create-project-from-template-responses-status`. Label: observed. Witness rows: 9.
- Operations: `createProjectFromTemplate` (POST /v1/workspaces/{workspaceId}/projects/from-template).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1from-template/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1from-template/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/from-template → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/from-template → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/from-template → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createRecurring responses: declares the recorded reply statuses

- ID: `create-recurring-responses-status`. Label: observed. Witness rows: 147.
- Operations: `createRecurring` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1recurring/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1recurring/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### create responses: declares the recorded reply statuses

- ID: `create-responses-status`. Label: observed. Witness rows: 145.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/custom-fields → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/custom-fields → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/custom-fields → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createTask responses: declares the recorded reply statuses

- ID: `create-task-responses-status`. Label: observed. Witness rows: 95.
- Operations: `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global; TRIAL.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt:  /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt:  /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 400, `status 400 (body not quoted)`, recorded undated.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createTimeEntry responses: declares the recorded reply statuses

- ID: `create-time-entry-responses-status`. Label: observed. Witness rows: 808.
- Operations: `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createTimeOffRequestForOther responses: declares the recorded reply statuses

- ID: `create-time-off-request-for-other-responses-status`. Label: observed. Witness rows: 35.
- Operations: `createTimeOffRequestForOther` (POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/users/{userId}/requests).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1users~1{userId}~1requests/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1users~1{userId}~1requests/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/users/{userId}/requests → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/users/{userId}/requests → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/users/{userId}/requests → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createTimeOffRequest responses: declares the recorded reply statuses

- ID: `create-time-off-request-responses-status`. Label: observed. Witness rows: 3.
- Operations: `createTimeOffRequest` (POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests → 403, `status 403 (body not quoted)`, recorded 2026-12-19.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createUserGroup responses: declares the recorded reply statuses

- ID: `create-user-group-responses-status`. Label: observed. Witness rows: 166.
- Operations: `createUserGroup` (POST /v1/workspaces/{workspaceId}/user-groups).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/user-groups → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/user-groups → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/user-groups → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createUserRole responses: declares the recorded reply statuses

- ID: `create-user-role-responses-status`. Label: observed. Witness rows: 8.
- Operations: `createUserRole` (POST /v1/workspaces/{workspaceId}/users/{userId}/roles).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1roles/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/{userId}/roles → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/{userId}/roles → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/{userId}/roles → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### createWebhook responses: declares the recorded reply statuses

- ID: `create-webhook-responses-status`. Label: observed. Witness rows: 144.
- Operations: `createWebhook` (POST /v1/workspaces/{workspaceId}/webhooks).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CustomFieldDefaultValuesDtoV1 value: not limited to an object

- ID: `custom-field-default-values-dto-v1-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields), `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}), `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields), `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}), `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields), `removeDefaultValueOfProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldDefaultValuesDtoV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldDefaultValuesDtoV1/properties/value/example`: `Manila`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CustomFieldDtoV1 description: allows null

- ID: `custom-field-dto-v1-description-nullable`. Label: observed. Witness rows: 5483.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields), `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}), `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields), `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}), `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields), `removeDefaultValueOfProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/CustomFieldDtoV1/properties/description/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/custom-fields → 201, `description: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/custom-fields → 201, `description: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/custom-fields → 201, `description: null`, recorded 2026-12-13.
- Also reaches 2 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CustomFieldDtoV1 workspaceDefaultValue: not limited to an object

- ID: `custom-field-dto-v1-workspace-default-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields), `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}), `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields), `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}), `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields), `removeDefaultValueOfProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldDtoV1/properties/workspaceDefaultValue/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldDtoV1/properties/workspaceDefaultValue/example`: `["Manila"]`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CustomFieldFilterV1 value: not limited to an object

- ID: `custom-field-filter-v1-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `generateAttendanceReport` (POST /v1/workspaces/{workspaceId}/reports/attendance), `generateDetailedReport` (POST /v1/workspaces/{workspaceId}/reports/detailed), `generateSummaryReport` (POST /v1/workspaces/{workspaceId}/reports/summary), `generateWeeklyReport` (POST /v1/workspaces/{workspaceId}/reports/weekly), `saveSharedReportV1` (POST /v1/workspaces/{workspaceId}/shared-reports), `updateSharedReportV1` (PUT /v1/workspaces/{workspaceId}/shared-reports/{id}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldFilterV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldFilterV1/properties/value/example`: `2000`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CustomFieldProjectDefaultValuesRequest defaultValue: not limited to an object

- ID: `custom-field-project-default-values-request-default-value-any-value`. Label: observed. Witness rows: 452.
- Operations: `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}).
- Why: Recorded requests send a string where the schema declares an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldProjectDefaultValuesRequest/properties/defaultValue/type`: `"object"` → absent.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 200, `defaultValue: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 200, `defaultValue: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 200, `defaultValue: <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CustomFieldRequestV1 workspaceDefaultValue: not limited to an object

- ID: `custom-field-request-v1-workspace-default-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldRequestV1/properties/workspaceDefaultValue/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldRequestV1/properties/workspaceDefaultValue/example`: `["Manila"]`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CustomFieldType: a string value

- ID: `custom-field-type-type`. Label: documented. Witness rows: 0.
- Operations: `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users), `upsertUserCustomFieldValue` (PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value).
- Why: The schema's own example and its only alternative are strings, while it declares type object, which no published value satisfies.
- `/components/schemas/CustomFieldType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/CustomFieldType/example`: `TXT`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CustomFieldValueDtoV1 value: not limited to an object

- ID: `custom-field-value-dto-v1-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldValueDtoV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldValueDtoV1/properties/value/example`: `20231211-12345`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### CustomFieldValueDto value: not limited to an object

- ID: `custom-field-value-dto-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `createMany` (POST /v1/workspaces/{workspaceId}/templates), `delete_1` (DELETE /v1/workspaces/{workspaceId}/templates/{templateId}), `getApprovalRequests` (GET /v1/workspaces/{workspaceId}/approval-requests), `update` (PATCH /v1/workspaces/{workspaceId}/templates/{templateId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldValueDto/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldValueDto/properties/value/example`: `20231211-12345`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteBalanceAssignment responses: declares the recorded reply statuses

- ID: `delete-balance-assignment-responses-status`. Label: observed. Witness rows: 6.
- Operations: `deleteBalanceAssignment` (DELETE /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1assignment~1{balanceAssignmentId}~1user~1{userId}~1policy~1{policyId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteCategory responses: declares the recorded reply statuses

- ID: `delete-category-responses-status`. Label: observed. Witness rows: 185.
- Operations: `deleteCategory` (DELETE /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories~1{categoryId}/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories~1{categoryId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/expenses/categories/{categoryId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/expenses/categories/{categoryId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/expenses/categories/{categoryId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteClient responses: declares the recorded reply statuses

- ID: `delete-client-responses-status`. Label: observed. Witness rows: 243.
- Operations: `deleteClient` (DELETE /v1/workspaces/{workspaceId}/clients/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/clients/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/clients/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/clients/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteExpense responses: declares the recorded reply statuses

- ID: `delete-expense-responses-status`. Label: observed. Witness rows: 192.
- Operations: `deleteExpense` (DELETE /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteHoliday responses: declares the recorded reply statuses

- ID: `delete-holiday-responses-status`. Label: observed. Witness rows: 155.
- Operations: `deleteHoliday` (DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/delete/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteInvoice responses: declares the recorded reply statuses

- ID: `delete-invoice-responses-status`. Label: observed. Witness rows: 168.
- Operations: `deleteInvoice` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteMany responses: declares the recorded reply statuses

- ID: `delete-many-responses-status`. Label: observed. Witness rows: 18.
- Operations: `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deletePaymentById responses: declares the recorded reply statuses

- ID: `delete-payment-by-id-responses-status`. Label: observed. Witness rows: 3.
- Operations: `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1payments~1{paymentId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deletePolicy responses: declares the recorded reply statuses

- ID: `delete-policy-responses-status`. Label: observed. Witness rows: 168.
- Operations: `deletePolicy` (DELETE /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteProject responses: declares the recorded reply statuses

- ID: `delete-project-responses-status`. Label: observed. Witness rows: 214.
- Operations: `deleteProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteRRecurringAssignment responses: declares the recorded reply statuses

- ID: `delete-r-recurring-assignment-responses-status`. Label: observed. Witness rows: 145.
- Operations: `deleteRRecurringAssignment` (DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1recurring~1{assignmentId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### delete responses: declares the recorded reply statuses

- ID: `delete-responses-status`. Label: observed. Witness rows: 145.
- Operations: `delete` (DELETE /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields~1{customFieldId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/custom-fields/{customFieldId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/custom-fields/{customFieldId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/custom-fields/{customFieldId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteSharedReportV1 responses: declares the recorded reply statuses

- ID: `delete-shared-report-v1-responses-status`. Label: observed. Witness rows: 148.
- Operations: `deleteSharedReportV1` (DELETE /v1/workspaces/{workspaceId}/shared-reports/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1shared-reports~1{id}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/shared-reports/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/shared-reports/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/shared-reports/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteTag responses: declares the recorded reply statuses

- ID: `delete-tag-responses-status`. Label: observed. Witness rows: 241.
- Operations: `deleteTag` (DELETE /v1/workspaces/{workspaceId}/tags/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/delete/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/tags/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/tags/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/tags/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteTask responses: declares the recorded reply statuses

- ID: `delete-task-responses-status`. Label: observed. Witness rows: 246.
- Operations: `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteTimeEntry responses: declares the recorded reply statuses

- ID: `delete-time-entry-responses-status`. Label: observed. Witness rows: 57.
- Operations: `deleteTimeEntry` (DELETE /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/delete/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-entries/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-entries/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-entries/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteTimeOffRequest responses: declares the recorded reply statuses

- ID: `delete-time-off-request-responses-status`. Label: observed. Witness rows: 35.
- Operations: `deleteTimeOffRequest` (DELETE /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests~1{requestId}/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests~1{requestId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId} → 400, `status 400 (body not quoted)`, recorded 2026-12-15.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId} → 400, `status 400 (body not quoted)`, recorded 2026-12-15.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteUserGroup responses: declares the recorded reply statuses

- ID: `delete-user-group-responses-status`. Label: observed. Witness rows: 163.
- Operations: `deleteUserGroup` (DELETE /v1/workspaces/{workspaceId}/user-groups/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{id}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user-groups/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user-groups/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user-groups/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteUser responses: declares the recorded reply statuses

- ID: `delete-user-responses-status`. Label: observed. Witness rows: 9.
- Operations: `deleteUser` (DELETE /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{userGroupId}~1users~1{userId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteUserRole responses: declares the recorded reply statuses

- ID: `delete-user-role-responses-status`. Label: observed. Witness rows: 9.
- Operations: `deleteUserRole` (DELETE /v1/workspaces/{workspaceId}/users/{userId}/roles).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1roles/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1roles/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/users/{userId}/roles → 400, `status 400 (body not quoted)`, recorded 2026-12-15.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/users/{userId}/roles → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/users/{userId}/roles → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### deleteWebhook responses: declares the recorded reply statuses

- ID: `delete-webhook-responses-status`. Label: observed. Witness rows: 144.
- Operations: `deleteWebhook` (DELETE /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### downloadFile responses: declares the recorded reply statuses

- ID: `download-file-responses-status`. Label: observed. Witness rows: 114.
- Operations: `downloadFile` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}/files/{fileId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}~1files~1{fileId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/{expenseId}/files/{fileId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/{expenseId}/files/{fileId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/{expenseId}/files/{fileId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### duplicateInvoice responses: declares the recorded reply statuses

- ID: `duplicate-invoice-responses-status`. Label: observed. Witness rows: 168.
- Operations: `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1duplicate/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### duplicateTimeEntry responses: declares the recorded reply statuses

- ID: `duplicate-time-entry-responses-status`. Label: observed. Witness rows: 55.
- Operations: `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries~1{id}~1duplicate/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries~1{id}~1duplicate/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### editCustomField responses: declares the recorded reply statuses

- ID: `edit-custom-field-responses-status`. Label: observed. Witness rows: 147.
- Operations: `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields~1{customFieldId}/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields~1{customFieldId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields~1{customFieldId}/put/responses/500`: absent → `{"description":"Recorded reply status 500. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### editProjectCustomFieldDefaultValue responses: declares the recorded reply statuses

- ID: `edit-project-custom-field-default-value-responses-status`. Label: observed. Witness rows: 317.
- Operations: `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields~1{customFieldId}/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### editRecurringPeriod responses: declares the recorded reply statuses

- ID: `edit-recurring-period-responses-status`. Label: observed. Witness rows: 145.
- Operations: `editRecurringPeriod` (PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1series~1{assignmentId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### editRecurring responses: declares the recorded reply statuses

- ID: `edit-recurring-responses-status`. Label: observed. Witness rows: 144.
- Operations: `editRecurring` (PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1recurring~1{assignmentId}/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### EntityCreationPermission: widens the declared type

- ID: `entity-creation-permission-type`. Label: observed. Witness rows: 5403.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/EntityCreationPermission/type`: `"object"` → `"string"`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.entityCreationPermissions.whoCanCreateProjectsAndClients: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.entityCreationPermissions.whoCanCreateProjectsAndClients: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.entityCreationPermissions.whoCanCreateProjectsAndClients: <a value of another JSON type>`, recorded 2026-12-13.
- Also reaches 15 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### ExpenseDtoV1 fileId: allows null

- ID: `expense-dto-v1-file-id-nullable`. Label: observed. Witness rows: 1296.
- Operations: `createExpense` (POST /v1/workspaces/{workspaceId}/expenses), `getExpense` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}), `updateExpense` (PUT /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/ExpenseDtoV1/properties/fileId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `fileId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `fileId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `fileId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### ExpenseDtoV1 projectId: allows null

- ID: `expense-dto-v1-project-id-nullable`. Label: observed. Witness rows: 1430.
- Operations: `createExpense` (POST /v1/workspaces/{workspaceId}/expenses), `getExpense` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}), `updateExpense` (PUT /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/ExpenseDtoV1/properties/projectId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `projectId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `projectId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `projectId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### ExpenseDtoV1 taskId: allows null

- ID: `expense-dto-v1-task-id-nullable`. Label: observed. Witness rows: 1430.
- Operations: `createExpense` (POST /v1/workspaces/{workspaceId}/expenses), `getExpense` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}), `updateExpense` (PUT /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/ExpenseDtoV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `taskId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `taskId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `taskId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### exportInvoice responses: declares the recorded reply statuses

- ID: `export-invoice-responses-status`. Label: observed. Witness rows: 168.
- Operations: `exportInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/export).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1export/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/export → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/export → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/export → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### Feature: a list of values

- ID: `feature-list`. Label: documented. Witness rows: 0.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: The schema's own example is a JSON array of the listed values, while the schema declares an object composed of one string. The list keeps every published value, including those added on 18 December.
- `/components/schemas/Feature/type`: `"object"` → `"array"`.
- `/components/schemas/Feature/items`: absent → (value of 1802 bytes, SHA-256 2034d530cd33…).
- `/components/schemas/Feature/oneOf/0`: (value of 1802 bytes, SHA-256 2034d530cd33…) → absent.
- `/components/schemas/Feature/oneOf`: (value of 1804 bytes, SHA-256 a945d7bdab11…) → absent.
- The document says at `/components/schemas/Feature/example`: `["ADD_TIME_FOR_OTHERS","ADMIN_PANEL","ALERTS","APPROVAL"]`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### FeaturePlan: widens the declared type

- ID: `feature-plan-type`. Label: observed. Witness rows: 1801.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/FeaturePlan/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/FeaturePlan/example`: `STANDARD_2021`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `featureSubscriptionType: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `featureSubscriptionType: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `featureSubscriptionType: <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### filterUsersOfWorkspace responses: declares the recorded reply statuses

- ID: `filter-users-of-workspace-responses-status`. Label: observed. Witness rows: 3.
- Operations: `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1info/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/info → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/info → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/info → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### findPoliciesForWorkspace responses: declares the recorded reply statuses

- ID: `find-policies-for-workspace-responses-status`. Label: observed. Witness rows: 4.
- Operations: `findPoliciesForWorkspace` (GET /v1/workspaces/{workspaceId}/time-off/policies).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### generateAttendanceReport responses: declares the recorded reply statuses

- ID: `generate-attendance-report-responses-status`. Label: observed. Witness rows: 5.
- Operations: `generateAttendanceReport` (POST /v1/workspaces/{workspaceId}/reports/attendance).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1attendance/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1attendance/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/attendance → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/attendance → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/attendance → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### generateDetailedReport responses: declares the recorded reply statuses

- ID: `generate-detailed-report-responses-status`. Label: observed. Witness rows: 2313.
- Operations: `generateDetailedReport` (POST /v1/workspaces/{workspaceId}/reports/detailed).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1detailed/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1detailed/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/detailed → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/detailed → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/detailed → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### generateNewToken responses: declares the recorded reply statuses

- ID: `generate-new-token-responses-status`. Label: observed. Witness rows: 142.
- Operations: `generateNewToken` (PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}~1token/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### generateSummaryReport responses: declares the recorded reply statuses

- ID: `generate-summary-report-responses-status`. Label: observed. Witness rows: 2320.
- Operations: `generateSummaryReport` (POST /v1/workspaces/{workspaceId}/reports/summary).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1summary/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1summary/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/summary → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/summary → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/summary → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### generateWeeklyReport responses: declares the recorded reply statuses

- ID: `generate-weekly-report-responses-status`. Label: observed. Witness rows: 2325.
- Operations: `generateWeeklyReport` (POST /v1/workspaces/{workspaceId}/reports/weekly).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1weekly/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1weekly/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/weekly → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/weekly → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/weekly → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getAddonWebhooks responses: declares the recorded reply statuses

- ID: `get-addon-webhooks-responses-status`. Label: observed. Witness rows: 148.
- Operations: `getAddonWebhooks` (GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1addons~1{addonId}~1webhooks/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getAllAssignments responses: declares the recorded reply statuses

- ID: `get-all-assignments-responses-status`. Label: observed. Witness rows: 135.
- Operations: `getAllAssignments` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/all).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1all/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/all → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/all → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/all → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getApprovalRequests responses: declares the recorded reply statuses

- ID: `get-approval-requests-responses-status`. Label: observed. Witness rows: 410.
- Operations: `getApprovalRequests` (GET /v1/workspaces/{workspaceId}/approval-requests).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/approval-requests → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/approval-requests → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/approval-requests → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getAuditLogs responses: declares the recorded reply statuses

- ID: `get-audit-logs-responses-status`. Label: observed. Witness rows: 5.
- Operations: `getAuditLogs` (POST /v1/workspaces/{workspaceId}/audit-log).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1audit-log/post/responses/401`: absent → `{"description":"Recorded reply status 401. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/audit-log → 401, `status 401 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/audit-log → 401, `status 401 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/audit-log → 401, `status 401 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getBalanceAssignmentsForUserAndPolicy responses: declares the recorded reply statuses

- ID: `get-balance-assignments-for-user-and-policy-responses-status`. Label: observed. Witness rows: 117.
- Operations: `getBalanceAssignmentsForUserAndPolicy` (GET /v1/workspaces/{workspaceId}/time-off/balance/assignment/user/{userId}/policy/{policyId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1assignment~1user~1{userId}~1policy~1{policyId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/assignment/user/{userId}/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/assignment/user/{userId}/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/assignment/user/{userId}/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getBalancesForPolicy responses: declares the recorded reply statuses

- ID: `get-balances-for-policy-responses-status`. Label: observed. Witness rows: 161.
- Operations: `getBalancesForPolicy` (GET /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1policy~1{policyId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getBalancesForUser: page is an integer

- ID: `get-balances-for-user-page-integer`. Label: documented. Witness rows: 0.
- Operations: `getBalancesForUser` (GET /v1/workspaces/{workspaceId}/time-off/balance/user/{userId}).
- Why: The document's pagination section says page is an integer. The default and bounds of this parameter are left as published and judged separately.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1user~1{userId}/get/parameters/2/schema/type`: `"string"` → `"integer"`.
- The document says at `/info/description`: `Our REST API supports pagination for all synchronous GET endpoints that retrieve lists of entities.
When an endpoint accepts the 'page' and 'pageSize' query …`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getBalancesForUser responses: declares the recorded reply statuses

- ID: `get-balances-for-user-responses-status`. Label: observed. Witness rows: 130.
- Operations: `getBalancesForUser` (GET /v1/workspaces/{workspaceId}/time-off/balance/user/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1user~1{userId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/user/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/user/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/user/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getCategories responses: declares the recorded reply statuses

- ID: `get-categories-responses-status`. Label: observed. Witness rows: 12.
- Operations: `getCategories` (GET /v1/workspaces/{workspaceId}/expenses/categories).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/categories → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/categories → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/categories → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getClient responses: declares the recorded reply statuses

- ID: `get-client-responses-status`. Label: observed. Witness rows: 25.
- Operations: `getClient` (GET /v1/workspaces/{workspaceId}/clients/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/clients/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/clients/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/clients/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getClients responses: declares the recorded reply statuses

- ID: `get-clients-responses-status`. Label: observed. Witness rows: 10.
- Operations: `getClients` (GET /v1/workspaces/{workspaceId}/clients).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/clients → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/clients → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/clients → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getCreatedEntityInfo responses: declares the recorded reply statuses; widens the declared type

- ID: `get-created-entity-info-responses-status-type`. Label: observed. Witness rows: 410.
- Operations: `getCreatedEntityInfo` (GET /v1/workspaces/{workspaceId}/entities/created).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1created/get/responses/200/content/application~1json/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1created/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/created → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/created → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/created → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getCustomFieldsOfProject: accepts the documented optional page parameter

- ID: `get-custom-fields-of-project-page-parameter`. Label: documented. Witness rows: 0.
- Operations: `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields).
- Why: The document's pagination section says every synchronous list accepts an optional 1-indexed integer page that defaults to 1. This list does not declare it.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields/get/parameters/-`: absent → (value of 1321 bytes, SHA-256 e74375702377…).
- The document says at `/info/description`: `Our REST API supports pagination for all synchronous GET endpoints that retrieve lists of entities.
When an endpoint accepts the 'page' and 'pageSize' query …`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getCustomFieldsOfProject responses: declares the recorded reply statuses

- ID: `get-custom-fields-of-project-responses-status`. Label: observed. Witness rows: 12.
- Operations: `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getDeletedEntityInfo responses: declares the recorded reply statuses

- ID: `get-deleted-entity-info-responses-status`. Label: observed. Witness rows: 307.
- Operations: `getDeletedEntityInfo` (GET /v1/workspaces/{workspaceId}/entities/deleted).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1deleted/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/deleted → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/deleted → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/deleted → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getExpense responses: declares the recorded reply statuses

- ID: `get-expense-responses-status`. Label: observed. Witness rows: 28.
- Operations: `getExpense` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/get/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/{expenseId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getExpenses responses: declares the recorded reply statuses

- ID: `get-expenses-responses-status`. Label: observed. Witness rows: 12.
- Operations: `getExpenses` (GET /v1/workspaces/{workspaceId}/expenses).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getFilteredProjectTotals responses: declares the recorded reply statuses

- ID: `get-filtered-project-totals-responses-status`. Label: observed. Witness rows: 132.
- Operations: `getFilteredProjectTotals` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getHolidaysInPeriod responses: declares the recorded reply statuses

- ID: `get-holidays-in-period-responses-status`. Label: observed. Witness rows: 1.
- Operations: `getHolidaysInPeriod` (GET /v1/workspaces/{workspaceId}/holidays/in-period).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1in-period/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/holidays/in-period → 403, `status 403 (body not quoted)`, recorded 2026-12-19.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getHolidays: accepts the documented optional page parameter

- ID: `get-holidays-page-parameter`. Label: documented. Witness rows: 0.
- Operations: `getHolidays` (GET /v1/workspaces/{workspaceId}/holidays).
- Why: The document's pagination section says every synchronous list accepts an optional 1-indexed integer page that defaults to 1. This list does not declare it.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays/get/parameters/-`: absent → (value of 831 bytes, SHA-256 8a9b102bf675…).
- The document says at `/info/description`: `Our REST API supports pagination for all synchronous GET endpoints that retrieve lists of entities.
When an endpoint accepts the 'page' and 'pageSize' query …`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getInProgressTimeEntries responses: declares the recorded reply statuses

- ID: `get-in-progress-time-entries-responses-status`. Label: observed. Witness rows: 8.
- Operations: `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1status~1in-progress/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getInvoice responses: declares the recorded reply statuses

- ID: `get-invoice-responses-status`. Label: observed. Witness rows: 180.
- Operations: `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getInvoiceSettings responses: declares the recorded reply statuses

- ID: `get-invoice-settings-responses-status`. Label: observed. Witness rows: 189.
- Operations: `getInvoiceSettings` (GET /v1/workspaces/{workspaceId}/invoices/settings).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1settings/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/settings → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/settings → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/settings → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getInvoicesInfo responses: declares the recorded reply statuses

- ID: `get-invoices-info-responses-status`. Label: observed. Witness rows: 192.
- Operations: `getInvoicesInfo` (POST /v1/workspaces/{workspaceId}/invoices/info).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1info/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/info → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/info → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/info → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getInvoices responses: declares the recorded reply statuses

- ID: `get-invoices-responses-status`. Label: observed. Witness rows: 195.
- Operations: `getInvoices` (GET /v1/workspaces/{workspaceId}/invoices).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getInvoices: statuses is a list

- ID: `get-invoices-statuses-list`. Label: documented. Witness rows: 0.
- Operations: `getInvoices` (GET /v1/workspaces/{workspaceId}/invoices).
- Why: The parameter's own example is a JSON array where the schema declares a single string. The values keep their published order and enum. Query serialization of the list is not established by this document.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/schema/items`: absent → `{"type":"string","enum":["UNSENT","SENT","PAID","PARTIALLY_PAID","VOID","OVERDUE"]}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/schema/items/enum`: absent → `["UNSENT","SENT","PAID","PARTIALLY_PAID","VOID","OVERDUE"]`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/schema/enum`: `["UNSENT","SENT","PAID","PARTIALLY_PAID","VOID","OVERDUE"]` → absent.
- The document says at `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/example`: `["UNSENT","PAID"]`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getLogsForWebhook responses: declares the recorded reply statuses

- ID: `get-logs-for-webhook-responses-status`. Label: observed. Witness rows: 144.
- Operations: `getLogsForWebhook` (POST /v1/workspaces/{workspaceId}/webhooks/{webhookId}/logs).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}~1logs/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks/{webhookId}/logs → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks/{webhookId}/logs → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks/{webhookId}/logs → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getManagersOfUser responses: declares the recorded reply statuses

- ID: `get-managers-of-user-responses-status`. Label: observed. Witness rows: 438.
- Operations: `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1managers/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/users/{userId}/managers → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/users/{userId}/managers → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/users/{userId}/managers → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getMemberProfile responses: declares the recorded reply statuses

- ID: `get-member-profile-responses-status`. Label: observed. Witness rows: 289.
- Operations: `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1member-profile~1{userId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/member-profile/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/member-profile/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/member-profile/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getMultipleTimeEntries responses: declares the recorded reply statuses

- ID: `get-multiple-time-entries-responses-status`. Label: observed. Witness rows: 27.
- Operations: `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1batch/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getPaymentsForInvoice responses: declares the recorded reply statuses

- ID: `get-payments-for-invoice-responses-status`. Label: observed. Witness rows: 168.
- Operations: `getPaymentsForInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1payments/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getPolicy responses: declares the recorded reply statuses

- ID: `get-policy-responses-status`. Label: observed. Witness rows: 162.
- Operations: `getPolicy` (GET /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/get/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getProject responses: declares the recorded reply statuses

- ID: `get-project-responses-status`. Label: observed. Witness rows: 51.
- Operations: `getProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/get/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getProjectTotalsForSingleProject responses: declares the recorded reply statuses

- ID: `get-project-totals-for-single-project-responses-status`. Label: observed. Witness rows: 410.
- Operations: `getProjectTotalsForSingleProject` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals~1{projectId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getProjectTotals responses: declares the recorded reply statuses

- ID: `get-project-totals-responses-status`. Label: observed. Witness rows: 132.
- Operations: `getProjectTotals` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getProjects responses: declares the recorded reply statuses

- ID: `get-projects-responses-status`. Label: observed. Witness rows: 5.
- Operations: `getProjects` (GET /v1/workspaces/{workspaceId}/projects).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getTag responses: declares the recorded reply statuses

- ID: `get-tag-responses-status`. Label: observed. Witness rows: 23.
- Operations: `getTag` (GET /v1/workspaces/{workspaceId}/tags/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/get/responses/500`: absent → `{"description":"Recorded reply status 500. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/tags/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/tags/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/tags/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getTags responses: declares the recorded reply statuses

- ID: `get-tags-responses-status`. Label: observed. Witness rows: 3.
- Operations: `getTags` (GET /v1/workspaces/{workspaceId}/tags).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/tags → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/tags → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/tags → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getTask responses: declares the recorded reply statuses

- ID: `get-task-responses-status`. Label: observed. Witness rows: 46.
- Operations: `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getTasks responses: declares the recorded reply statuses

- ID: `get-tasks-responses-status`. Label: observed. Witness rows: 103.
- Operations: `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/get/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getTemplate responses: declares the recorded reply statuses

- ID: `get-template-responses-status`. Label: observed. Witness rows: 1.
- Operations: `getTemplate` (GET /v1/workspaces/{workspaceId}/templates/{templateId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1templates~1{templateId}/get/responses/500`: absent → `{"description":"Recorded reply status 500. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/templates/{templateId} → 500, `status 500 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getTimeEntries responses: declares the recorded reply statuses

- ID: `get-time-entries-responses-status`. Label: observed. Witness rows: 49.
- Operations: `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getTimeEntry responses: declares the recorded reply statuses

- ID: `get-time-entry-responses-status`. Label: observed. Witness rows: 91.
- Operations: `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getTimeOffRequest responses: declares the recorded reply statuses

- ID: `get-time-off-request-responses-status`. Label: observed. Witness rows: 4.
- Operations: `getTimeOffRequest` (POST /v1/workspaces/{workspaceId}/time-off/requests).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1requests/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/requests → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/requests → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/requests → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getUpdatedEntityInfo responses: declares the recorded reply statuses; widens the declared type

- ID: `get-updated-entity-info-responses-status-type`. Label: observed. Witness rows: 416.
- Operations: `getUpdatedEntityInfo` (GET /v1/workspaces/{workspaceId}/entities/updated).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1updated/get/responses/200/content/application~1json/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1updated/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/updated → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/updated → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/updated → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getUserGroups responses: declares the recorded reply statuses

- ID: `get-user-groups-responses-status`. Label: observed. Witness rows: 7.
- Operations: `getUserGroups` (GET /v1/workspaces/{workspaceId}/user-groups).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/user-groups → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/user-groups → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/user-groups → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getUserTotalsForSingleUser responses: declares the recorded reply statuses

- ID: `get-user-totals-for-single-user-responses-status`. Label: observed. Witness rows: 151.
- Operations: `getUserTotalsForSingleUser` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/users/{userId}/totals).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1users~1{userId}~1totals/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/users/{userId}/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/users/{userId}/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/users/{userId}/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getUserTotals responses: declares the recorded reply statuses

- ID: `get-user-totals-responses-status`. Label: observed. Witness rows: 8.
- Operations: `getUserTotals` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/user-filter/totals).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1user-filter~1totals/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/user-filter/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/user-filter/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/user-filter/totals → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getUsersOfWorkspace responses: declares the recorded reply statuses

- ID: `get-users-of-workspace-responses-status`. Label: observed. Witness rows: 6.
- Operations: `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/users → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/users → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/users → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getWebhookEventStatusesWithLatestLog responses: declares the recorded reply statuses

- ID: `get-webhook-event-statuses-with-latest-log-responses-status`. Label: observed. Witness rows: 144.
- Operations: `getWebhookEventStatusesWithLatestLog` (GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}/statuses).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}~1statuses/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}/statuses → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}/statuses → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}/statuses → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getWebhook responses: declares the recorded reply statuses

- ID: `get-webhook-responses-status`. Label: observed. Witness rows: 153.
- Operations: `getWebhook` (GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}/get/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getWebhooks responses: declares the recorded reply statuses

- ID: `get-webhooks-responses-status`. Label: observed. Witness rows: 156.
- Operations: `getWebhooks` (GET /v1/workspaces/{workspaceId}/webhooks).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks/get/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks/get/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### getWorkspacesOfUser: roles is a list

- ID: `get-workspaces-of-user-roles-list`. Label: documented. Witness rows: 0.
- Operations: `getWorkspacesOfUser` (GET /v1/workspaces).
- Why: The parameter's own example is a JSON array where the schema declares a single string. The values keep their published order and enum. Query serialization of the list is not established by this document.
- `/paths/~1v1~1workspaces/get/parameters/0/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces/get/parameters/0/schema/items`: absent → `{"type":"string","enum":["WORKSPACE_ADMIN","OWNER","TEAM_MANAGER","PROJECT_MANAGER"]}`.
- `/paths/~1v1~1workspaces/get/parameters/0/schema/items/enum`: absent → `["WORKSPACE_ADMIN","OWNER","TEAM_MANAGER","PROJECT_MANAGER"]`.
- `/paths/~1v1~1workspaces/get/parameters/0/schema/enum`: `["WORKSPACE_ADMIN","OWNER","TEAM_MANAGER","PROJECT_MANAGER"]` → absent.
- The document says at `/paths/~1v1~1workspaces/get/parameters/0/example`: `["WORKSPACE_ADMIN","OWNER"]`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### HolidayDto userGroups: allows null

- ID: `holiday-dto-user-groups-nullable`. Label: observed. Witness rows: 156.
- Operations: `deleteHoliday` (DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/HolidayDto/properties/userGroups/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 200, `userGroups: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 200, `userGroups: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 200, `userGroups: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### HolidayDto users: allows null

- ID: `holiday-dto-users-nullable`. Label: observed. Witness rows: 156.
- Operations: `deleteHoliday` (DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/HolidayDto/properties/users/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 200, `users: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 200, `users: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 200, `users: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### HolidayDtoV1 projectId: allows null

- ID: `holiday-dto-v1-project-id-nullable`. Label: observed. Witness rows: 5.
- Operations: `createHoliday` (POST /v1/workspaces/{workspaceId}/holidays), `getHolidays` (GET /v1/workspaces/{workspaceId}/holidays), `getHolidaysInPeriod` (GET /v1/workspaces/{workspaceId}/holidays/in-period), `updateHoliday` (PUT /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/HolidayDtoV1/properties/projectId/nullable`: absent → `true`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 200, `projectId: null`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 200, `projectId: null`, recorded 2026-12-19.
- Excerpt: GET /v1/workspaces/{workspaceId}/holidays/in-period → 200, `[].projectId: null`, recorded 2026-12-19.
- Also reaches 1 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### HolidayDtoV1 taskId: allows null

- ID: `holiday-dto-v1-task-id-nullable`. Label: observed. Witness rows: 5.
- Operations: `createHoliday` (POST /v1/workspaces/{workspaceId}/holidays), `getHolidays` (GET /v1/workspaces/{workspaceId}/holidays), `getHolidaysInPeriod` (GET /v1/workspaces/{workspaceId}/holidays/in-period), `updateHoliday` (PUT /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/HolidayDtoV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 200, `taskId: null`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 200, `taskId: null`, recorded 2026-12-19.
- Excerpt: GET /v1/workspaces/{workspaceId}/holidays/in-period → 200, `[].taskId: null`, recorded 2026-12-19.
- Also reaches 1 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### HourlyRateDtoV1: allows null

- ID: `hourly-rate-dto-v1-nullable`. Label: observed. Witness rows: 22206.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `addUsersCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate), `addUsersHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate), `addUsersToProject` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `createNewProject` (POST /v1/workspaces/{workspaceId}/projects), `createProjectFromTemplate` (POST /v1/workspaces/{workspaceId}/projects/from-template), `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `createWorkspace` (POST /v1/workspaces), `deleteProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}), `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}), `getProjects` (GET /v1/workspaces/{workspaceId}/projects), `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate), `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateEstimate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate), `updateIsProjectTemplate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template), `updateMemberships` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `updateProject` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}), `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/HourlyRateDtoV1/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `hourlyRate: null`, recorded 2026-12-15.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `hourlyRate: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `hourlyRate: null`, recorded 2026-12-13.
- Also reaches 30 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### importTimeEntriesAndExpenses responses: declares the recorded reply statuses

- ID: `import-time-entries-and-expenses-responses-status`. Label: observed. Witness rows: 161.
- Operations: `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1items~1import/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### InvoiceOverviewDtoV1 paid: allows null

- ID: `invoice-overview-dto-v1-paid-nullable`. Label: observed. Witness rows: 534.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/InvoiceOverviewDtoV1/properties/paid/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items → 200, `paid: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items → 200, `paid: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items → 200, `paid: null`, recorded 2026-12-13.
- Also reaches 2 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### ofWorkspace: entity-type is a list

- ID: `of-workspace-entity-type-list`. Label: documented. Witness rows: 0.
- Operations: `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields).
- Why: The parameter's own example is a JSON array where the schema declares a single string. The values keep their published order and enum. Query serialization of the list is not established by this document.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/schema/items`: absent → `{"type":"string"}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/schema/default`: `null` → absent.
- The document says at `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/example`: `["TIMEENTRY","USER"]`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### ofWorkspace: accepts the documented optional page parameter

- ID: `of-workspace-page-parameter`. Label: documented. Witness rows: 0.
- Operations: `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields).
- Why: The document's pagination section says every synchronous list accepts an optional 1-indexed integer page that defaults to 1. This list does not declare it.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/-`: absent → (value of 1412 bytes, SHA-256 aceeb4dcc1c2…).
- The document says at `/info/description`: `Our REST API supports pagination for all synchronous GET endpoints that retrieve lists of entities.
When an endpoint accepts the 'page' and 'pageSize' query …`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### PageableCollectionLogBinDocumentDto: widens the declared type

- ID: `pageable-collection-log-bin-document-dto-type`. Label: observed. Witness rows: 103.
- Operations: `getDeletedEntityInfo` (GET /v1/workspaces/{workspaceId}/entities/deleted).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/PageableCollectionLogBinDocumentDto/type`: `"object"` → `"array"`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/deleted → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/deleted → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/deleted → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### PolicyDtoV1 projectId: allows null

- ID: `policy-dto-v1-project-id-nullable`. Label: observed. Witness rows: 839.
- Operations: `createPolicy` (POST /v1/workspaces/{workspaceId}/time-off/policies), `findPoliciesForWorkspace` (GET /v1/workspaces/{workspaceId}/time-off/policies), `getPolicy` (GET /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicyStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/PolicyDtoV1/properties/projectId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `projectId: null`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `projectId: null`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `projectId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### PolicyDtoV1 userIds: allows null

- ID: `policy-dto-v1-user-ids-nullable`. Label: observed. Witness rows: 3.
- Operations: `createPolicy` (POST /v1/workspaces/{workspaceId}/time-off/policies), `findPoliciesForWorkspace` (GET /v1/workspaces/{workspaceId}/time-off/policies), `getPolicy` (GET /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicyStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/PolicyDtoV1/properties/userIds/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies → 200, `[].userIds: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies → 200, `[].userIds: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies → 200, `[].userIds: null`, recorded 2026-12-13.
- Also reaches 4 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### ProjectDtoImplV1 duration: allows null

- ID: `project-dto-impl-v1-duration-nullable`. Label: observed. Witness rows: 3.
- Operations: `addUsersCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate), `addUsersHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate), `addUsersToProject` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `createNewProject` (POST /v1/workspaces/{workspaceId}/projects), `createProjectFromTemplate` (POST /v1/workspaces/{workspaceId}/projects/from-template), `deleteProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}), `updateEstimate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate), `updateIsProjectTemplate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template), `updateMemberships` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `updateProject` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/ProjectDtoImplV1/properties/duration/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects → 201, `duration: null`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/from-template → 200, `duration: null`, recorded 2026-12-14.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template → 200, `duration: null`, recorded 2026-12-14.
- Also reaches 7 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### ProjectDtoV1 duration: allows null

- ID: `project-dto-v1-duration-nullable`. Label: observed. Witness rows: 2.
- Operations: `getProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}), `getProjects` (GET /v1/workspaces/{workspaceId}/projects).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/ProjectDtoV1/properties/duration/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId} → 200, `duration: null`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects → 200, `[].duration: null`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### ProjectTaskTupleDto taskId: allows null

- ID: `project-task-tuple-dto-task-id-nullable`. Label: observed. Witness rows: 595.
- Operations: `createMany` (POST /v1/workspaces/{workspaceId}/templates), `delete_1` (DELETE /v1/workspaces/{workspaceId}/templates/{templateId}), `update` (PATCH /v1/workspaces/{workspaceId}/templates/{templateId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/ProjectTaskTupleDto/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 200, `[].projectsAndTasks[].taskId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 200, `[].projectsAndTasks[].taskId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 200, `[].projectsAndTasks[].taskId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### publishAssignments responses: declares the recorded reply statuses

- ID: `publish-assignments-responses-status`. Label: observed. Witness rows: 141.
- Operations: `publishAssignments` (PUT /v1/workspaces/{workspaceId}/scheduling/assignments/publish).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1publish/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/publish → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/publish → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/publish → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### RecurringAssignmentDtoV1: allows null

- ID: `recurring-assignment-dto-v1-nullable`. Label: observed. Witness rows: 630.
- Operations: `copyAssignment` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy), `createRecurring` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring), `deleteRRecurringAssignment` (DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}), `editRecurring` (PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}), `editRecurringPeriod` (PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/RecurringAssignmentDtoV1/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].recurring: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].recurring: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].recurring: null`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### removeDefaultValueOfProject responses: declares the recorded reply statuses

- ID: `remove-default-value-of-project-responses-status`. Label: observed. Witness rows: 593.
- Operations: `removeDefaultValueOfProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields~1{customFieldId}/delete/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields~1{customFieldId}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### removeInvoiceItem responses: declares the recorded reply statuses

- ID: `remove-invoice-item-responses-status`. Label: observed. Witness rows: 167.
- Operations: `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1items~1{order}/delete/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### replaceMany responses: declares the recorded reply statuses

- ID: `replace-many-responses-status`. Label: observed. Witness rows: 99.
- Operations: `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### resubmitApprovalRequestForOther responses: declares the recorded reply statuses

- ID: `resubmit-approval-request-for-other-responses-status`. Label: observed. Witness rows: 6.
- Operations: `resubmitApprovalRequestForOther` (POST /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/resubmit-entries-for-approval).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1users~1{userId}~1resubmit-entries-for-approval/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1users~1{userId}~1resubmit-entries-for-approval/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/resubmit-entries-for-approval → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/resubmit-entries-for-approval → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/resubmit-entries-for-approval → 400, `status 400 (body not quoted)`, recorded undated.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### resubmitApprovalRequest responses: declares the recorded reply statuses

- ID: `resubmit-approval-request-responses-status`. Label: observed. Witness rows: 4.
- Operations: `resubmitApprovalRequest` (POST /v1/workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1resubmit-entries-for-approval/post/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval → 400, `status 400 (body not quoted)`, recorded undated.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### saveSharedReportV1 responses: declares the recorded reply statuses

- ID: `save-shared-report-v1-responses-status`. Label: observed. Witness rows: 154.
- Operations: `saveSharedReportV1` (POST /v1/workspaces/{workspaceId}/shared-reports).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1shared-reports/post/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/shared-reports → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/shared-reports → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/shared-reports → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### SchedulingAssignmentCreators: widens the declared type

- ID: `scheduling-assignment-creators-type`. Label: observed. Witness rows: 1158.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/SchedulingAssignmentCreators/type`: `"object"` → `"string"`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.schedulingSettings.whoCanCreateAssignments: <a value of another JSON type>`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.schedulingSettings.whoCanCreateAssignments: <a value of another JSON type>`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.schedulingSettings.whoCanCreateAssignments: <a value of another JSON type>`, recorded 2026-12-14.
- Also reaches 10 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### SchedulingProjectsTotalsDtoV1 taskId: allows null

- ID: `scheduling-projects-totals-dto-v1-task-id-nullable`. Label: observed. Witness rows: 2.
- Operations: `getFilteredProjectTotals` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals), `getProjectTotals` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals), `getProjectTotalsForSingleProject` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/SchedulingProjectsTotalsDtoV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId} → 200, `taskId: null`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 200, `[].taskId: null`, recorded 2026-12-19.
- Also reaches 1 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### setCostRateForUser responses: declares the recorded reply statuses

- ID: `set-cost-rate-for-user-responses-status`. Label: observed. Witness rows: 54.
- Operations: `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1cost-rate/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### setHourlyRateForUser responses: declares the recorded reply statuses

- ID: `set-hourly-rate-for-user-responses-status`. Label: observed. Witness rows: 63.
- Operations: `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1hourly-rate/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1hourly-rate/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### setTaskCostRate responses: declares the recorded reply statuses

- ID: `set-task-cost-rate-responses-status`. Label: observed. Witness rows: 235.
- Operations: `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{id}~1cost-rate/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### setTaskHourlyRate responses: declares the recorded reply statuses

- ID: `set-task-hourly-rate-responses-status`. Label: observed. Witness rows: 234.
- Operations: `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{id}~1hourly-rate/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### setWorkspaceCostRate responses: declares the recorded reply statuses

- ID: `set-workspace-cost-rate-responses-status`. Label: observed. Witness rows: 54.
- Operations: `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1cost-rate/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Excerpt: PUT /v1/workspaces/{workspaceId}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Excerpt: PUT /v1/workspaces/{workspaceId}/cost-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### setWorkspaceHourlyRate responses: declares the recorded reply statuses

- ID: `set-workspace-hourly-rate-responses-status`. Label: observed. Witness rows: 54.
- Operations: `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1hourly-rate/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Excerpt: PUT /v1/workspaces/{workspaceId}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Excerpt: PUT /v1/workspaces/{workspaceId}/hourly-rate → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### stopRunningTimeEntry responses: declares the recorded reply statuses

- ID: `stop-running-time-entry-responses-status`. Label: observed. Witness rows: 197.
- Operations: `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/patch/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/patch/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TaskDtoV1 duration: allows null

- ID: `task-dto-v1-duration-nullable`. Label: observed. Witness rows: 59.
- Operations: `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate), `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate), `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TaskDtoV1/properties/duration/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `duration: null`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 200, `[].duration: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 200, `[].duration: null`, recorded 2026-12-13.
- Also reaches 3 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TaskStatus: widens the declared type

- ID: `task-status-type`. Label: observed. Witness rows: 2277.
- Operations: `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate), `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate), `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TaskStatus/type`: `"object"` → `"string"`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `status: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `status: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `status: <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TaxType: a string value

- ID: `tax-type-type`. Label: documented. Witness rows: 0.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: The schema's own example and its only alternative are strings, while it declares type object, which no published value satisfies.
- `/components/schemas/TaxType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/TaxType/example`: `SIMPLE`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TemplateDtoImpl weekStart: allows null

- ID: `template-dto-impl-week-start-nullable`. Label: observed. Witness rows: 595.
- Operations: `createMany` (POST /v1/workspaces/{workspaceId}/templates), `delete_1` (DELETE /v1/workspaces/{workspaceId}/templates/{templateId}), `update` (PATCH /v1/workspaces/{workspaceId}/templates/{templateId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TemplateDtoImpl/properties/weekStart/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 200, `[].weekStart: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 200, `[].weekStart: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 200, `[].weekStart: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryDtoImplV1 description: allows null

- ID: `time-entry-dto-impl-v1-description-nullable`. Label: observed. Witness rows: 1053.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryDtoImplV1/properties/description/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries → 201, `description: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries → 201, `description: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries → 201, `description: null`, recorded 2026-12-13.
- Also reaches 3 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryDtoImplV1 projectId: allows null

- ID: `time-entry-dto-impl-v1-project-id-nullable`. Label: observed. Witness rows: 2707.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryDtoImplV1/properties/projectId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].projectId: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].projectId: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].projectId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryDtoImplV1 tagIds: allows null

- ID: `time-entry-dto-impl-v1-tag-ids-nullable`. Label: observed. Witness rows: 3328.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryDtoImplV1/properties/tagIds/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].tagIds: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].tagIds: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].tagIds: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryDtoImplV1 taskId: allows null

- ID: `time-entry-dto-impl-v1-task-id-nullable`. Label: observed. Witness rows: 4801.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryDtoImplV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].taskId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryDtoV1 description: allows null

- ID: `time-entry-dto-v1-description-nullable`. Label: observed. Witness rows: 237.
- Operations: `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryDtoV1/properties/description/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].description: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].description: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].description: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryDtoV1 projectId: allows null

- ID: `time-entry-dto-v1-project-id-nullable`. Label: observed. Witness rows: 238.
- Operations: `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryDtoV1/properties/projectId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].projectId: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].projectId: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].projectId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryDtoV1 taskId: allows null

- ID: `time-entry-dto-v1-task-id-nullable`. Label: observed. Witness rows: 477.
- Operations: `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryDtoV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].taskId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryId: widens the declared type

- ID: `time-entry-id-type`. Label: observed. Witness rows: 83.
- Operations: `updateInvoicedStatus` (PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryId/type`: `"object"` → `"string"`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced → 200, `timeEntryIds[]: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced → 200, `timeEntryIds[]: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced → 200, `timeEntryIds[]: <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryReportTotals: allows null

- ID: `time-entry-report-totals-nullable`. Label: observed. Witness rows: 38.
- Operations: `generateDetailedReport` (POST /v1/workspaces/{workspaceId}/reports/detailed), `generateSharedReportV1` (GET /v1/shared-reports/{id}), `generateSummaryReport` (POST /v1/workspaces/{workspaceId}/reports/summary), `generateWeeklyReport` (POST /v1/workspaces/{workspaceId}/reports/weekly).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryReportTotals/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/detailed → 200, `totals[]: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/detailed → 200, `totals[]: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/detailed → 200, `totals[]: null`, recorded 2026-12-13.
- Also reaches 2 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryWithRatesDtoV1 projectId: allows null

- ID: `time-entry-with-rates-dto-v1-project-id-nullable`. Label: observed. Witness rows: 3171.
- Operations: `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryWithRatesDtoV1/properties/projectId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].projectId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].projectId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].projectId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryWithRatesDtoV1 tagIds: allows null

- ID: `time-entry-with-rates-dto-v1-tag-ids-nullable`. Label: observed. Witness rows: 2346.
- Operations: `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryWithRatesDtoV1/properties/tagIds/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].tagIds: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].tagIds: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].tagIds: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeEntryWithRatesDtoV1 taskId: allows null

- ID: `time-entry-with-rates-dto-v1-task-id-nullable`. Label: observed. Witness rows: 4276.
- Operations: `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeEntryWithRatesDtoV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].taskId: null`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].taskId: null`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeIntervalDtoV1 duration: allows null

- ID: `time-interval-dto-v1-duration-nullable`. Label: observed. Witness rows: 3976.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeIntervalDtoV1/properties/duration/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 200, `[].timeInterval.duration: null`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 200, `[].timeInterval.duration: null`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/{id} → 200, `timeInterval.duration: null`, recorded 2026-12-13.
- Also reaches 7 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### TimeIntervalDtoV1 end: allows null

- ID: `time-interval-dto-v1-end-nullable`. Label: observed. Witness rows: 3976.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/TimeIntervalDtoV1/properties/end/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 200, `[].timeInterval.end: null`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 200, `[].timeInterval.end: null`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/{id} → 200, `timeInterval.end: null`, recorded 2026-12-13.
- Also reaches 7 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateApprovalStatus responses: declares the recorded reply statuses

- ID: `update-approval-status-responses-status`. Label: observed. Witness rows: 12.
- Operations: `updateApprovalStatus` (PATCH /v1/workspaces/{workspaceId}/approval-requests/{approvalRequestId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1{approvalRequestId}/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/{approvalRequestId} → 403, `status 403 (body not quoted)`, recorded undated.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/{approvalRequestId} → 403, `status 403 (body not quoted)`, recorded undated.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/{approvalRequestId} → 403, `status 403 (body not quoted)`, recorded undated.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateBalanceAssignment responses: declares the recorded reply statuses

- ID: `update-balance-assignment-responses-status`. Label: observed. Witness rows: 6.
- Operations: `updateBalanceAssignment` (PUT /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1assignment~1{balanceAssignmentId}~1user~1{userId}~1policy~1{policyId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateBalance responses: declares the recorded reply statuses

- ID: `update-balance-responses-status`. Label: observed. Witness rows: 7.
- Operations: `updateBalance` (PATCH /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1policy~1{policyId}/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1policy~1{policyId}/patch/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId} → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateCategory responses: declares the recorded reply statuses

- ID: `update-category-responses-status`. Label: observed. Witness rows: 183.
- Operations: `updateCategory` (PUT /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories~1{categoryId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/expenses/categories/{categoryId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/expenses/categories/{categoryId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/expenses/categories/{categoryId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateClient responses: declares the recorded reply statuses

- ID: `update-client-responses-status`. Label: observed. Witness rows: 232.
- Operations: `updateClient` (PUT /v1/workspaces/{workspaceId}/clients/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/clients/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/clients/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/clients/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### UpdateCustomFieldRequestV1 workspaceDefaultValue: not limited to an object

- ID: `update-custom-field-request-v1-workspace-default-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UpdateCustomFieldRequestV1/properties/workspaceDefaultValue/type`: `"object"` → absent.
- The document says at `/components/schemas/UpdateCustomFieldRequestV1/properties/workspaceDefaultValue/example`: `["Manila"]`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### UpdateCustomFieldRequest value: not limited to an object

- ID: `update-custom-field-request-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UpdateCustomFieldRequest/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UpdateCustomFieldRequest/properties/value/example`: `new value`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateEstimate responses: declares the recorded reply statuses

- ID: `update-estimate-responses-status`. Label: observed. Witness rows: 206.
- Operations: `updateEstimate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1estimate/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateExpenseCategoryStatus responses: declares the recorded reply statuses

- ID: `update-expense-category-status-responses-status`. Label: observed. Witness rows: 183.
- Operations: `updateExpenseCategoryStatus` (PATCH /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}/status).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories~1{categoryId}~1status/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}/status → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}/status → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}/status → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateExpense responses: declares the recorded reply statuses

- ID: `update-expense-responses-status`. Label: observed. Witness rows: 358.
- Operations: `updateExpense` (PUT /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateHoliday responses: declares the recorded reply statuses

- ID: `update-holiday-responses-status`. Label: observed. Witness rows: 156.
- Operations: `updateHoliday` (PUT /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/put/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/holidays/{holidayId} → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: PUT /v1/workspaces/{workspaceId}/holidays/{holidayId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/holidays/{holidayId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateInvoice responses: declares the recorded reply statuses

- ID: `update-invoice-responses-status`. Label: observed. Witness rows: 168.
- Operations: `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateInvoiceSettings responses: declares the recorded reply statuses

- ID: `update-invoice-settings-responses-status`. Label: observed. Witness rows: 3.
- Operations: `updateInvoiceSettings` (PUT /v1/workspaces/{workspaceId}/invoices/settings).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1settings/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/invoices/settings → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: PUT /v1/workspaces/{workspaceId}/invoices/settings → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Excerpt: PUT /v1/workspaces/{workspaceId}/invoices/settings → 403, `status 403 (body not quoted)`, recorded 2026-12-16.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateInvoicedStatus responses: declares the recorded reply statuses

- ID: `update-invoiced-status-responses-status`. Label: observed. Witness rows: 246.
- Operations: `updateInvoicedStatus` (PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1invoiced/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateIsProjectTemplate responses: declares the recorded reply statuses

- ID: `update-is-project-template-responses-status`. Label: observed. Witness rows: 7.
- Operations: `updateIsProjectTemplate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1template/patch/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1template/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template → 403, `status 403 (body not quoted)`, recorded 2026-12-14.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateMemberProfileWithAdditionalData responses: declares the recorded reply statuses

- ID: `update-member-profile-with-additional-data-responses-status`. Label: observed. Witness rows: 299.
- Operations: `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1member-profile~1{userId}/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/member-profile/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/member-profile/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/member-profile/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateMemberships responses: declares the recorded reply statuses

- ID: `update-memberships-responses-status`. Label: observed. Witness rows: 174.
- Operations: `updateMemberships` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1memberships/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1memberships/patch/responses/500`: absent → `{"description":"Recorded reply status 500. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### UpdatePolicyRequestV1 required: archived and hasExpiration are optional

- ID: `update-policy-request-v1-required`. Label: observed. Witness rows: 1.
- Operations: `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/UpdatePolicyRequestV1/required`: `["allowHalfDay","allowNegativeBalance","approve","archived","everyoneIncludingNew","hasExpiration","name"]` → `["allowHalfDay","allowNegativeBalance","approve","everyoneIncludingNew","name"]`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `(body): <required>`, recorded 2026-12-19.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updatePolicy responses: declares the recorded reply statuses

- ID: `update-policy-responses-status`. Label: observed. Witness rows: 168.
- Operations: `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/policies/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-19.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updatePolicyStatus responses: declares the recorded reply statuses

- ID: `update-policy-status-responses-status`. Label: observed. Witness rows: 167.
- Operations: `updatePolicyStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/patch/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateProject responses: declares the recorded reply statuses

- ID: `update-project-responses-status`. Label: observed. Witness rows: 236.
- Operations: `updateProject` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId} → 400, `status 400 (body not quoted)`, recorded 2026-12-14.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateSharedReportV1 responses: declares the recorded reply statuses

- ID: `update-shared-report-v1-responses-status`. Label: observed. Witness rows: 154.
- Operations: `updateSharedReportV1` (PUT /v1/workspaces/{workspaceId}/shared-reports/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1shared-reports~1{id}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/shared-reports/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/shared-reports/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/shared-reports/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateTag responses: declares the recorded reply statuses

- ID: `update-tag-responses-status`. Label: observed. Witness rows: 247.
- Operations: `updateTag` (PUT /v1/workspaces/{workspaceId}/tags/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/tags/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: PUT /v1/workspaces/{workspaceId}/tags/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-21.
- Excerpt: PUT /v1/workspaces/{workspaceId}/tags/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateTask responses: declares the recorded reply statuses

- ID: `update-task-responses-status`. Label: observed. Witness rows: 40.
- Operations: `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/put/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateTimeEntry responses: declares the recorded reply statuses

- ID: `update-time-entry-responses-status`. Label: observed. Witness rows: 397.
- Operations: `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/put/responses/404`: absent → `{"description":"Recorded reply status 404. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-entries/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-entries/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-entries/{id} → 400, `status 400 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateUserGroup responses: declares the recorded reply statuses

- ID: `update-user-group-responses-status`. Label: observed. Witness rows: 164.
- Operations: `updateUserGroup` (PUT /v1/workspaces/{workspaceId}/user-groups/{id}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{id}/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{id}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/user-groups/{id} → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user-groups/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user-groups/{id} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateUserStatus responses: declares the recorded reply statuses

- ID: `update-user-status-responses-status`. Label: observed. Witness rows: 14.
- Operations: `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}/put/responses/400`: absent → `{"description":"Recorded reply status 400. The recordings keep the status; they establish no body, cause or permission rule."}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/users/{userId} → 400, `status 400 (body not quoted)`, recorded undated.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId} → 403, `status 403 (body not quoted)`, recorded 2026-12-15.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### updateWebhook responses: declares the recorded reply statuses

- ID: `update-webhook-responses-status`. Label: observed. Witness rows: 144.
- Operations: `updateWebhook` (PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### UpsertUserCustomFieldRequestV1 value: not limited to an object

- ID: `upsert-user-custom-field-request-v1-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `upsertUserCustomFieldValue` (PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UpsertUserCustomFieldRequestV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UpsertUserCustomFieldRequestV1/properties/value/example`: `20231211-12345`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### UpsertUserCustomFieldRequest value: not limited to an object

- ID: `upsert-user-custom-field-request-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UpsertUserCustomFieldRequest/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UpsertUserCustomFieldRequest/properties/value/example`: `20231211-12345`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### upsertUserCustomFieldValue responses: declares the recorded reply statuses

- ID: `upsert-user-custom-field-value-responses-status`. Label: observed. Witness rows: 290.
- Operations: `upsertUserCustomFieldValue` (PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1custom-field~1{customFieldId}~1value/put/responses/403`: absent → `{"description":"Recorded reply status 403. The recordings keep the status; they establish no body, cause or permission rule."}`.
- Recorded context: API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value → 403, `status 403 (body not quoted)`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### UserCustomFieldValueDtoV1 value: not limited to an object

- ID: `user-custom-field-value-dto-v1-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users), `upsertUserCustomFieldValue` (PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UserCustomFieldValueDtoV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UserCustomFieldValueDtoV1/properties/value/example`: `20231211-12345`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### UserCustomFieldValueFullDtoV1 value: not limited to an object

- ID: `user-custom-field-value-full-dto-v1-value-any-value`. Label: documented. Witness rows: 0.
- Operations: `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UserCustomFieldValueFullDtoV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UserCustomFieldValueFullDtoV1/properties/value/example`: `Asian`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### VisibleZeroFieldsInvoice: a list of values

- ID: `visible-zero-fields-invoice-list`. Label: documented. Witness rows: 0.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `getInvoicesInfo` (POST /v1/workspaces/{workspaceId}/invoices/info), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: The schema's own example is a JSON array of the listed values, while the schema declares an object composed of one string. The list keeps every published value, including those added on 18 December.
- `/components/schemas/VisibleZeroFieldsInvoice/type`: `"object"` → `"array"`.
- `/components/schemas/VisibleZeroFieldsInvoice/items`: absent → `{"type":"string","enum":["TAX","TAX_2","DISCOUNT"]}`.
- `/components/schemas/VisibleZeroFieldsInvoice/oneOf/0`: `{"type":"string","enum":["TAX","TAX_2","DISCOUNT"]}` → absent.
- `/components/schemas/VisibleZeroFieldsInvoice/oneOf`: `[{"type":"string","enum":["TAX","TAX_2","DISCOUNT"]}]` → absent.
- The document says at `/components/schemas/VisibleZeroFieldsInvoice/example`: `["TAX","TAX_2","DISCOUNT"]`.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### WebhookEventTriggerSourceType: widens the declared type

- ID: `webhook-event-trigger-source-type-type`. Label: observed. Witness rows: 2700.
- Operations: `createWebhook` (POST /v1/workspaces/{workspaceId}/webhooks), `generateNewToken` (PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token), `getAddonWebhooks` (GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks), `getWebhook` (GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}), `getWebhooks` (GET /v1/workspaces/{workspaceId}/webhooks), `updateWebhook` (PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/WebhookEventTriggerSourceType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/WebhookEventTriggerSourceType/example`: `PROJECT_ID`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 201, `triggerSourceType: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 201, `triggerSourceType: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 201, `triggerSourceType: <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### WebhookEventType: widens the declared type

- ID: `webhook-event-type-type`. Label: observed. Witness rows: 2700.
- Operations: `createWebhook` (POST /v1/workspaces/{workspaceId}/webhooks), `generateNewToken` (PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token), `getAddonWebhooks` (GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks), `getWebhook` (GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}), `getWebhooks` (GET /v1/workspaces/{workspaceId}/webhooks), `updateWebhook` (PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/WebhookEventType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/WebhookEventType/example`: `NEW_PROJECT`.
- Recorded context: API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 201, `webhookEvent: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 201, `webhookEvent: <a value of another JSON type>`, recorded 2026-12-13.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 201, `webhookEvent: <a value of another JSON type>`, recorded 2026-12-13.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### WorkspaceSettingsDtoV1 adminOnlyPages: a list of page names

- ID: `workspace-settings-dto-v1-admin-only-pages-list`. Label: observed. Witness rows: 3602.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies hold a JSON array of page names where the schema declares one string with a scalar enum. The page names keep their published enum. Uniqueness and size limits are not part of this correction.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/type`: `"string"` → `"array"`.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/items`: absent → `{"type":"string","enum":["PROJECT","TEAM","REPORTS"]}`.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/items/enum`: absent → `["PROJECT","TEAM","REPORTS"]`.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/enum`: `["PROJECT","TEAM","REPORTS"]` → absent.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/default`: `""` → absent.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.adminOnlyPages: <a value outside the published enum>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.adminOnlyPages: <a value outside the published enum>`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.adminOnlyPages: <a value outside the published enum>`, recorded 2026-12-13.
- Also reaches 32 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### WorkspaceSettingsDtoV1 kioskAuthType: adds recorded values; allows null

- ID: `workspace-settings-dto-v1-kiosk-auth-type-enum-nullable`. Label: observed. Witness rows: 2316.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/kioskAuthType/enum/-`: `["PIN_4_DIGITS","PIN_6_DIGITS","QR_CODE"]` → `["PIN_4_DIGITS","PIN_6_DIGITS","QR_CODE",null]`.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/kioskAuthType/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.kioskAuthType: <a value outside the published enum>`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.kioskAuthType: <a value outside the published enum>`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.kioskAuthType: <a value outside the published enum>`, recorded 2026-12-14.
- Also reaches 20 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### WorkspaceSettingsDtoV1 lockTimeEntries: allows null

- ID: `workspace-settings-dto-v1-lock-time-entries-nullable`. Label: observed. Witness rows: 1784.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/lockTimeEntries/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.lockTimeEntries: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.lockTimeEntries: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.lockTimeEntries: null`, recorded 2026-12-13.
- Also reaches 5 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

### WorkspaceSettingsDtoV1 lockTimeZone: allows null

- ID: `workspace-settings-dto-v1-lock-time-zone-nullable`. Label: observed. Witness rows: 8.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/lockTimeZone/nullable`: absent → `true`.
- Recorded context: API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.lockTimeZone: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.lockTimeZone: null`, recorded 2026-12-13.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.lockTimeZone: null`, recorded 2026-12-13.
- Also reaches 10 operation uses of the same definition without their own witness; the change only loosens them.
- Check: Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.

## A. Local deviations the SDK keeps, not offered

- **AutomaticAccrualRequest timeUnit: the SDK keeps its local form** (`automatic-accrual-request-time-unit-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Create an isolated policy, then PUT the same accrual with unit omitted and with a unit distinct from the policy default. Compare read-back units and amounts.
- **CostRateRequest since format: the SDK keeps its local form** (`cost-rate-request-since-format-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: For an embedded task cost rate compare a valid UTC instant, an impossible date and a missing offset. Read back the task.
- **CostRateRequestV1 since format: the SDK keeps its local form** (`cost-rate-request-v1-since-format-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Set only the project cost rate date. Compare a valid UTC instant, an impossible date and a missing offset. Read the resulting effective date.
- **CreateExpenseV1Request required: the SDK keeps its local form** (`create-expense-v1-request-required-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: With project requirements disabled, compare a complete multipart expense with one omitting only file, one omitting only projectId and one omitting both. Read back created expenses.
- **CustomFieldDefaultValuesDtoV1 value nullable: the SDK keeps its local form** (`custom-field-default-values-dto-v1-value-nullable-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Read defaults from fresh workspace listings of text, number, checkbox and multiselect fields with and without overrides. Distinguish absent and null. Keep the documented arms separate.
- **CustomFieldFilterV1 value oneOf: the SDK keeps its local form** (`custom-field-filter-v1-value-one-of-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare matched and unmatched values by field type for each report. Number is documented. Test other arms without inferring a closed union.
- **CustomFieldRequestV1 required: the SDK keeps its local form** (`custom-field-request-v1-required-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare omitted, false and true on temporary definitions and inspect fresh workspace list results. This does not establish a server default.
- **CustomFieldType enum: the SDK keeps its local form** (`custom-field-type-enum-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Regenerate against a nested-only enum and verify the constant and its import in wrapper/internal/capability-entity.ts:5. Wire data cannot distinguish equivalent declarations.
- **DetailedFilterV1 sortColumn enum: the SDK keeps its local form** (`detailed-filter-v1-sort-column-enum-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare a listed column with a candidate outside the enum for each report kind. Verify sorting, rejection or ignored input before widening.
- **EntityCreationPermission oneOf: the SDK keeps its local form** (`entity-creation-permission-one-of-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Read settings with a named creator alongside an all-users setting. Capture each of the three property types, `value` and `creators`. Keep the documented string alternative.
- **generateSharedReportV1 responses 200 application/json: the SDK keeps its local form** (`generate-shared-report-v1-responses-200-application-json-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: For the same private report request JSON, CSV and PDF. Record status, Content-Type and actual format. PDF is a generator dependency only. No direct consumer required XLSX or removal of the wildcard.
- **getBalancesForUser parameters 3 type: the SDK keeps its local form** (`get-balances-for-user-parameters-3-type-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: For a test user assigned two policies, compare sizes 1, 2 and a nonnumeric value. Inspect actual page lengths and validation. Decimal digits on the URL cannot alone distinguish TS string and integer types.
- **getClients parameters 6 type: the SDK keeps its local form** (`get-clients-parameters-6-type-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List active and archived marked clients by the same search term, comparing omitted, true, false and invalid text. Capture the serialized value. A boolean and its text spelling can have identical wire bytes.
- **getCustomFieldsOfProject parameters 3 type: the SDK keeps its local form** (`get-custom-fields-of-project-parameters-3-type-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare scalar, repeated and comma-separated project filters on known field types. A singleton array serializing as one value cannot prove multi-value support or a closed enum.
- **getCustomFieldsOfProject parameters 5: the SDK keeps its local form** (`get-custom-fields-of-project-parameters-5-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Repeat the paging comparison on a single project with multiple associations. Detect ignored parameters by repeated IDs.
- **getHolidays parameters 3: the SDK keeps its local form** (`get-holidays-parameters-3-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: With at least two visible holidays compare page-size=1 and pageSize=1 on pages 1 and 2. Check lengths, distinct IDs and Last-Page.
- **getTimeEntries parameters 13 type: the SDK keeps its local form** (`get-time-entries-parameters-13-type-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: With a running and a completed entry compare omitted, true, false and invalid text on the same user. Check the returned IDs.
- **getUsersOfWorkspace parameters 11 type: the SDK keeps its local form** (`get-users-of-workspace-parameters-11-type-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare omitted, true and false on one manager account, retaining query and role-key presence. String `"true"` and a boolean serialize identically. Internal typing is distinguishable only in SDK tests.
- **HourlyRateRequest since format: the SDK keeps its local form** (`hourly-rate-request-since-format-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: For an embedded task and a membership rate separately compare an impossible date, a valid UTC instant and a missing offset. Read both back.
- **MemberProfileFullRequestV1 workingDays enum: the SDK keeps its local form** (`member-profile-full-request-v1-working-days-enum-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: On a disposable profile compare a two-day array and the documented serialized text, read the resulting days after each and restore. Preserve weekday constraints on members.
- **NegativeBalanceRequest amountValidForTimeUnit: the SDK keeps its local form** (`negative-balance-request-amount-valid-for-time-unit-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: On a test policy with a fixed negative allowance, compare omitted, false and true, with other settings fixed. Check response validation and resulting allowance. An absent echo is inconclusive.
- **NegativeBalanceRequest timeUnit: the SDK keeps its local form** (`negative-balance-request-time-unit-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: PUT a negative allowance with unit omitted, then with DAYS and HOURS on equivalent test policies. Check accepted units and read-back amount.
- **ofWorkspace parameters 5: the SDK keeps its local form** (`of-workspace-parameters-5-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: With at least two entries compare pages 1 and 2 at size 1 against the unpaged IDs and Last-Page. Verify any upper bound independently.
- **ProjectDtoImplV1 required: the SDK keeps its local form** (`project-dto-impl-v1-required-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Capture the complete creation response for a minimal named project and a fully populated one. Compare their keys with GET.
- **ProjectDtoImplV1 required: the SDK keeps its local form** (`project-dto-impl-v1-required-kept-2`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: On a marked project compare complete PUT responses before and after an archive toggle with a GET after each.
- **ProjectDtoV1 clientId: the SDK keeps its local form** (`project-dto-v1-client-id-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Read and list a project bound to a marked client alongside one with no client. Compare the ID with the parent, separately for each operation.
- **ProjectDtoV1 client: the SDK keeps its local form** (`project-dto-v1-client-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List linked and unlinked projects with hydration on and off. Check object, null or missing.
- **ProjectDtoV1 clientName: the SDK keeps its local form** (`project-dto-v1-client-name-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List linked and unlinked projects and compare the linked name with the fixture.
- **ProjectDtoV1 currency: the SDK keeps its local form** (`project-dto-v1-currency-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List projects with and without an explicit currency, keeping only field presence and kind.
- **ProjectDtoV1 customFields: the SDK keeps its local form** (`project-dto-v1-custom-fields-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List a project with a marked field with hydration on and off. Check array membership.
- **ProjectDtoV1 estimateReset: the SDK keeps its local form** (`project-dto-v1-estimate-reset-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List a project with monthly estimate reset enabled and one with it disabled. Compare keys and value kinds.
- **ProjectDtoV1 expenses: the SDK keeps its local form** (`project-dto-v1-expenses-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List a project with a marked expense under both hydration settings. Compare missing, empty and populated arrays.
- **ProjectDtoV1 favorite: the SDK keeps its local form** (`project-dto-v1-favorite-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List a marked favorite and a control as the same user and check for a boolean.
- **ProjectDtoV1 required: the SDK keeps its local form** (`project-dto-v1-required-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare key presence and nulls for marked active and archived projects with and without hydration across visible roles.
- **ProjectDtoV1 required: the SDK keeps its local form** (`project-dto-v1-required-kept-2`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare individual project GET replies under both hydration settings for active and archived projects. Check identity and each replacement field.
- **ProjectDtoV1 tasks: the SDK keeps its local form** (`project-dto-v1-tasks-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Read and list a project with one known active task with hydration on and off. Check the array and task ID.
- **SharedReportRequestV1 required: the SDK keeps its local form** (`shared-report-request-v1-required-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Omit type while supplying a valid filter and name. Compare response and stored type against an explicit SUMMARY control.
- **TaskDtoV1 active: the SDK keeps its local form** (`task-dto-v1-active-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List an ACTIVE and a DONE task. Record whether a separate active boolean exists and whether it tracks status.
- **TaskRequestV1 billable: the SDK keeps its local form** (`task-request-v1-billable-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Create a task whose explicit billable value differs from its parent and compare with an omitted-value control. Verify with GET.
- **TimeEntryDtoImplV1 approval fields: the SDK keeps them nullable** (`time-entry-dto-impl-v1-approval-nullable-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows approvalStatus, detailedApprovalStatus and currentApprovalLevel as null on create replies and currentApprovalLevel as null on update replies, where the 18 December schema declares a string enum and an integer; update replies carried UNSUBMITTED for both statuses while later reads of the same entry carried null. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Wanted probe: In the Trial corpus, create, update and read an unsubmitted, a pending and an approved entry with the recorder keeping the three approval fields; check null against the declared types.
- **TimeEntryWithRatesDtoV1 approvalRequestId: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-approval-request-id-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: GET and list entries before and after approval. Distinguish missing, null and the linked approval ID.
- **TimeEntryWithRatesDtoV1 approvalStatus: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-approval-status-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows approvalStatus on get and list replies, null on an entry never submitted, and absent with hydrated=true. The schema of these replies does not declare it. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Wanted probe: In the Trial corpus, read and list an unsubmitted, a pending and an approved entry with the recorder keeping approvalStatus; check presence, null and values, also with hydrated=true.
- **TimeEntryWithRatesDtoV1 currentApprovalLevel: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-current-approval-level-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows currentApprovalLevel on get and list replies, null on an entry never submitted, and absent with hydrated=true. The schema of these replies does not declare it. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Wanted probe: In the Trial corpus, read and list an unsubmitted, a pending and an approved entry with the recorder keeping currentApprovalLevel; check presence, null and values, also with hydrated=true.
- **TimeEntryWithRatesDtoV1 description nullable: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-description-nullable-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List entries created with omitted and empty descriptions. Check each JSON state. `wrapper/changes.ts:43` already widens the local feed type, so test whether this can remain a feed-only rule in 1.2.
- **TimeEntryWithRatesDtoV1 detailedApprovalStatus: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-detailed-approval-status-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows detailedApprovalStatus on get and list replies, null on an entry never submitted, and absent with hydrated=true. The schema of these replies does not declare it. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Wanted probe: In the Trial corpus, read and list an unsubmitted, a pending and an approved entry with the recorder keeping detailedApprovalStatus; check presence, null and values, also with hydrated=true.
- **TimeEntryWithRatesDtoV1 kiosk: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-kiosk-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List a kiosk entry and a manual control with hydration toggled. Check object, null or missing.
- **TimeEntryWithRatesDtoV1 project: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-project-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List and batch-read a project entry with hydration toggled. Check object versus ID-only result.
- **TimeEntryWithRatesDtoV1 tags: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-tags-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List and batch-read a tagged entry with hydration toggled and compare the nested tag IDs.
- **TimeEntryWithRatesDtoV1 task: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-task-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List and batch-read a task entry with hydration toggled and compare the nested task ID.
- **TimeEntryWithRatesDtoV1 user: the SDK keeps its local form** (`time-entry-with-rates-dto-v1-user-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List an entry with hydration toggled and compare the nested user ID with the path.
- **TimeIntervalDtoV1 offEnd: the SDK keeps its local form** (`time-interval-dto-v1-off-end-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare end offset presence and JSON kind on running and completed entries at a timezone boundary.
- **TimeIntervalDtoV1 offStart: the SDK keeps its local form** (`time-interval-dto-v1-off-start-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List an entry spanning a timezone offset change, checking the start offset key and JSON kind.
- **TimeIntervalDtoV1 zonedStart and zonedEnd: the SDK reads them as text** (`time-interval-dto-v1-zoned-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows timeInterval.zonedStart and zonedEnd on create, get, list and update replies as wall-clock text in the entry owner's timeZone without an offset (2026-12-19T13:19:00), which the declared date-time format rejects. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Wanted probe: In the Trial corpus, record entries of users in two time zones, one across a daylight-saving change, with the recorder keeping zonedStart, zonedEnd and timeZone; check the text form.
- **UpdateCustomFieldRequestV1 workspaceDefaultValue nullable: the SDK keeps its local form** (`update-custom-field-request-v1-workspace-default-value-nullable-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: On a disposable field with a nonempty default compare omitted, explicit null and unchanged value. Read back the value after each.
- **UpdateCustomFieldRequestV1 workspaceDefaultValue oneOf: the SDK keeps its local form** (`update-custom-field-request-v1-workspace-default-value-one-of-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: For an eligible field type compare an object default with the documented type, checking acceptance and later read-back. Do not infer that the alternatives are exhaustive.
- **UpdateInvoiceRequestV1 billFrom: the SDK keeps its local form** (`update-invoice-request-v1-bill-from-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: PUT one synthetic billFrom change on an unsent draft and compare GET with the unchanged control.
- **UpdateInvoiceRequestV1 clientAddress: the SDK keeps its local form** (`update-invoice-request-v1-client-address-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: PUT only a synthetic clientAddress change on an unsent draft and check the subsequent GET for the new value.
- **UpdateInvoiceRequestV1 visibleZeroFields type: the SDK keeps its local form** (`update-invoice-request-v1-visible-zero-fields-type-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare a scalar TAX, an array containing TAX and a two-entry array on equivalent drafts. Check field presence on GET.
- **UpdateProjectRequest costRateSet: the SDK keeps its local form** (`update-project-request-cost-rate-set-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare omission, true and false with identical explicit cost rates. Re-read both the rate and effective date.
- **UpdateProjectRequest hourlyRateSet: the SDK keeps its local form** (`update-project-request-hourly-rate-set-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare omission, true and false with identical explicit hourly rates. Re-read both the rate and effective date.
- **UpdateSharedReportRequestV1 filter: the SDK keeps its local form** (`update-shared-report-request-v1-filter-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Change only the date range of a private report and inspect the rendered interval on a fresh read. Compare a name-only control.
- **uploadImage requestBody required: the SDK keeps its local form** (`upload-image-request-body-required-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Compare POST without a body, empty multipart and a tiny valid image. Check which cases reach image creation. Separately check that the exact MCP tool rejects missing body before dispatch.
- **UserDtoV1 required: the SDK keeps its local form** (`user-dto-v1-required-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List accounts including limited and inactive members with different visibility. Retain each key separately and check ID type.
- **UserDtoV1 required: the SDK keeps its local form** (`user-dto-v1-required-kept-2`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: Read the current user under each authorized credential class with alternate memberships settings and check the ID key separately.
- **UserDtoV1 roles: the SDK keeps its local form** (`user-dto-v1-roles-kept`). No recording or Clockify document decides this difference, and an SDK caller depends on it. Wanted probe: List a workspace with a known manager with include-roles on and off. Retain the role container and item types. No dependency established for the three other operations using this DTO.

## B. Earlier corrections Clockify has since made

None. No difference measured against the 29 November capture was resolved by the 2026-12-18 capture.

## C. Prose that disagrees with the schemas, outside OpenAPI

- **The pagination guide names pageSize; operations declare page-size** (`pagination-page-size-spelling`). The introduction's pagination section tells callers to send pageSize, while the list operations declare the query parameter page-size. Only one spelling can be the wire name; no recording in this corpus sends pageSize.
  - At `/info/description`: `When an endpoint accepts the 'page' and 'pageSize' query parameters`
  - At `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/2/name`: `page-size`
- **Time entry approvalStatus lists values its own prose says are grouped away** (`time-entry-approval-status-values`). The 18 December addition describes approvalStatus as grouping rejected and withdrawn statuses under UNSUBMITTED, yet its enum lists REJECTED, WITHDRAWN_APPROVAL and WITHDRAWN_SUBMISSION, repeats PENDING, APPROVED and UNSUBMITTED, and defaults to an empty string outside the enum. No Trial recording retains this field; a developer workspace recording (spec/evidence/drift/time-entry-approval-fields-2026-12-19.json) shows null on create and reads and UNSUBMITTED on update replies, so it does not settle which statuses are grouped.
  - At `/components/schemas/TimeEntryDtoImplV1/properties/approvalStatus/description`: `Rejected and withdrawn statuses are grouped as UNSUBMITTED.`
  - At `/components/schemas/TimeEntryDtoImplV1/properties/approvalStatus/enum`: `["PENDING","APPROVED","UNSUBMITTED","REJECTED","WITHDRAWN_APPROVAL","WITHDRAWN_SUBMISSION","PENDING","APPROVED","UNSUBMITTED"]`

## D. Regularities seen, not offered

Each held in every retained reply of the stated scan. Recordings cannot show that Clockify never sends another form.

- **AccountStatus enum: held in every retained reply** (`account-status-enum-regularity`). `/components/schemas/AccountStatus/enum`: absent → `["ACTIVE","DELETED","LIMITED","LIMITED_DELETED","NOT_REGISTERED","PENDING_EMAIL_VERIFICATION"]`. Scan: 222 rows over 3 operation uses; API key, Trial plan, global region (the original recording context).
- **AssignmentCreateRequestV1 end format: held in every retained reply** (`assignment-create-request-v1-end-format-regularity`). `/components/schemas/AssignmentCreateRequestV1/properties/end/format`: absent → `"date-time"`. Scan: 219 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **AssignmentCreateRequestV1 start format: held in every retained reply** (`assignment-create-request-v1-start-format-regularity`). `/components/schemas/AssignmentCreateRequestV1/properties/start/format`: absent → `"date-time"`. Scan: 219 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **AssignmentUpdateRequestV1 end format: held in every retained reply** (`assignment-update-request-v1-end-format-regularity`). `/components/schemas/AssignmentUpdateRequestV1/properties/end/format`: absent → `"date-time"`. Scan: 47 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **AssignmentUpdateRequestV1 start format: held in every retained reply** (`assignment-update-request-v1-start-format-regularity`). `/components/schemas/AssignmentUpdateRequestV1/properties/start/format`: absent → `"date-time"`. Scan: 47 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **ChangeInvoiceStatusRequestV1 required: held in every retained reply** (`change-invoice-status-request-v1-required-regularity`). `/components/schemas/ChangeInvoiceStatusRequestV1/required`: absent → `["invoiceStatus"]`. Scan: 52 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **ChangePolicyStatusRequestV1 status enum: held in every retained reply** (`change-policy-status-request-v1-status-enum-regularity`). `/components/schemas/ChangePolicyStatusRequestV1/properties/status/enum`: `["ACTIVE","ALL","ARCHIVED"]` → `["ACTIVE","ARCHIVED"]`. Scan: 241 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **ClientDtoV1 required: held in every retained reply** (`client-dto-v1-required-regularity`). `/components/schemas/ClientDtoV1/required`: absent → `["archived","id","name","workspaceId"]`. Scan: 1379 rows over 2 operation uses; API key, Trial plan, global region (the original recording context).
- **ClientWithCurrencyDtoV1 required: held in every retained reply** (`client-with-currency-dto-v1-required-regularity`). `/components/schemas/ClientWithCurrencyDtoV1/required`: absent → `["archived","id","name","workspaceId"]`. Scan: 1568 rows over 3 operation uses; API key, Trial plan, global region (the original recording context).
- **CopyAssignmentRequestV1 required: held in every retained reply** (`copy-assignment-request-v1-required-regularity`). `/components/schemas/CopyAssignmentRequestV1/required`: `["userId"]` → `["seriesUpdateOption","userId"]`. Scan: 47 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **CostRateRequestV1 since format: held in every retained reply** (`cost-rate-request-v1-since-format-regularity`). `/components/schemas/CostRateRequestV1/properties/since/format`: absent → `"date-time"`. Scan: 6 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **CreateClientRequestV1 required: held in every retained reply** (`create-client-request-v1-required-regularity`). `/components/schemas/CreateClientRequestV1/required`: absent → `["name"]`. Scan: 654 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **createExpense requestBody required: held in every retained reply** (`create-expense-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1expenses/post/requestBody/required`: `false` → `true`. Scan: 536 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **CreateInvoicePaymentRequest required: held in every retained reply** (`create-invoice-payment-request-required-regularity`). `/components/schemas/CreateInvoicePaymentRequest/required`: absent → `["amount"]`. Scan: 4 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **CreateTimeEntryRequest start minLength: held in every retained reply** (`create-time-entry-request-start-min-length-regularity`). `/components/schemas/CreateTimeEntryRequest/properties/start/minLength`: absent → `1`. Scan: 10430 rows over 2 operation uses; API key, Trial plan, global region (the original recording context).
- **CustomFieldDtoV1 entityType enum: held in every retained reply** (`custom-field-dto-v1-entity-type-enum-regularity`). `/components/schemas/CustomFieldDtoV1/properties/entityType/enum`: absent → `["TIMEENTRY","USER"]`. Scan: 4564 rows over 5 operation uses; API key, Trial plan, global region (the original recording context).
- **CustomFieldDtoV1 status enum: held in every retained reply** (`custom-field-dto-v1-status-enum-regularity`). `/components/schemas/CustomFieldDtoV1/properties/status/enum`: absent → `["INACTIVE","INVISIBLE","VISIBLE"]`. Scan: 4564 rows over 5 operation uses; API key, Trial plan, global region (the original recording context).
- **CustomFieldDtoV1 type enum: held in every retained reply** (`custom-field-dto-v1-type-enum-regularity`). `/components/schemas/CustomFieldDtoV1/properties/type/enum`: absent → `["CHECKBOX","DROPDOWN_MULTIPLE","DROPDOWN_SINGLE","LINK","NUMBER","TXT"]`. Scan: 4564 rows over 5 operation uses; API key, Trial plan, global region (the original recording context).
- **CustomFieldProjectDefaultValuesRequest defaultValue oneOf: held in every retained reply** (`custom-field-project-default-values-request-default-value-one-of-regularity`). `/components/schemas/CustomFieldProjectDefaultValuesRequest/properties/defaultValue/oneOf`: absent → `[{"format":"double","type":"number"},{"items":{"type":"string"},"type":"array"},{"type":"boolean"},{"type":"object"},{"type":"string"}]`. Scan: 452 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **ExpenseCategoryArchiveV1Request required: held in every retained reply** (`expense-category-archive-v1-request-required-regularity`). `/components/schemas/ExpenseCategoryArchiveV1Request/required`: absent → `["archived"]`. Scan: 360 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **findPoliciesForWorkspace parameters 1 maxLength: held in every retained reply** (`find-policies-for-workspace-parameters-1-max-length-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies/get/parameters/1/schema/maxLength`: absent → `1000`. Scan: 42 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **generateAttendanceReport requestBody required: held in every retained reply** (`generate-attendance-report-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1attendance/post/requestBody/required`: `false` → `true`. Scan: 264 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **generateDetailedReport requestBody required: held in every retained reply** (`generate-detailed-report-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1detailed/post/requestBody/required`: `false` → `true`. Scan: 1933 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **generateSummaryReport requestBody required: held in every retained reply** (`generate-summary-report-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1summary/post/requestBody/required`: `false` → `true`. Scan: 1945 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **generateWeeklyReport requestBody required: held in every retained reply** (`generate-weekly-report-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1weekly/post/requestBody/required`: `false` → `true`. Scan: 1920 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getAllAssignments parameters 2 format: held in every retained reply** (`get-all-assignments-parameters-2-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1all/get/parameters/2/schema/format`: absent → `"date-time"`. Scan: 2095 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getAllAssignments parameters 3 format: held in every retained reply** (`get-all-assignments-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1all/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 2095 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getBalancesForUser parameters 3 format: held in every retained reply** (`get-balances-for-user-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1user~1{userId}/get/parameters/3/schema/format`: absent → `"int32"`. Scan: 370 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getCreatedEntityInfo parameters 1 items enum: held in every retained reply** (`get-created-entity-info-parameters-1-items-enum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1created/get/parameters/1/schema/items/enum`: absent → `["APPROVAL_REQUESTS","BALANCE","CLIENTS","CUSTOM_FIELDS","HOLIDAYS","INVOICES","PROJECTS","PTO_POLICY","SCHEDULED_ASSIGNMENT","TAGS","TASKS","TIME_ENTRY","TIME_ENTRY_CUSTOM_FIELD_VALUE","TIME_ENTRY_RATE","TIME_OFF_REQUEST","USER","USER_GROUPS"]`. Scan: 104 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getCustomFieldsOfProject parameters 3 items: held in every retained reply** (`get-custom-fields-of-project-parameters-3-items-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields/get/parameters/3/schema/items`: absent → `{"enum":["TIMEENTRY","USER"],"type":"string"}`. Scan: 1668 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getDeletedEntityInfo parameters 1 items enum: held in every retained reply** (`get-deleted-entity-info-parameters-1-items-enum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1deleted/get/parameters/1/schema/items/enum`: absent → `["APPROVAL_REQUESTS","BALANCE","CLIENTS","CUSTOM_FIELDS","HOLIDAYS","INVOICES","PROJECTS","PTO_POLICY","SCHEDULED_ASSIGNMENT","TAGS","TASKS","TIME_ENTRY","TIME_ENTRY_CUSTOM_FIELD_VALUE","TIME_ENTRY_RATE","TIME_OFF_REQUEST","USER","USER_GROUPS"]`. Scan: 105 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getHolidaysInPeriod parameters 2 format: held in every retained reply** (`get-holidays-in-period-parameters-2-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1in-period/get/parameters/2/schema/format`: absent → `"date-time"`. Scan: 530 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getHolidaysInPeriod parameters 3 format: held in every retained reply** (`get-holidays-in-period-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1in-period/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 530 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getProjectTotalsForSingleProject parameters 2 format: held in every retained reply** (`get-project-totals-for-single-project-parameters-2-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals~1{projectId}/get/parameters/2/schema/format`: absent → `"date-time"`. Scan: 380 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getProjectTotalsForSingleProject parameters 3 format: held in every retained reply** (`get-project-totals-for-single-project-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals~1{projectId}/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 380 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getProjectTotals parameters 2 format: held in every retained reply** (`get-project-totals-parameters-2-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals/get/parameters/2/schema/format`: absent → `"date-time"`. Scan: 122 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getProjectTotals parameters 3 format: held in every retained reply** (`get-project-totals-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 122 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getSharedReportsV1 parameters 1 minimum: held in every retained reply** (`get-shared-reports-v1-parameters-1-minimum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1shared-reports/get/parameters/1/schema/minimum`: absent → `1`. Scan: 1259 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getTimeEntries parameters 11 minimum: held in every retained reply** (`get-time-entries-parameters-11-minimum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/parameters/11/schema/minimum`: absent → `1`. Scan: 39 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getTimeEntries parameters 3 format: held in every retained reply** (`get-time-entries-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 41 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getTimeEntries parameters 4 format: held in every retained reply** (`get-time-entries-parameters-4-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/parameters/4/schema/format`: absent → `"date-time"`. Scan: 41 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getUpdatedEntityInfo parameters 1 items enum: held in every retained reply** (`get-updated-entity-info-parameters-1-items-enum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1updated/get/parameters/1/schema/items/enum`: absent → `["APPROVAL_REQUESTS","BALANCE","CLIENTS","CUSTOM_FIELDS","HOLIDAYS","INVOICES","PROJECTS","PTO_POLICY","SCHEDULED_ASSIGNMENT","TAGS","TASKS","TIME_ENTRY","TIME_ENTRY_CUSTOM_FIELD_VALUE","TIME_ENTRY_RATE","TIME_OFF_REQUEST","USER","USER_GROUPS"]`. Scan: 104 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getUserTotalsForSingleUser parameters 4 format: held in every retained reply** (`get-user-totals-for-single-user-parameters-4-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1users~1{userId}~1totals/get/parameters/4/schema/format`: absent → `"date-time"`. Scan: 379 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **getUserTotalsForSingleUser parameters 5 format: held in every retained reply** (`get-user-totals-for-single-user-parameters-5-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1users~1{userId}~1totals/get/parameters/5/schema/format`: absent → `"date-time"`. Scan: 379 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **HourlyRateRequestV1 since format: held in every retained reply** (`hourly-rate-request-v1-since-format-regularity`). `/components/schemas/HourlyRateRequestV1/properties/since/format`: absent → `"date-time"`. Scan: 18 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **ofWorkspace parameters 3 items: held in every retained reply** (`of-workspace-parameters-3-items-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/schema/items`: absent → `{"enum":["TIMEENTRY","USER"],"type":"string"}`. Scan: 3291 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **PatchProjectTemplateRequest required: held in every retained reply** (`patch-project-template-request-required-regularity`). `/components/schemas/PatchProjectTemplateRequest/required`: absent → `["isTemplate"]`. Scan: 467 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **PublishAssignmentsRequestV1 end format: held in every retained reply** (`publish-assignments-request-v1-end-format-regularity`). `/components/schemas/PublishAssignmentsRequestV1/properties/end/format`: absent → `"date-time"`. Scan: 46 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **PublishAssignmentsRequestV1 start format: held in every retained reply** (`publish-assignments-request-v1-start-format-regularity`). `/components/schemas/PublishAssignmentsRequestV1/properties/start/format`: absent → `"date-time"`. Scan: 46 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **RecurringAssignmentRequestV1 required: held in every retained reply** (`recurring-assignment-request-v1-required-regularity`). `/components/schemas/RecurringAssignmentRequestV1/required`: absent → `["repeat","weeks"]`. Scan: 47 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **RecurringAssignmentRequestV1 weeks maximum: held in every retained reply** (`recurring-assignment-request-v1-weeks-maximum-regularity`). `/components/schemas/RecurringAssignmentRequestV1/properties/weeks/maximum`: absent → `99`. Scan: 47 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **RecurringAssignmentRequestV1 weeks minimum: held in every retained reply** (`recurring-assignment-request-v1-weeks-minimum-regularity`). `/components/schemas/RecurringAssignmentRequestV1/properties/weeks/minimum`: absent → `1`. Scan: 47 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **StatusTimeOffRequestV1Request required: held in every retained reply** (`status-time-off-request-v1-request-required-regularity`). `/components/schemas/StatusTimeOffRequestV1Request/required`: absent → `["status"]`. Scan: 54 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **SummaryFilterV1 groups items enum: held in every retained reply** (`summary-filter-v1-groups-items-enum-regularity`). `/components/schemas/SummaryFilterV1/properties/groups/items/enum`: absent → `["CLIENT","DATE","MONTH","PROJECT","TAG","TASK","TIMEENTRY","USER","WEEK"]`. Scan: 1945 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **SummaryFilterV1 groups maxItems: held in every retained reply** (`summary-filter-v1-groups-max-items-regularity`). `/components/schemas/SummaryFilterV1/properties/groups/maxItems`: absent → `3`. Scan: 1945 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **SummaryFilterV1 groups minItems: held in every retained reply** (`summary-filter-v1-groups-min-items-regularity`). `/components/schemas/SummaryFilterV1/properties/groups/minItems`: absent → `1`. Scan: 1945 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **SummaryFilterV1 groups uniqueItems: held in every retained reply** (`summary-filter-v1-groups-unique-items-regularity`). `/components/schemas/SummaryFilterV1/properties/groups/uniqueItems`: absent → `true`. Scan: 1945 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **SummaryFilterV1 required: held in every retained reply** (`summary-filter-v1-required-regularity`). `/components/schemas/SummaryFilterV1/required`: absent → `["groups"]`. Scan: 1945 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **TagDtoV1 required: held in every retained reply** (`tag-dto-v1-required-regularity`). `/components/schemas/TagDtoV1/required`: absent → `["archived","id","name","workspaceId"]`. Scan: 2251 rows over 5 operation uses; API key, Trial plan, global region (the original recording context).
- **TagRequest required: held in every retained reply** (`tag-request-required-regularity`). `/components/schemas/TagRequest/required`: absent → `["name"]`. Scan: 900 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **TaskDtoV1 required: held in every retained reply** (`task-dto-v1-required-regularity`). `/components/schemas/TaskDtoV1/required`: absent → `["billable","id","name","projectId","status"]`. Scan: 2089 rows over 7 operation uses; API key, Trial plan, global region (the original recording context).
- **TaskStatus enum: held in every retained reply** (`task-status-enum-regularity`). `/components/schemas/TaskStatus/enum`: absent → `["ACTIVE","ALL","DONE"]`. Scan: 2089 rows over 7 operation uses; API key, Trial plan, global region (the original recording context).
- **TimeEntryDtoImplV1 required: held in every retained reply** (`time-entry-dto-impl-v1-required-regularity`). `/components/schemas/TimeEntryDtoImplV1/required`: absent → `["billable","description","id","isLocked","timeInterval","type","userId","workspaceId"]`. Scan: 3089 rows over 2 operation uses; API key, Trial plan, global region (the original recording context).
- **TimeEntryDtoImplV1 type enum: held in every retained reply** (`time-entry-dto-impl-v1-type-enum-regularity`). `/components/schemas/TimeEntryDtoImplV1/properties/type/enum`: `["BREAK","HOLIDAY","REGULAR","TIME_OFF"]` → `["BREAK","HOLIDAY","OVERTIME","REGULAR","TIMEOFF"]`. Scan: 3089 rows over 2 operation uses; API key, Trial plan, global region (the original recording context).
- **TimeEntryWithRatesDtoV1 required: held in every retained reply** (`time-entry-with-rates-dto-v1-required-regularity`). `/components/schemas/TimeEntryWithRatesDtoV1/required`: absent → `["billable","description","id","isLocked","timeInterval","type","userId","workspaceId"]`. Scan: 6849 rows over 2 operation uses; API key, Trial plan, global region (the original recording context).
- **TimeEntryWithRatesDtoV1 type enum: held in every retained reply** (`time-entry-with-rates-dto-v1-type-enum-regularity`). `/components/schemas/TimeEntryWithRatesDtoV1/properties/type/enum`: `["BREAK","HOLIDAY","REGULAR","TIME_OFF"]` → `["BREAK","HOLIDAY","OVERTIME","REGULAR","TIMEOFF"]`. Scan: 6849 rows over 2 operation uses; API key, Trial plan, global region (the original recording context).
- **TimeIntervalDtoV1 required: held in every retained reply** (`time-interval-dto-v1-required-regularity`). `/components/schemas/TimeIntervalDtoV1/required`: absent → `["start"]`. Scan: 9938 rows over 4 operation uses; API key, Trial plan, global region (the original recording context).
- **UpdateClientRequestV1 allOf: held in every retained reply** (`update-client-request-v1-all-of-regularity`). `/components/schemas/UpdateClientRequestV1/allOf`: absent → `[{"properties":{"address":{"type":"string"},"email":{"format":"email","type":"string"},"name":{"type":"string"},"note":{"type":"string"}},"required":["name"],"type":"object"},{"properties":{"archived":{"default":false,"type":"boolean"},"ccEmails":{"items":{"format":"email","type":"string"},"maxItems":3,"type":"array"},"currencyId":{"type":"string"}},"type":"object"}]`. Scan: 727 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **UpdateCustomFieldRequest sourceType enum: held in every retained reply** (`update-custom-field-request-source-type-enum-regularity`). `/components/schemas/UpdateCustomFieldRequest/properties/sourceType/enum`: `["PROJECT","TIMEENTRY","WORKSPACE"]` → `["PROJECT","WORKSPACE"]`. Scan: 148 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **UpdateCustomFieldRequestV1 required: held in every retained reply** (`update-custom-field-request-v1-required-regularity`). `/components/schemas/UpdateCustomFieldRequestV1/required`: `["name"]` → `["name","type"]`. Scan: 89 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **updateExpense requestBody required: held in every retained reply** (`update-expense-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/put/requestBody/required`: `false` → `true`. Scan: 115 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **UpdatePolicyRequestV1 required: held in every retained reply** (`update-policy-request-v1-required-regularity`). `/components/schemas/UpdatePolicyRequestV1/required`: `["allowHalfDay","allowNegativeBalance","approve","archived","everyoneIncludingNew","hasExpiration","name"]` → `["allowHalfDay","allowNegativeBalance","approve","everyoneIncludingNew","name","userGroups","users"]`. Scan: 54 rows over 1 operation uses; API key, Trial plan (the original recording context) and Enterprise plan (the developer workspace), global region.
- **UpdatePolicyRequestV1 toilSyncMethod enum: held in every retained reply** (`update-policy-request-v1-toil-sync-method-enum-regularity`). `/components/schemas/UpdatePolicyRequestV1/properties/toilSyncMethod/enum`: absent → `["ADD_NEW_USERS","IGNORE_NEW_USERS","REMOVE_USERS"]`. Scan: 53 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **UpdateTimeEntryBulkRequest required: held in every retained reply** (`update-time-entry-bulk-request-required-regularity`). `/components/schemas/UpdateTimeEntryBulkRequest/required`: `["id"]` → `["end","id","start"]`. Scan: 977 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **UpdateTimeEntryRequest allOf: held in every retained reply** (`update-time-entry-request-all-of-regularity`). `/components/schemas/UpdateTimeEntryRequest/allOf`: absent → (value of 543 bytes, SHA-256 bd0f39da4e39…). Scan: 1408 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **UpdateUserGroupRequest required: held in every retained reply** (`update-user-group-request-required-regularity`). `/components/schemas/UpdateUserGroupRequest/required`: absent → `["name"]`. Scan: 54 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **UserGroupRequest required: held in every retained reply** (`user-group-request-required-regularity`). `/components/schemas/UserGroupRequest/required`: absent → `["name"]`. Scan: 407 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **WebhookEventTriggerSourceType enum: held in every retained reply** (`webhook-event-trigger-source-type-enum-regularity`). `/components/schemas/WebhookEventTriggerSourceType/enum`: absent → `["ASSIGNMENT_ID","EXPENSE_ID","PROJECT_ID","TAG_ID","TASK_ID","USER_ID","WORKSPACE_ID"]`. Scan: 2645 rows over 4 operation uses; API key, Trial plan, global region (the original recording context).
- **WebhookEventType enum: held in every retained reply** (`webhook-event-type-enum-regularity`). `/components/schemas/WebhookEventType/enum`: absent → `["APPROVAL_REQUEST_STATUS_UPDATED","ASSIGNMENT_CREATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED","ASSIGNMENT_UPDATED","BALANCE_UPDATED","BILLABLE_RATE_UPDATED","CLIENT_DELETED","CLIENT_UPDATED","COST_RATE_UPDATED","EXPENSE_CREATED","EXPENSE_DELETED","EXPENSE_RESTORED","EXPENSE_UPDATED","INVOICE_UPDATED","LIMITED_USERS_ADDED_TO_WORKSPACE","NEW_APPROVAL_REQUEST","NEW_CLIENT","NEW_INVOICE","NEW_PROJECT","NEW_TAG","NEW_TASK","NEW_TIMER_STARTED","NEW_TIME_ENTRY","PROJECT_DELETED","PROJECT_UPDATED","TAG_DELETED","TAG_UPDATED","TASK_DELETED","TASK_UPDATED","TIMER_STOPPED","TIME_ENTRY_DELETED","TIME_ENTRY_RESTORED","TIME_ENTRY_SPLIT","TIME_ENTRY_UPDATED","TIME_OFF_REQUESTED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_STARTED","TIME_OFF_REQUEST_UPDATED","TIME_OFF_REQUEST_WITHDRAWN","USERS_INVITED_TO_WORKSPACE","USER_ACTIVATED_ON_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_EMAIL_CHANGED","USER_GROUP_CREATED","USER_GROUP_DELETED","USER_GROUP_UPDATED","USER_JOINED_WORKSPACE","USER_UPDATED"]`. Scan: 1725 rows over 4 operation uses; API key, Trial plan, global region (the original recording context).
- **WeeklyFilterV1 group enum: held in every retained reply** (`weekly-filter-v1-group-enum-regularity`). `/components/schemas/WeeklyFilterV1/properties/group/enum`: absent → `["PROJECT","USER"]`. Scan: 1920 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **WeeklyFilterV1 required: held in every retained reply** (`weekly-filter-v1-required-regularity`). `/components/schemas/WeeklyFilterV1/required`: absent → `["group","subgroup"]`. Scan: 1920 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **WeeklyFilterV1 subgroup enum: held in every retained reply** (`weekly-filter-v1-subgroup-enum-regularity`). `/components/schemas/WeeklyFilterV1/properties/subgroup/enum`: absent → `["TIME"]`. Scan: 1920 rows over 1 operation uses; API key, Trial plan, global region (the original recording context).
- **WorkspaceSettingsDtoV1 adminOnlyPages items: held in every retained reply** (`workspace-settings-dto-v1-admin-only-pages-items-regularity`). `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/items`: absent → `{"enum":["PROJECT","REPORTS","TEAM"],"type":"string"}`. Scan: 138 rows over 5 operation uses; API key, Trial plan, global region (the original recording context).
- **WorkspaceSettingsDtoV1 adminOnlyPages uniqueItems: held in every retained reply** (`workspace-settings-dto-v1-admin-only-pages-unique-items-regularity`). `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/uniqueItems`: absent → `true`. Scan: 1792 rows over 6 operation uses; API key, Trial plan, global region (the original recording context).
