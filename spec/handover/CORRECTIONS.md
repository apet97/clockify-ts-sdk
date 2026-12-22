# Proposed corrections to the Clockify OpenAPI document

Generated from the Clockify SDK's reviewed corrections. Do not edit by hand: change `spec/model/corrections.json` and regenerate.

Document: https://docs.clockify.me/openapi.json, captured 2026-12-18, 1328545 bytes, SHA-256 `e39ef34bf9f6a89946b4b111762f330447936de964d6574691c8e4b509c23d02`.

## Counts

| Item | Count |
| --- | ---: |
| Corrections offered | 234 |
| Observed in recordings | 209 |
| Documented by Clockify's own text | 25 |
| JSON Patch operations | 576 |
| Official operations changed | 169 |
| Local deviations not offered | 65 |
| Upstream resolutions | 0 |
| Prose inconsistencies | 2 |
| Regularities, not offered | 82 |

Reserved recordings, aggregate only: 64 held-out and 0 other facet checks still contradict the proposal. They are reported, not used to write corrections.

## Limits of this evidence

1. Recordings can loosen the official schema but cannot tighten it. The 82 regularities in list D are narrower forms that held in every retained reply, and none is a correction.
2. Of the 148983 citable rows, 115170 are the original Trial elevation corpus (one API key, Trial workspace, global region), and 2880 come from developer-workspace sessions (one API key, Enterprise workspace, global region). The other 30933 are historical status-only, interrupted and timing rows from the Trial setup. Supplemental add-on scope recordings are not cited here. The corrections also cite 2 rows of live recordings from the developer workspace, which these counts leave out.
3. The recorder keeps a fixed list of field names from the earlier SDK spec. These recordings cannot show a field that is not on the list.
4. The SDK's own client built the recorded requests. They show what Clockify accepted (119460 accepted requests), not what else it accepts or refuses. So the recording check is strong for replies and weak for requests.
5. No REST recording of the original corpus keeps an error message, so no correction here rests on one. The supplemental add-on scope recordings do keep message templates.
6. 21988 of 119460 successful replies in the citable rows store no body. They show a status and nothing else.
7. The SDK's earlier corrected file differed from the official document on 174 of 175 routes (parameter sets 168, response sets 159, request bodies 96, security 8; groups overlap). Nothing is offered because that file had it.
8. The official document changes. The 2026-12-18 capture changed the resolved responses of 23 operations and 5 schemas against the 2026-11-29 capture. Every correction tests the exact 2026-12-18 bytes (SHA-256 e39ef34bf9f6a89946b4b111762f330447936de964d6574691c8e4b509c23d02) and fails by itself when that text changes.

## How to apply

`clockify.proposed.openapi.json` is the captured document with every correction applied, in Clockify's own names. `corrections.json` holds the same decisions and the complete patch in application order. The patch of each entry starts with `test` operations that state what the document says today. So it fails by itself if that text has changed.

To check an entry:

1. Apply its patch to the capture with any RFC 6902 tool. Every `test` operation must hold.
2. Validate the cited reply field against the result.

## How to read an entry

- An entry with no "Why" line has the usual reason: Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.
- An observed entry with no context line was recorded with an API key on a Trial workspace in the global region.
- "Declared (status only)" adds a response whose whole content is the description `Recorded reply status <status>. The recordings keep the status; they establish no body, cause or permission rule.`
- An excerpt never quotes a reply body.

## Corrections

### AccountStatus: widens the declared type

- ID: `account-status-type`, observed, witness rows: 223.
- Operations: `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users).
- `/components/schemas/AccountStatus/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/AccountStatus/example`: `ACTIVE`.
- Excerpt: POST /v1/workspaces/{workspaceId}/users/info → 200, `[].status: <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### addInvoiceItem responses: declares the recorded reply statuses

- ID: `add-invoice-item-responses-status`, observed, witness rows: 171.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1items/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items → 403, recorded 2026-12-13 (3 rows).

### addUser responses: declares the recorded reply statuses

- ID: `add-user-responses-status`, observed, witness rows: 6.
- Operations: `addUser` (POST /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{userGroupId}~1users/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users → 403, recorded 2026-12-16 (3 rows).

### addUsersCostRate responses: declares the recorded reply statuses

- ID: `add-users-cost-rate-responses-status`, observed, witness rows: 189.
- Operations: `addUsersCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1users~1{userId}~1cost-rate/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate → 403, recorded 2026-12-13 (3 rows).

### addUsersHourlyRate responses: declares the recorded reply statuses

- ID: `add-users-hourly-rate-responses-status`, observed, witness rows: 188.
- Operations: `addUsersHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1users~1{userId}~1hourly-rate/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate → 403, recorded 2026-12-13 (3 rows).

### addUsersToProject responses: declares the recorded reply statuses

- ID: `add-users-to-project-responses-status`, observed, witness rows: 181.
- Operations: `addUsersToProject` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1memberships/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships → 403, recorded 2026-12-13 (3 rows).

### ApplyTaxes: a string value

- ID: `apply-taxes-type`, documented, witness rows: 0.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: The schema's own example and its only alternative are strings, while it declares type object, which no published value satisfies.
- `/components/schemas/ApplyTaxes/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/ApplyTaxes/example`: `TAX1TAX2`.

### AssignmentDtoV1 taskId: allows null

- ID: `assignment-dto-v1-task-id-nullable`, observed, witness rows: 633.
- Operations: `copyAssignment` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy), `createRecurring` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring), `deleteRRecurringAssignment` (DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}), `editRecurring` (PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}), `editRecurringPeriod` (PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId}).
- `/components/schemas/AssignmentDtoV1/properties/taskId/nullable`: absent → `true`.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].taskId: null`, recorded 2026-12-13 (2 rows).
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].taskId: null`, recorded 2026-12-14.

### AssignmentHydratedDtoV1 taskId: allows null

- ID: `assignment-hydrated-dto-v1-task-id-nullable`, observed, witness rows: 933.
- Operations: `getAllAssignments` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/all).
- `/components/schemas/AssignmentHydratedDtoV1/properties/taskId/nullable`: absent → `true`.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/all → 200, `[].taskId: null`, recorded 2026-12-13 (3 rows).

### AutomaticLockDtoV1: allows null

- ID: `automatic-lock-dto-v1-nullable`, observed, witness rows: 1789.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- `/components/schemas/AutomaticLockDtoV1/nullable`: absent → `true`.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.automaticLock: null`, recorded 2026-12-13 (3 rows).
- Also loosens 5 operation uses of the same definition that have no witness of their own.

### AutomaticTimeEntryCreationDto: allows null

- ID: `automatic-time-entry-creation-dto-nullable`, observed, witness rows: 834.
- Operations: `createPolicy` (POST /v1/workspaces/{workspaceId}/time-off/policies), `deleteHoliday` (DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId}), `findPoliciesForWorkspace` (GET /v1/workspaces/{workspaceId}/time-off/policies), `getPolicy` (GET /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicyStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- `/components/schemas/AutomaticTimeEntryCreationDto/nullable`: absent → `true`.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `automaticTimeEntryCreation: null`, recorded 2026-12-13 (3 rows).
- Also loosens 2 operation uses of the same definition that have no witness of their own.

### CalculationType: a string value

- ID: `calculation-type-type`, documented, witness rows: 0.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: The schema's own example and its only alternative are strings, while it declares type object, which no published value satisfies.
- `/components/schemas/CalculationType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/CalculationType/example`: `INVOICE_BASED`.

### changeInvoiceStatus responses: declares the recorded reply statuses

- ID: `change-invoice-status-responses-status`, observed, witness rows: 162.
- Operations: `changeInvoiceStatus` (PATCH /v1/workspaces/{workspaceId}/invoices/{invoiceId}/status).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1status/patch/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1status/patch/responses/403`: absent → declared (status only).
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/invoices/{invoiceId}/status → 400, recorded undated.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/invoices/{invoiceId}/status → 403, recorded 2026-12-13 (2 rows).

### changeTimeOffRequestStatus responses: declares the recorded reply statuses

- ID: `change-time-off-request-status-responses-status`, observed, witness rows: 40.
- Operations: `changeTimeOffRequestStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests~1{requestId}/patch/responses/403`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId} → 403, recorded 2026-12-16 (3 rows).

### copyAssignment responses: declares the recorded reply statuses

- ID: `copy-assignment-responses-status`, observed, witness rows: 145.
- Operations: `copyAssignment` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1{assignmentId}~1copy/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy → 403, recorded 2026-12-13 (3 rows).

### CostRateDtoV1: allows null

- ID: `cost-rate-dto-v1-nullable`, observed, witness rows: 36326.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `addUsersCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate), `addUsersHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate), `addUsersToProject` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `createNewProject` (POST /v1/workspaces/{workspaceId}/projects), `createProjectFromTemplate` (POST /v1/workspaces/{workspaceId}/projects/from-template), `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `createWorkspace` (POST /v1/workspaces), `deleteProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}), `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}), `getProjects` (GET /v1/workspaces/{workspaceId}/projects), `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate), `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateEstimate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate), `updateIsProjectTemplate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template), `updateMemberships` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `updateProject` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}), `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- `/components/schemas/CostRateDtoV1/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `costRate: null`, recorded 2026-12-15.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `costRate: null`, recorded 2026-12-13 (2 rows).
- Also loosens 13 operation uses of the same definition that have no witness of their own.

### createApprovalForOtherDeprecated responses: declares the recorded reply statuses

- ID: `create-approval-for-other-deprecated-responses-status`, observed, witness rows: 2.
- Operations: `createApprovalForOtherDeprecated` (POST /v1/workspaces/{workspaceId}/approval-requests/users/{userId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1users~1{userId}/post/responses/403`: absent → declared (status only).
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId} → 403, recorded undated (2 rows).

### createApprovalForOtherWithType responses: declares the recorded reply statuses

- ID: `create-approval-for-other-with-type-responses-status`, observed, witness rows: 2.
- Operations: `createApprovalForOtherWithType` (POST /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/{type}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1users~1{userId}~1{type}/post/responses/403`: absent → declared (status only).
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/{type} → 403, recorded undated (2 rows).

### createBalanceAssignment responses: declares the recorded reply statuses

- ID: `create-balance-assignment-responses-status`, observed, witness rows: 9.
- Operations: `createBalanceAssignment` (POST /v1/workspaces/{workspaceId}/time-off/balance/assignment).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1assignment/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/balance/assignment → 403, recorded 2026-12-16 (3 rows).

### createClient responses: declares the recorded reply statuses

- ID: `create-client-responses-status`, observed, witness rows: 45.
- Operations: `createClient` (POST /v1/workspaces/{workspaceId}/clients).
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients/post/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/clients → 400, recorded 2026-12-21 (3 rows).

### createExpenseCategory responses: declares the recorded reply statuses

- ID: `create-expense-category-responses-status`, observed, witness rows: 183.
- Operations: `createExpenseCategory` (POST /v1/workspaces/{workspaceId}/expenses/categories).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses/categories → 403, recorded 2026-12-13 (3 rows).

### createExpense responses: declares the recorded reply statuses

- ID: `create-expense-responses-status`, observed, witness rows: 364.
- Operations: `createExpense` (POST /v1/workspaces/{workspaceId}/expenses).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 403, recorded 2026-12-13 (3 rows).

### createForOthers responses: declares the recorded reply statuses

- ID: `create-for-others-responses-status`, observed, witness rows: 447.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, recorded 2026-12-13 (3 rows).

### createHoliday responses: declares the recorded reply statuses

- ID: `create-holiday-responses-status`, observed, witness rows: 374.
- Operations: `createHoliday` (POST /v1/workspaces/{workspaceId}/holidays).
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 400, recorded 2026-12-13 (2 rows).
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 400, recorded 2026-12-14.

### createInvoicePayment responses: declares the recorded reply statuses

- ID: `create-invoice-payment-responses-status`, observed, witness rows: 3.
- Operations: `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1payments/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments → 403, recorded 2026-12-16 (3 rows).

### createInvoice responses: declares the recorded reply statuses

- ID: `create-invoice-responses-status`, observed, witness rows: 172.
- Operations: `createInvoice` (POST /v1/workspaces/{workspaceId}/invoices).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices → 403, recorded 2026-12-13 (3 rows).

### createMany responses: declares the recorded reply statuses

- ID: `create-many-responses-status`, observed, witness rows: 4.
- Operations: `createMany` (POST /v1/workspaces/{workspaceId}/templates).
- `/paths/~1v1~1workspaces~1{workspaceId}~1templates/post/responses/400`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 400, recorded 2026-12-13 (3 rows).

### createNewProject responses: declares the recorded reply statuses

- ID: `create-new-project-responses-status`, observed, witness rows: 50.
- Operations: `createNewProject` (POST /v1/workspaces/{workspaceId}/projects).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects/post/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects → 400, recorded 2026-12-21 (3 rows).

### createNewTag responses: declares the recorded reply statuses

- ID: `create-new-tag-responses-status`, observed, witness rows: 29.
- Operations: `createNewTag` (POST /v1/workspaces/{workspaceId}/tags).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags/post/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/tags → 400, recorded 2026-12-21 (3 rows).

### createPolicy responses: declares the recorded reply statuses

- ID: `create-policy-responses-status`, observed, witness rows: 378.
- Operations: `createPolicy` (POST /v1/workspaces/{workspaceId}/time-off/policies).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies → 400, recorded 2026-12-13 (2 rows).
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies → 400, recorded 2026-12-14.

### createProjectFromTemplate responses: declares the recorded reply statuses

- ID: `create-project-from-template-responses-status`, observed, witness rows: 9.
- Operations: `createProjectFromTemplate` (POST /v1/workspaces/{workspaceId}/projects/from-template).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1from-template/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1from-template/post/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/from-template → 400, recorded 2026-12-19 (2 rows).
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/from-template → 403, recorded 2026-12-14.

### createRecurring responses: declares the recorded reply statuses

- ID: `create-recurring-responses-status`, observed, witness rows: 147.
- Operations: `createRecurring` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1recurring/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1recurring/post/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring → 400, recorded 2026-12-19 (2 rows).
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring → 403, recorded 2026-12-13.

### create responses: declares the recorded reply statuses

- ID: `create-responses-status`, observed, witness rows: 145.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields).
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/custom-fields → 403, recorded 2026-12-13 (3 rows).

### createTask responses: declares the recorded reply statuses

- ID: `create-task-responses-status`, observed, witness rows: 95.
- Operations: `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/post/responses/403`: absent → declared (status only).
- Recorded context: API key, TRIAL, global; TRIAL.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 400, recorded 2026-12-14.
- Excerpt:  /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 400, recorded undated (2 rows).

### createTimeEntry responses: declares the recorded reply statuses

- ID: `create-time-entry-responses-status`, observed, witness rows: 808.
- Operations: `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries → 400, recorded 2026-12-13 (3 rows).

### createTimeOffRequestForOther responses: declares the recorded reply statuses

- ID: `create-time-off-request-for-other-responses-status`, observed, witness rows: 35.
- Operations: `createTimeOffRequestForOther` (POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/users/{userId}/requests).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1users~1{userId}~1requests/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1users~1{userId}~1requests/post/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/users/{userId}/requests → 400, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/users/{userId}/requests → 403, recorded 2026-12-16 (2 rows).

### createTimeOffRequest responses: declares the recorded reply statuses

- ID: `create-time-off-request-responses-status`, observed, witness rows: 3.
- Operations: `createTimeOffRequest` (POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests/post/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests → 400, recorded 2026-12-19 (2 rows).
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests → 403, recorded 2026-12-19.

### createUserGroup responses: declares the recorded reply statuses

- ID: `create-user-group-responses-status`, observed, witness rows: 166.
- Operations: `createUserGroup` (POST /v1/workspaces/{workspaceId}/user-groups).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/user-groups → 403, recorded 2026-12-13 (3 rows).

### createUserRole responses: declares the recorded reply statuses

- ID: `create-user-role-responses-status`, observed, witness rows: 8.
- Operations: `createUserRole` (POST /v1/workspaces/{workspaceId}/users/{userId}/roles).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1roles/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/users/{userId}/roles → 403, recorded 2026-12-16 (3 rows).

### createWebhook responses: declares the recorded reply statuses

- ID: `create-webhook-responses-status`, observed, witness rows: 144.
- Operations: `createWebhook` (POST /v1/workspaces/{workspaceId}/webhooks).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 403, recorded 2026-12-13 (3 rows).

### CustomFieldDefaultValuesDtoV1 value: not limited to an object

- ID: `custom-field-default-values-dto-v1-value-any-value`, documented, witness rows: 0.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields), `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}), `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields), `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}), `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields), `removeDefaultValueOfProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldDefaultValuesDtoV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldDefaultValuesDtoV1/properties/value/example`: `Manila`.

### CustomFieldDtoV1 description: allows null

- ID: `custom-field-dto-v1-description-nullable`, observed, witness rows: 5483.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields), `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}), `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields), `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}), `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields), `removeDefaultValueOfProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- `/components/schemas/CustomFieldDtoV1/properties/description/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/custom-fields → 201, `description: null`, recorded 2026-12-13 (3 rows).
- Also loosens 2 operation uses of the same definition that have no witness of their own.

### CustomFieldDtoV1 workspaceDefaultValue: not limited to an object

- ID: `custom-field-dto-v1-workspace-default-value-any-value`, documented, witness rows: 0.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields), `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}), `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields), `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}), `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields), `removeDefaultValueOfProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldDtoV1/properties/workspaceDefaultValue/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldDtoV1/properties/workspaceDefaultValue/example`: `["Manila"]`.

### CustomFieldFilterV1 value: not limited to an object

- ID: `custom-field-filter-v1-value-any-value`, documented, witness rows: 0.
- Operations: `generateAttendanceReport` (POST /v1/workspaces/{workspaceId}/reports/attendance), `generateDetailedReport` (POST /v1/workspaces/{workspaceId}/reports/detailed), `generateSummaryReport` (POST /v1/workspaces/{workspaceId}/reports/summary), `generateWeeklyReport` (POST /v1/workspaces/{workspaceId}/reports/weekly), `saveSharedReportV1` (POST /v1/workspaces/{workspaceId}/shared-reports), `updateSharedReportV1` (PUT /v1/workspaces/{workspaceId}/shared-reports/{id}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldFilterV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldFilterV1/properties/value/example`: `2000`.

### CustomFieldProjectDefaultValuesRequest defaultValue: not limited to an object

- ID: `custom-field-project-default-values-request-default-value-any-value`, observed, witness rows: 452.
- Operations: `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}).
- Why: Recorded requests send a string where the schema declares an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldProjectDefaultValuesRequest/properties/defaultValue/type`: `"object"` → absent.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 200, `defaultValue: <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### CustomFieldRequestV1 workspaceDefaultValue: not limited to an object

- ID: `custom-field-request-v1-workspace-default-value-any-value`, documented, witness rows: 0.
- Operations: `create` (POST /v1/workspaces/{workspaceId}/custom-fields).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldRequestV1/properties/workspaceDefaultValue/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldRequestV1/properties/workspaceDefaultValue/example`: `["Manila"]`.

### CustomFieldType: a string value

- ID: `custom-field-type-type`, documented, witness rows: 0.
- Operations: `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users), `upsertUserCustomFieldValue` (PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value).
- Why: The schema's own example and its only alternative are strings, while it declares type object, which no published value satisfies.
- `/components/schemas/CustomFieldType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/CustomFieldType/example`: `TXT`.

### CustomFieldValueDtoV1 value: not limited to an object

- ID: `custom-field-value-dto-v1-value-any-value`, documented, witness rows: 0.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldValueDtoV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldValueDtoV1/properties/value/example`: `20231211-12345`.

### CustomFieldValueDto value: not limited to an object

- ID: `custom-field-value-dto-value-any-value`, documented, witness rows: 0.
- Operations: `createMany` (POST /v1/workspaces/{workspaceId}/templates), `delete_1` (DELETE /v1/workspaces/{workspaceId}/templates/{templateId}), `getApprovalRequests` (GET /v1/workspaces/{workspaceId}/approval-requests), `update` (PATCH /v1/workspaces/{workspaceId}/templates/{templateId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/CustomFieldValueDto/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/CustomFieldValueDto/properties/value/example`: `20231211-12345`.

### deleteBalanceAssignment responses: declares the recorded reply statuses

- ID: `delete-balance-assignment-responses-status`, observed, witness rows: 6.
- Operations: `deleteBalanceAssignment` (DELETE /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1assignment~1{balanceAssignmentId}~1user~1{userId}~1policy~1{policyId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId} → 403, recorded 2026-12-16 (3 rows).

### deleteCategory responses: declares the recorded reply statuses

- ID: `delete-category-responses-status`, observed, witness rows: 185.
- Operations: `deleteCategory` (DELETE /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories~1{categoryId}/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories~1{categoryId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/expenses/categories/{categoryId} → 400, recorded 2026-12-14 (2 rows).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/expenses/categories/{categoryId} → 403, recorded 2026-12-13.

### deleteClient responses: declares the recorded reply statuses

- ID: `delete-client-responses-status`, observed, witness rows: 243.
- Operations: `deleteClient` (DELETE /v1/workspaces/{workspaceId}/clients/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/clients/{id} → 400, recorded 2026-12-13.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/clients/{id} → 400, recorded 2026-12-14 (2 rows).

### deleteExpense responses: declares the recorded reply statuses

- ID: `delete-expense-responses-status`, observed, witness rows: 192.
- Operations: `deleteExpense` (DELETE /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, recorded 2026-12-13 (3 rows).

### deleteHoliday responses: declares the recorded reply statuses

- ID: `delete-holiday-responses-status`, observed, witness rows: 155.
- Operations: `deleteHoliday` (DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/delete/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/delete/responses/404`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 403, recorded 2026-12-13 (3 rows).

### deleteInvoice responses: declares the recorded reply statuses

- ID: `delete-invoice-responses-status`, observed, witness rows: 168.
- Operations: `deleteInvoice` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 403, recorded 2026-12-13 (3 rows).

### deleteMany responses: declares the recorded reply statuses

- ID: `delete-many-responses-status`, observed, witness rows: 18.
- Operations: `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 403, recorded 2026-12-13 (3 rows).

### deletePaymentById responses: declares the recorded reply statuses

- ID: `delete-payment-by-id-responses-status`, observed, witness rows: 3.
- Operations: `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1payments~1{paymentId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId} → 403, recorded 2026-12-16 (3 rows).

### deletePolicy responses: declares the recorded reply statuses

- ID: `delete-policy-responses-status`, observed, witness rows: 168.
- Operations: `deletePolicy` (DELETE /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/delete/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{id} → 400, recorded 2026-12-19.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, recorded 2026-12-13 (2 rows).

### deleteProject responses: declares the recorded reply statuses

- ID: `delete-project-responses-status`, observed, witness rows: 214.
- Operations: `deleteProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId} → 400, recorded 2026-12-13 (3 rows).

### deleteRRecurringAssignment responses: declares the recorded reply statuses

- ID: `delete-r-recurring-assignment-responses-status`, observed, witness rows: 145.
- Operations: `deleteRRecurringAssignment` (DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1recurring~1{assignmentId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId} → 403, recorded 2026-12-13 (3 rows).

### delete responses: declares the recorded reply statuses

- ID: `delete-responses-status`, observed, witness rows: 145.
- Operations: `delete` (DELETE /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields~1{customFieldId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/custom-fields/{customFieldId} → 403, recorded 2026-12-13 (3 rows).

### deleteSharedReportV1 responses: declares the recorded reply statuses

- ID: `delete-shared-report-v1-responses-status`, observed, witness rows: 148.
- Operations: `deleteSharedReportV1` (DELETE /v1/workspaces/{workspaceId}/shared-reports/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1shared-reports~1{id}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/shared-reports/{id} → 403, recorded 2026-12-13 (3 rows).

### deleteTag responses: declares the recorded reply statuses

- ID: `delete-tag-responses-status`, observed, witness rows: 241.
- Operations: `deleteTag` (DELETE /v1/workspaces/{workspaceId}/tags/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/delete/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/delete/responses/404`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/tags/{id} → 400, recorded 2026-12-21.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/tags/{id} → 403, recorded 2026-12-13 (2 rows).

### deleteTask responses: declares the recorded reply statuses

- ID: `delete-task-responses-status`, observed, witness rows: 246.
- Operations: `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 400, recorded 2026-12-13 (3 rows).

### deleteTimeEntry responses: declares the recorded reply statuses

- ID: `delete-time-entry-responses-status`, observed, witness rows: 57.
- Operations: `deleteTimeEntry` (DELETE /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/delete/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/delete/responses/404`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-entries/{id} → 400, recorded 2026-12-14 (3 rows).

### deleteTimeOffRequest responses: declares the recorded reply statuses

- ID: `delete-time-off-request-responses-status`, observed, witness rows: 35.
- Operations: `deleteTimeOffRequest` (DELETE /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests~1{requestId}/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{policyId}~1requests~1{requestId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId} → 400, recorded 2026-12-15 (2 rows).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId} → 403, recorded 2026-12-16.

### deleteUserGroup responses: declares the recorded reply statuses

- ID: `delete-user-group-responses-status`, observed, witness rows: 163.
- Operations: `deleteUserGroup` (DELETE /v1/workspaces/{workspaceId}/user-groups/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{id}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user-groups/{id} → 403, recorded 2026-12-13 (3 rows).

### deleteUser responses: declares the recorded reply statuses

- ID: `delete-user-responses-status`, observed, witness rows: 9.
- Operations: `deleteUser` (DELETE /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users/{userId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{userGroupId}~1users~1{userId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user-groups/{userGroupId}/users/{userId} → 403, recorded 2026-12-16 (3 rows).

### deleteUserRole responses: declares the recorded reply statuses

- ID: `delete-user-role-responses-status`, observed, witness rows: 9.
- Operations: `deleteUserRole` (DELETE /v1/workspaces/{workspaceId}/users/{userId}/roles).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1roles/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1roles/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/users/{userId}/roles → 400, recorded 2026-12-15.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/users/{userId}/roles → 403, recorded 2026-12-16 (2 rows).

### deleteWebhook responses: declares the recorded reply statuses

- ID: `delete-webhook-responses-status`, observed, witness rows: 144.
- Operations: `deleteWebhook` (DELETE /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, recorded 2026-12-13 (3 rows).

### downloadFile responses: declares the recorded reply statuses

- ID: `download-file-responses-status`, observed, witness rows: 114.
- Operations: `downloadFile` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}/files/{fileId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}~1files~1{fileId}/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/{expenseId}/files/{fileId} → 403, recorded 2026-12-13 (3 rows).

### duplicateInvoice responses: declares the recorded reply statuses

- ID: `duplicate-invoice-responses-status`, observed, witness rows: 168.
- Operations: `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1duplicate/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate → 403, recorded 2026-12-13 (3 rows).

### duplicateTimeEntry responses: declares the recorded reply statuses

- ID: `duplicate-time-entry-responses-status`, observed, witness rows: 55.
- Operations: `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries~1{id}~1duplicate/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries~1{id}~1duplicate/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate → 400, recorded 2026-12-13 (3 rows).

### editCustomField responses: declares the recorded reply statuses

- ID: `edit-custom-field-responses-status`, observed, witness rows: 147.
- Operations: `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields~1{customFieldId}/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields~1{customFieldId}/put/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields~1{customFieldId}/put/responses/500`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId} → 400, recorded 2026-12-13.
- Excerpt: PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId} → 403, recorded 2026-12-13 (2 rows).

### editProjectCustomFieldDefaultValue responses: declares the recorded reply statuses

- ID: `edit-project-custom-field-default-value-responses-status`, observed, witness rows: 317.
- Operations: `editProjectCustomFieldDefaultValue` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields~1{customFieldId}/patch/responses/403`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 403, recorded 2026-12-13 (3 rows).

### editRecurringPeriod responses: declares the recorded reply statuses

- ID: `edit-recurring-period-responses-status`, observed, witness rows: 145.
- Operations: `editRecurringPeriod` (PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1series~1{assignmentId}/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 403, recorded 2026-12-13 (3 rows).

### editRecurring responses: declares the recorded reply statuses

- ID: `edit-recurring-responses-status`, observed, witness rows: 144.
- Operations: `editRecurring` (PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1recurring~1{assignmentId}/patch/responses/403`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId} → 403, recorded 2026-12-13 (3 rows).

### EntityCreationPermission: widens the declared type

- ID: `entity-creation-permission-type`, observed, witness rows: 5403.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- `/components/schemas/EntityCreationPermission/type`: `"object"` → `"string"`.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.entityCreationPermissions.whoCanCreateProjectsAndClients: <a value of another JSON type>`, recorded 2026-12-13 (3 rows).
- Also loosens 15 operation uses of the same definition that have no witness of their own.

### ExpenseDtoV1 fileId: allows null

- ID: `expense-dto-v1-file-id-nullable`, observed, witness rows: 1296.
- Operations: `createExpense` (POST /v1/workspaces/{workspaceId}/expenses), `getExpense` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}), `updateExpense` (PUT /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- `/components/schemas/ExpenseDtoV1/properties/fileId/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `fileId: null`, recorded 2026-12-13 (3 rows).

### ExpenseDtoV1 projectId: allows null

- ID: `expense-dto-v1-project-id-nullable`, observed, witness rows: 1430.
- Operations: `createExpense` (POST /v1/workspaces/{workspaceId}/expenses), `getExpense` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}), `updateExpense` (PUT /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- `/components/schemas/ExpenseDtoV1/properties/projectId/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `projectId: null`, recorded 2026-12-13 (3 rows).

### ExpenseDtoV1 taskId: allows null

- ID: `expense-dto-v1-task-id-nullable`, observed, witness rows: 1430.
- Operations: `createExpense` (POST /v1/workspaces/{workspaceId}/expenses), `getExpense` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}), `updateExpense` (PUT /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- `/components/schemas/ExpenseDtoV1/properties/taskId/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/expenses → 201, `taskId: null`, recorded 2026-12-13 (3 rows).

### exportInvoice responses: declares the recorded reply statuses

- ID: `export-invoice-responses-status`, observed, witness rows: 168.
- Operations: `exportInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/export).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1export/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/export → 403, recorded 2026-12-13 (3 rows).

### Feature: a list of values

- ID: `feature-list`, documented, witness rows: 0.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: The schema's own example is a JSON array of the listed values, while the schema declares an object composed of one string. The list keeps every published value, including those added on 18 December.
- `/components/schemas/Feature/type`: `"object"` → `"array"`.
- `/components/schemas/Feature/items`: absent → (value of 1802 bytes, SHA-256 2034d530cd33…).
- `/components/schemas/Feature/oneOf/0`: (value of 1802 bytes, SHA-256 2034d530cd33…) → absent.
- `/components/schemas/Feature/oneOf`: (value of 1804 bytes, SHA-256 a945d7bdab11…) → absent.
- The document says at `/components/schemas/Feature/example`: `["ADD_TIME_FOR_OTHERS","ADMIN_PANEL","ALERTS","APPROVAL"]`.

### FeaturePlan: widens the declared type

- ID: `feature-plan-type`, observed, witness rows: 1801.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- `/components/schemas/FeaturePlan/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/FeaturePlan/example`: `STANDARD_2021`.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `featureSubscriptionType: <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### filterUsersOfWorkspace responses: declares the recorded reply statuses

- ID: `filter-users-of-workspace-responses-status`, observed, witness rows: 3.
- Operations: `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1info/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/users/info → 403, recorded 2026-12-14 (3 rows).

### findPoliciesForWorkspace responses: declares the recorded reply statuses

- ID: `find-policies-for-workspace-responses-status`, observed, witness rows: 4.
- Operations: `findPoliciesForWorkspace` (GET /v1/workspaces/{workspaceId}/time-off/policies).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies → 403, recorded 2026-12-14 (3 rows).

### generateAttendanceReport responses: declares the recorded reply statuses

- ID: `generate-attendance-report-responses-status`, observed, witness rows: 5.
- Operations: `generateAttendanceReport` (POST /v1/workspaces/{workspaceId}/reports/attendance).
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1attendance/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1attendance/post/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/attendance → 400, recorded 2026-12-19 (3 rows).

### generateDetailedReport responses: declares the recorded reply statuses

- ID: `generate-detailed-report-responses-status`, observed, witness rows: 2313.
- Operations: `generateDetailedReport` (POST /v1/workspaces/{workspaceId}/reports/detailed).
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1detailed/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1detailed/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/detailed → 400, recorded 2026-12-14 (3 rows).

### generateNewToken responses: declares the recorded reply statuses

- ID: `generate-new-token-responses-status`, observed, witness rows: 142.
- Operations: `generateNewToken` (PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}~1token/patch/responses/403`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token → 403, recorded 2026-12-13 (3 rows).

### generateSummaryReport responses: declares the recorded reply statuses

- ID: `generate-summary-report-responses-status`, observed, witness rows: 2320.
- Operations: `generateSummaryReport` (POST /v1/workspaces/{workspaceId}/reports/summary).
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1summary/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1summary/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/summary → 400, recorded 2026-12-14 (3 rows).

### generateWeeklyReport responses: declares the recorded reply statuses

- ID: `generate-weekly-report-responses-status`, observed, witness rows: 2325.
- Operations: `generateWeeklyReport` (POST /v1/workspaces/{workspaceId}/reports/weekly).
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1weekly/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1weekly/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/weekly → 400, recorded 2026-12-13 (3 rows).

### getAddonWebhooks responses: declares the recorded reply statuses

- ID: `get-addon-webhooks-responses-status`, observed, witness rows: 148.
- Operations: `getAddonWebhooks` (GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks).
- `/paths/~1v1~1workspaces~1{workspaceId}~1addons~1{addonId}~1webhooks/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks → 403, recorded 2026-12-14 (3 rows).

### getAllAssignments responses: declares the recorded reply statuses

- ID: `get-all-assignments-responses-status`, observed, witness rows: 135.
- Operations: `getAllAssignments` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/all).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1all/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/all → 403, recorded 2026-12-13 (3 rows).

### getApprovalRequests responses: declares the recorded reply statuses

- ID: `get-approval-requests-responses-status`, observed, witness rows: 410.
- Operations: `getApprovalRequests` (GET /v1/workspaces/{workspaceId}/approval-requests).
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/approval-requests → 403, recorded 2026-12-13 (3 rows).

### getAuditLogs responses: declares the recorded reply statuses

- ID: `get-audit-logs-responses-status`, observed, witness rows: 5.
- Operations: `getAuditLogs` (POST /v1/workspaces/{workspaceId}/audit-log).
- `/paths/~1v1~1workspaces~1{workspaceId}~1audit-log/post/responses/401`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/audit-log → 401, recorded 2026-12-13 (3 rows).

### getBalanceAssignmentsForUserAndPolicy responses: declares the recorded reply statuses

- ID: `get-balance-assignments-for-user-and-policy-responses-status`, observed, witness rows: 117.
- Operations: `getBalanceAssignmentsForUserAndPolicy` (GET /v1/workspaces/{workspaceId}/time-off/balance/assignment/user/{userId}/policy/{policyId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1assignment~1user~1{userId}~1policy~1{policyId}/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/assignment/user/{userId}/policy/{policyId} → 403, recorded 2026-12-13 (3 rows).

### getBalancesForPolicy responses: declares the recorded reply statuses

- ID: `get-balances-for-policy-responses-status`, observed, witness rows: 161.
- Operations: `getBalancesForPolicy` (GET /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1policy~1{policyId}/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId} → 403, recorded 2026-12-13 (3 rows).

### getBalancesForUser: page is an integer

- ID: `get-balances-for-user-page-integer`, documented, witness rows: 0.
- Operations: `getBalancesForUser` (GET /v1/workspaces/{workspaceId}/time-off/balance/user/{userId}).
- Why: The document's pagination section says page is an integer. The default and bounds of this parameter are left as published and judged separately.
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1user~1{userId}/get/parameters/2/schema/type`: `"string"` → `"integer"`.
- The document says at `/info/description`: `Our REST API supports pagination for all synchronous GET endpoints that retrieve lists of entities.
When an endpoint accepts the 'page' and 'pageSize' query …`.

### getBalancesForUser responses: declares the recorded reply statuses

- ID: `get-balances-for-user-responses-status`, observed, witness rows: 130.
- Operations: `getBalancesForUser` (GET /v1/workspaces/{workspaceId}/time-off/balance/user/{userId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1user~1{userId}/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/balance/user/{userId} → 403, recorded 2026-12-13 (3 rows).

### getCategories responses: declares the recorded reply statuses

- ID: `get-categories-responses-status`, observed, witness rows: 12.
- Operations: `getCategories` (GET /v1/workspaces/{workspaceId}/expenses/categories).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/categories → 403, recorded 2026-12-13 (3 rows).

### getClient responses: declares the recorded reply statuses

- ID: `get-client-responses-status`, observed, witness rows: 25.
- Operations: `getClient` (GET /v1/workspaces/{workspaceId}/clients/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/get/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/clients/{id} → 400, recorded 2026-12-21 (3 rows).

### getClients responses: declares the recorded reply statuses

- ID: `get-clients-responses-status`, observed, witness rows: 10.
- Operations: `getClients` (GET /v1/workspaces/{workspaceId}/clients).
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients/get/responses/400`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/clients → 400, recorded 2026-12-21 (3 rows).

### getCreatedEntityInfo responses: declares the recorded reply statuses; widens the declared type

- ID: `get-created-entity-info-responses-status-type`, observed, witness rows: 410.
- Operations: `getCreatedEntityInfo` (GET /v1/workspaces/{workspaceId}/entities/created).
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1created/get/responses/200/content/application~1json/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1created/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/created → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### getCustomFieldsOfProject: accepts the documented optional page parameter

- ID: `get-custom-fields-of-project-page-parameter`, documented, witness rows: 0.
- Operations: `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields).
- Why: The document's pagination section says every synchronous list accepts an optional 1-indexed integer page that defaults to 1. This list does not declare it.
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields/get/parameters/-`: absent → (value of 1321 bytes, SHA-256 e74375702377…).
- The document says at `/info/description`: `Our REST API supports pagination for all synchronous GET endpoints that retrieve lists of entities.
When an endpoint accepts the 'page' and 'pageSize' query …`.

### getCustomFieldsOfProject responses: declares the recorded reply statuses

- ID: `get-custom-fields-of-project-responses-status`, observed, witness rows: 12.
- Operations: `getCustomFieldsOfProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields → 403, recorded 2026-12-13 (3 rows).

### getDeletedEntityInfo responses: declares the recorded reply statuses

- ID: `get-deleted-entity-info-responses-status`, observed, witness rows: 307.
- Operations: `getDeletedEntityInfo` (GET /v1/workspaces/{workspaceId}/entities/deleted).
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1deleted/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/deleted → 403, recorded 2026-12-13 (3 rows).

### getExpense responses: declares the recorded reply statuses

- ID: `get-expense-responses-status`, observed, witness rows: 28.
- Operations: `getExpense` (GET /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/get/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/get/responses/404`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/{expenseId} → 400, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, recorded 2026-12-13 (2 rows).

### getExpenses responses: declares the recorded reply statuses

- ID: `get-expenses-responses-status`, observed, witness rows: 12.
- Operations: `getExpenses` (GET /v1/workspaces/{workspaceId}/expenses).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/expenses → 403, recorded 2026-12-13 (3 rows).

### getFilteredProjectTotals responses: declares the recorded reply statuses

- ID: `get-filtered-project-totals-responses-status`, observed, witness rows: 132.
- Operations: `getFilteredProjectTotals` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 403, recorded 2026-12-13 (3 rows).

### getHolidaysInPeriod responses: declares the recorded reply statuses

- ID: `get-holidays-in-period-responses-status`, observed, witness rows: 1.
- Operations: `getHolidaysInPeriod` (GET /v1/workspaces/{workspaceId}/holidays/in-period).
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1in-period/get/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/holidays/in-period → 403, recorded 2026-12-19.

### getHolidays: accepts the documented optional page parameter

- ID: `get-holidays-page-parameter`, documented, witness rows: 0.
- Operations: `getHolidays` (GET /v1/workspaces/{workspaceId}/holidays).
- Why: The document's pagination section says every synchronous list accepts an optional 1-indexed integer page that defaults to 1. This list does not declare it.
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays/get/parameters/-`: absent → (value of 831 bytes, SHA-256 8a9b102bf675…).
- The document says at `/info/description`: `Our REST API supports pagination for all synchronous GET endpoints that retrieve lists of entities.
When an endpoint accepts the 'page' and 'pageSize' query …`.

### getInProgressTimeEntries responses: declares the recorded reply statuses

- ID: `get-in-progress-time-entries-responses-status`, observed, witness rows: 8.
- Operations: `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1status~1in-progress/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 403, recorded 2026-12-13 (2 rows).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 403, recorded 2026-12-14.

### getInvoice responses: declares the recorded reply statuses

- ID: `get-invoice-responses-status`, observed, witness rows: 180.
- Operations: `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 400, recorded 2026-12-14 (3 rows).

### getInvoiceSettings responses: declares the recorded reply statuses

- ID: `get-invoice-settings-responses-status`, observed, witness rows: 189.
- Operations: `getInvoiceSettings` (GET /v1/workspaces/{workspaceId}/invoices/settings).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1settings/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/settings → 403, recorded 2026-12-13 (3 rows).

### getInvoicesInfo responses: declares the recorded reply statuses

- ID: `get-invoices-info-responses-status`, observed, witness rows: 192.
- Operations: `getInvoicesInfo` (POST /v1/workspaces/{workspaceId}/invoices/info).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1info/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/info → 403, recorded 2026-12-13 (3 rows).

### getInvoices responses: declares the recorded reply statuses

- ID: `get-invoices-responses-status`, observed, witness rows: 195.
- Operations: `getInvoices` (GET /v1/workspaces/{workspaceId}/invoices).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices → 403, recorded 2026-12-13 (3 rows).

### getInvoices: statuses is a list

- ID: `get-invoices-statuses-list`, documented, witness rows: 0.
- Operations: `getInvoices` (GET /v1/workspaces/{workspaceId}/invoices).
- Why: The parameter's own example is a JSON array where the schema declares a single string. The values keep their published order and enum. Query serialization of the list is not established by this document.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/schema/items`: absent → `{"type":"string","enum":["UNSENT","SENT","PAID","PARTIALLY_PAID","VOID","OVERDUE"]}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/schema/items/enum`: absent → `["UNSENT","SENT","PAID","PARTIALLY_PAID","VOID","OVERDUE"]`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/schema/enum`: `["UNSENT","SENT","PAID","PARTIALLY_PAID","VOID","OVERDUE"]` → absent.
- The document says at `/paths/~1v1~1workspaces~1{workspaceId}~1invoices/get/parameters/3/example`: `["UNSENT","PAID"]`.

### getLogsForWebhook responses: declares the recorded reply statuses

- ID: `get-logs-for-webhook-responses-status`, observed, witness rows: 144.
- Operations: `getLogsForWebhook` (POST /v1/workspaces/{workspaceId}/webhooks/{webhookId}/logs).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}~1logs/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks/{webhookId}/logs → 403, recorded 2026-12-13 (3 rows).

### getManagersOfUser responses: declares the recorded reply statuses

- ID: `get-managers-of-user-responses-status`, observed, witness rows: 438.
- Operations: `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1managers/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/users/{userId}/managers → 403, recorded 2026-12-13 (3 rows).

### getMemberProfile responses: declares the recorded reply statuses

- ID: `get-member-profile-responses-status`, observed, witness rows: 289.
- Operations: `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1member-profile~1{userId}/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/member-profile/{userId} → 403, recorded 2026-12-13 (3 rows).

### getMultipleTimeEntries responses: declares the recorded reply statuses

- ID: `get-multiple-time-entries-responses-status`, observed, witness rows: 27.
- Operations: `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1batch/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 403, recorded 2026-12-13 (3 rows).

### getPaymentsForInvoice responses: declares the recorded reply statuses

- ID: `get-payments-for-invoice-responses-status`, observed, witness rows: 168.
- Operations: `getPaymentsForInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1payments/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments → 403, recorded 2026-12-13 (3 rows).

### getPolicy responses: declares the recorded reply statuses

- ID: `get-policy-responses-status`, observed, witness rows: 162.
- Operations: `getPolicy` (GET /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/get/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/get/responses/404`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, recorded 2026-12-13 (3 rows).

### getProject responses: declares the recorded reply statuses

- ID: `get-project-responses-status`, observed, witness rows: 51.
- Operations: `getProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/get/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/get/responses/404`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId} → 400, recorded 2026-12-14 (3 rows).

### getProjectTotalsForSingleProject responses: declares the recorded reply statuses

- ID: `get-project-totals-for-single-project-responses-status`, observed, witness rows: 410.
- Operations: `getProjectTotalsForSingleProject` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals~1{projectId}/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId} → 403, recorded 2026-12-13 (3 rows).

### getProjectTotals responses: declares the recorded reply statuses

- ID: `get-project-totals-responses-status`, observed, witness rows: 132.
- Operations: `getProjectTotals` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 403, recorded 2026-12-13 (3 rows).

### getProjects responses: declares the recorded reply statuses

- ID: `get-projects-responses-status`, observed, witness rows: 5.
- Operations: `getProjects` (GET /v1/workspaces/{workspaceId}/projects).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects/get/responses/400`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects → 400, recorded 2026-12-21 (3 rows).

### getTag responses: declares the recorded reply statuses

- ID: `get-tag-responses-status`, observed, witness rows: 23.
- Operations: `getTag` (GET /v1/workspaces/{workspaceId}/tags/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/get/responses/500`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/tags/{id} → 400, recorded 2026-12-21 (3 rows).

### getTags responses: declares the recorded reply statuses

- ID: `get-tags-responses-status`, observed, witness rows: 3.
- Operations: `getTags` (GET /v1/workspaces/{workspaceId}/tags).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags/get/responses/400`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/tags → 400, recorded 2026-12-21 (3 rows).

### getTask responses: declares the recorded reply statuses

- ID: `get-task-responses-status`, observed, witness rows: 46.
- Operations: `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/get/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 400, recorded 2026-12-21 (3 rows).

### getTasks responses: declares the recorded reply statuses

- ID: `get-tasks-responses-status`, observed, witness rows: 103.
- Operations: `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/get/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks/get/responses/404`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 400, recorded 2026-12-21 (3 rows).

### getTemplate responses: declares the recorded reply statuses

- ID: `get-template-responses-status`, observed, witness rows: 1.
- Operations: `getTemplate` (GET /v1/workspaces/{workspaceId}/templates/{templateId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1templates~1{templateId}/get/responses/500`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/templates/{templateId} → 500, recorded 2026-12-14.

### getTimeEntries responses: declares the recorded reply statuses

- ID: `get-time-entries-responses-status`, observed, witness rows: 49.
- Operations: `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, recorded 2026-12-21 (3 rows).

### getTimeEntry responses: declares the recorded reply statuses

- ID: `get-time-entry-responses-status`, observed, witness rows: 91.
- Operations: `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/{id} → 400, recorded 2026-12-14 (3 rows).

### getTimeOffRequest responses: declares the recorded reply statuses

- ID: `get-time-off-request-responses-status`, observed, witness rows: 4.
- Operations: `getTimeOffRequest` (POST /v1/workspaces/{workspaceId}/time-off/requests).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1requests/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/time-off/requests → 403, recorded 2026-12-14 (3 rows).

### getUpdatedEntityInfo responses: declares the recorded reply statuses; widens the declared type

- ID: `get-updated-entity-info-responses-status-type`, observed, witness rows: 416.
- Operations: `getUpdatedEntityInfo` (GET /v1/workspaces/{workspaceId}/entities/updated).
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1updated/get/responses/200/content/application~1json/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1updated/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/updated → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### getUserGroups responses: declares the recorded reply statuses

- ID: `get-user-groups-responses-status`, observed, witness rows: 7.
- Operations: `getUserGroups` (GET /v1/workspaces/{workspaceId}/user-groups).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/user-groups → 403, recorded 2026-12-14 (3 rows).

### getUserTotalsForSingleUser responses: declares the recorded reply statuses

- ID: `get-user-totals-for-single-user-responses-status`, observed, witness rows: 151.
- Operations: `getUserTotalsForSingleUser` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/users/{userId}/totals).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1users~1{userId}~1totals/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/users/{userId}/totals → 403, recorded 2026-12-13 (3 rows).

### getUserTotals responses: declares the recorded reply statuses

- ID: `get-user-totals-responses-status`, observed, witness rows: 8.
- Operations: `getUserTotals` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/user-filter/totals).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1user-filter~1totals/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/user-filter/totals → 403, recorded 2026-12-14 (3 rows).

### getUsersOfWorkspace responses: declares the recorded reply statuses

- ID: `get-users-of-workspace-responses-status`, observed, witness rows: 6.
- Operations: `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/users → 403, recorded 2026-12-14 (3 rows).

### getWebhookEventStatusesWithLatestLog responses: declares the recorded reply statuses

- ID: `get-webhook-event-statuses-with-latest-log-responses-status`, observed, witness rows: 144.
- Operations: `getWebhookEventStatusesWithLatestLog` (GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}/statuses).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}~1statuses/get/responses/403`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}/statuses → 403, recorded 2026-12-13 (3 rows).

### getWebhook responses: declares the recorded reply statuses

- ID: `get-webhook-responses-status`, observed, witness rows: 153.
- Operations: `getWebhook` (GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}/get/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}/get/responses/403`: absent → declared (status only).
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 400, recorded undated.
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, recorded 2026-12-13 (2 rows).

### getWebhooks responses: declares the recorded reply statuses

- ID: `get-webhooks-responses-status`, observed, witness rows: 156.
- Operations: `getWebhooks` (GET /v1/workspaces/{workspaceId}/webhooks).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks/get/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks/get/responses/404`: absent → declared (status only).
- Excerpt: GET /v1/workspaces/{workspaceId}/webhooks → 403, recorded 2026-12-13 (3 rows).

### getWorkspacesOfUser: roles is a list

- ID: `get-workspaces-of-user-roles-list`, documented, witness rows: 0.
- Operations: `getWorkspacesOfUser` (GET /v1/workspaces).
- Why: The parameter's own example is a JSON array where the schema declares a single string. The values keep their published order and enum. Query serialization of the list is not established by this document.
- `/paths/~1v1~1workspaces/get/parameters/0/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces/get/parameters/0/schema/items`: absent → `{"type":"string","enum":["WORKSPACE_ADMIN","OWNER","TEAM_MANAGER","PROJECT_MANAGER"]}`.
- `/paths/~1v1~1workspaces/get/parameters/0/schema/items/enum`: absent → `["WORKSPACE_ADMIN","OWNER","TEAM_MANAGER","PROJECT_MANAGER"]`.
- `/paths/~1v1~1workspaces/get/parameters/0/schema/enum`: `["WORKSPACE_ADMIN","OWNER","TEAM_MANAGER","PROJECT_MANAGER"]` → absent.
- The document says at `/paths/~1v1~1workspaces/get/parameters/0/example`: `["WORKSPACE_ADMIN","OWNER"]`.

### HolidayDto userGroups: allows null

- ID: `holiday-dto-user-groups-nullable`, observed, witness rows: 156.
- Operations: `deleteHoliday` (DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- `/components/schemas/HolidayDto/properties/userGroups/nullable`: absent → `true`.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 200, `userGroups: null`, recorded 2026-12-13 (3 rows).

### HolidayDto users: allows null

- ID: `holiday-dto-users-nullable`, observed, witness rows: 156.
- Operations: `deleteHoliday` (DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- `/components/schemas/HolidayDto/properties/users/nullable`: absent → `true`.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/holidays/{holidayId} → 200, `users: null`, recorded 2026-12-13 (3 rows).

### HolidayDtoV1 projectId: allows null

- ID: `holiday-dto-v1-project-id-nullable`, observed, witness rows: 5.
- Operations: `createHoliday` (POST /v1/workspaces/{workspaceId}/holidays), `getHolidays` (GET /v1/workspaces/{workspaceId}/holidays), `getHolidaysInPeriod` (GET /v1/workspaces/{workspaceId}/holidays/in-period), `updateHoliday` (PUT /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- `/components/schemas/HolidayDtoV1/properties/projectId/nullable`: absent → `true`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 200, `projectId: null`, recorded 2026-12-19 (2 rows).
- Excerpt: GET /v1/workspaces/{workspaceId}/holidays/in-period → 200, `[].projectId: null`, recorded 2026-12-19.
- Also loosens 1 operation uses of the same definition that have no witness of their own.

### HolidayDtoV1 taskId: allows null

- ID: `holiday-dto-v1-task-id-nullable`, observed, witness rows: 5.
- Operations: `createHoliday` (POST /v1/workspaces/{workspaceId}/holidays), `getHolidays` (GET /v1/workspaces/{workspaceId}/holidays), `getHolidaysInPeriod` (GET /v1/workspaces/{workspaceId}/holidays/in-period), `updateHoliday` (PUT /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- `/components/schemas/HolidayDtoV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: POST /v1/workspaces/{workspaceId}/holidays → 200, `taskId: null`, recorded 2026-12-19 (2 rows).
- Excerpt: GET /v1/workspaces/{workspaceId}/holidays/in-period → 200, `[].taskId: null`, recorded 2026-12-19.
- Also loosens 1 operation uses of the same definition that have no witness of their own.

### HourlyRateDtoV1: allows null

- ID: `hourly-rate-dto-v1-nullable`, observed, witness rows: 22206.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `addUsersCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate), `addUsersHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate), `addUsersToProject` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `createNewProject` (POST /v1/workspaces/{workspaceId}/projects), `createProjectFromTemplate` (POST /v1/workspaces/{workspaceId}/projects/from-template), `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `createWorkspace` (POST /v1/workspaces), `deleteProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}), `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}), `getProjects` (GET /v1/workspaces/{workspaceId}/projects), `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate), `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateEstimate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate), `updateIsProjectTemplate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template), `updateMemberships` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `updateProject` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}), `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- `/components/schemas/HourlyRateDtoV1/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `hourlyRate: null`, recorded 2026-12-15.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `hourlyRate: null`, recorded 2026-12-13 (2 rows).
- Also loosens 30 operation uses of the same definition that have no witness of their own.

### importTimeEntriesAndExpenses responses: declares the recorded reply statuses

- ID: `import-time-entries-and-expenses-responses-status`, observed, witness rows: 161.
- Operations: `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1items~1import/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import → 403, recorded 2026-12-13 (3 rows).

### InvoiceOverviewDtoV1 paid: allows null

- ID: `invoice-overview-dto-v1-paid-nullable`, observed, witness rows: 534.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- `/components/schemas/InvoiceOverviewDtoV1/properties/paid/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items → 200, `paid: null`, recorded 2026-12-13 (3 rows).
- Also loosens 2 operation uses of the same definition that have no witness of their own.

### ofWorkspace: entity-type is a list

- ID: `of-workspace-entity-type-list`, documented, witness rows: 0.
- Operations: `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields).
- Why: The parameter's own example is a JSON array where the schema declares a single string. The values keep their published order and enum. Query serialization of the list is not established by this document.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/schema/type`: `"string"` → `"array"`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/schema/items`: absent → `{"type":"string"}`.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/schema/default`: `null` → absent.
- The document says at `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/example`: `["TIMEENTRY","USER"]`.

### ofWorkspace: accepts the documented optional page parameter

- ID: `of-workspace-page-parameter`, documented, witness rows: 0.
- Operations: `ofWorkspace` (GET /v1/workspaces/{workspaceId}/custom-fields).
- Why: The document's pagination section says every synchronous list accepts an optional 1-indexed integer page that defaults to 1. This list does not declare it.
- `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/-`: absent → (value of 1412 bytes, SHA-256 aceeb4dcc1c2…).
- The document says at `/info/description`: `Our REST API supports pagination for all synchronous GET endpoints that retrieve lists of entities.
When an endpoint accepts the 'page' and 'pageSize' query …`.

### PageableCollectionLogBinDocumentDto: widens the declared type

- ID: `pageable-collection-log-bin-document-dto-type`, observed, witness rows: 103.
- Operations: `getDeletedEntityInfo` (GET /v1/workspaces/{workspaceId}/entities/deleted).
- `/components/schemas/PageableCollectionLogBinDocumentDto/type`: `"object"` → `"array"`.
- Excerpt: GET /v1/workspaces/{workspaceId}/entities/deleted → 200, `(body): <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### PolicyDtoV1 projectId: allows null

- ID: `policy-dto-v1-project-id-nullable`, observed, witness rows: 839.
- Operations: `createPolicy` (POST /v1/workspaces/{workspaceId}/time-off/policies), `findPoliciesForWorkspace` (GET /v1/workspaces/{workspaceId}/time-off/policies), `getPolicy` (GET /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicyStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- `/components/schemas/PolicyDtoV1/properties/projectId/nullable`: absent → `true`.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `projectId: null`, recorded 2026-12-13 (3 rows).

### PolicyDtoV1 userIds: allows null

- ID: `policy-dto-v1-user-ids-nullable`, observed, witness rows: 3.
- Operations: `createPolicy` (POST /v1/workspaces/{workspaceId}/time-off/policies), `findPoliciesForWorkspace` (GET /v1/workspaces/{workspaceId}/time-off/policies), `getPolicy` (GET /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}), `updatePolicyStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- `/components/schemas/PolicyDtoV1/properties/userIds/nullable`: absent → `true`.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-off/policies → 200, `[].userIds: null`, recorded 2026-12-13 (3 rows).
- Also loosens 4 operation uses of the same definition that have no witness of their own.

### ProjectDtoImplV1 duration: allows null

- ID: `project-dto-impl-v1-duration-nullable`, observed, witness rows: 3.
- Operations: `addUsersCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate), `addUsersHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate), `addUsersToProject` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `createNewProject` (POST /v1/workspaces/{workspaceId}/projects), `createProjectFromTemplate` (POST /v1/workspaces/{workspaceId}/projects/from-template), `deleteProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}), `updateEstimate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate), `updateIsProjectTemplate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template), `updateMemberships` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships), `updateProject` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}).
- `/components/schemas/ProjectDtoImplV1/properties/duration/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects → 201, `duration: null`, recorded 2026-12-14.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/from-template → 200, `duration: null`, recorded 2026-12-14.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template → 200, `duration: null`, recorded 2026-12-14.
- Also loosens 7 operation uses of the same definition that have no witness of their own.

### ProjectDtoV1 duration: allows null

- ID: `project-dto-v1-duration-nullable`, observed, witness rows: 2.
- Operations: `getProject` (GET /v1/workspaces/{workspaceId}/projects/{projectId}), `getProjects` (GET /v1/workspaces/{workspaceId}/projects).
- `/components/schemas/ProjectDtoV1/properties/duration/nullable`: absent → `true`.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId} → 200, `duration: null`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects → 200, `[].duration: null`, recorded 2026-12-14.

### ProjectTaskTupleDto taskId: allows null

- ID: `project-task-tuple-dto-task-id-nullable`, observed, witness rows: 595.
- Operations: `createMany` (POST /v1/workspaces/{workspaceId}/templates), `delete_1` (DELETE /v1/workspaces/{workspaceId}/templates/{templateId}), `update` (PATCH /v1/workspaces/{workspaceId}/templates/{templateId}).
- `/components/schemas/ProjectTaskTupleDto/properties/taskId/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 200, `[].projectsAndTasks[].taskId: null`, recorded 2026-12-13 (3 rows).

### publishAssignments responses: declares the recorded reply statuses

- ID: `publish-assignments-responses-status`, observed, witness rows: 141.
- Operations: `publishAssignments` (PUT /v1/workspaces/{workspaceId}/scheduling/assignments/publish).
- `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1publish/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/publish → 403, recorded 2026-12-13 (3 rows).

### RecurringAssignmentDtoV1: allows null

- ID: `recurring-assignment-dto-v1-nullable`, observed, witness rows: 630.
- Operations: `copyAssignment` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy), `createRecurring` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/recurring), `deleteRRecurringAssignment` (DELETE /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}), `editRecurring` (PATCH /v1/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}), `editRecurringPeriod` (PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId}).
- `/components/schemas/RecurringAssignmentDtoV1/nullable`: absent → `true`.
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].recurring: null`, recorded 2026-12-13 (2 rows).
- Excerpt: PUT /v1/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId} → 200, `[].recurring: null`, recorded 2026-12-14.

### removeDefaultValueOfProject responses: declares the recorded reply statuses

- ID: `remove-default-value-of-project-responses-status`, observed, witness rows: 593.
- Operations: `removeDefaultValueOfProject` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields~1{customFieldId}/delete/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields~1{customFieldId}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/custom-fields/{customFieldId} → 400, recorded 2026-12-13 (3 rows).

### removeInvoiceItem responses: declares the recorded reply statuses

- ID: `remove-invoice-item-responses-status`, observed, witness rows: 167.
- Operations: `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}~1items~1{order}/delete/responses/403`: absent → declared (status only).
- Excerpt: DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order} → 403, recorded 2026-12-13 (3 rows).

### replaceMany responses: declares the recorded reply statuses

- ID: `replace-many-responses-status`, observed, witness rows: 99.
- Operations: `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, recorded 2026-12-13 (3 rows).

### resubmitApprovalRequestForOther responses: declares the recorded reply statuses

- ID: `resubmit-approval-request-for-other-responses-status`, observed, witness rows: 6.
- Operations: `resubmitApprovalRequestForOther` (POST /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/resubmit-entries-for-approval).
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1users~1{userId}~1resubmit-entries-for-approval/post/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1users~1{userId}~1resubmit-entries-for-approval/post/responses/403`: absent → declared (status only).
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/users/{userId}/resubmit-entries-for-approval → 400, recorded undated (3 rows).

### resubmitApprovalRequest responses: declares the recorded reply statuses

- ID: `resubmit-approval-request-responses-status`, observed, witness rows: 4.
- Operations: `resubmitApprovalRequest` (POST /v1/workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval).
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1resubmit-entries-for-approval/post/responses/400`: absent → declared (status only).
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval → 400, recorded undated (3 rows).

### saveSharedReportV1 responses: declares the recorded reply statuses

- ID: `save-shared-report-v1-responses-status`, observed, witness rows: 154.
- Operations: `saveSharedReportV1` (POST /v1/workspaces/{workspaceId}/shared-reports).
- `/paths/~1v1~1workspaces~1{workspaceId}~1shared-reports/post/responses/403`: absent → declared (status only).
- Excerpt: POST /v1/workspaces/{workspaceId}/shared-reports → 403, recorded 2026-12-13 (3 rows).

### SchedulingAssignmentCreators: a string, and the value ANYONE

- ID: `scheduling-assignment-creators-type`, observed, witness rows: 1160.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies hold a string where the schema declares an object. While everyone may plan work, Clockify's own reply holds ANYONE: the published list leaves it out, and the properties of the same schema name it. The change loosens these two facets only. EVERYONE stays in the list, and no recording shows it.
- `/components/schemas/SchedulingAssignmentCreators/type`: `"object"` → `"string"`.
- `/components/schemas/SchedulingAssignmentCreators/oneOf/0/enum/-`: `["ADMINS","ADMINS_AND_PROJECT_MANAGERS","EVERYONE"]` → `["ADMINS","ADMINS_AND_PROJECT_MANAGERS","EVERYONE","ANYONE"]`.
- Recorded context: API key, ENTERPRISE; API key, TRIAL, global.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.schedulingSettings.whoCanCreateAssignments: <a value that no published form allows>`, recorded 2026-12-22 (2 rows).
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.schedulingSettings.whoCanCreateAssignments: <a value of another JSON type>`, recorded 2026-12-14.
- Also loosens 20 operation uses of the same definition that have no witness of their own.

### SchedulingProjectsTotalsDtoV1 taskId: allows null

- ID: `scheduling-projects-totals-dto-v1-task-id-nullable`, observed, witness rows: 2.
- Operations: `getFilteredProjectTotals` (POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals), `getProjectTotals` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals), `getProjectTotalsForSingleProject` (GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId}).
- `/components/schemas/SchedulingProjectsTotalsDtoV1/properties/taskId/nullable`: absent → `true`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: GET /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals/{projectId} → 200, `taskId: null`, recorded 2026-12-19.
- Excerpt: POST /v1/workspaces/{workspaceId}/scheduling/assignments/projects/totals → 200, `[].taskId: null`, recorded 2026-12-19.
- Also loosens 1 operation uses of the same definition that have no witness of their own.

### setCostRateForUser responses: declares the recorded reply statuses

- ID: `set-cost-rate-for-user-responses-status`, observed, witness rows: 54.
- Operations: `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1cost-rate/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate → 403, recorded 2026-12-15 (3 rows).

### setHourlyRateForUser responses: declares the recorded reply statuses

- ID: `set-hourly-rate-for-user-responses-status`, observed, witness rows: 63.
- Operations: `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1hourly-rate/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1hourly-rate/put/responses/403`: absent → declared (status only).
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate → 400, recorded undated.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate → 403, recorded 2026-12-15 (2 rows).

### setTaskCostRate responses: declares the recorded reply statuses

- ID: `set-task-cost-rate-responses-status`, observed, witness rows: 235.
- Operations: `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{id}~1cost-rate/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate → 403, recorded 2026-12-13 (3 rows).

### setTaskHourlyRate responses: declares the recorded reply statuses

- ID: `set-task-hourly-rate-responses-status`, observed, witness rows: 234.
- Operations: `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{id}~1hourly-rate/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate → 403, recorded 2026-12-13 (3 rows).

### setWorkspaceCostRate responses: declares the recorded reply statuses

- ID: `set-workspace-cost-rate-responses-status`, observed, witness rows: 54.
- Operations: `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1cost-rate/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/cost-rate → 403, recorded 2026-12-15 (3 rows).

### setWorkspaceHourlyRate responses: declares the recorded reply statuses

- ID: `set-workspace-hourly-rate-responses-status`, observed, witness rows: 54.
- Operations: `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1hourly-rate/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/hourly-rate → 403, recorded 2026-12-15 (3 rows).

### stopRunningTimeEntry responses: declares the recorded reply statuses

- ID: `stop-running-time-entry-responses-status`, observed, witness rows: 197.
- Operations: `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/patch/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/patch/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/patch/responses/404`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 400, recorded 2026-12-13 (3 rows).

### TaskDtoV1 duration: allows null

- ID: `task-dto-v1-duration-nullable`, observed, witness rows: 59.
- Operations: `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate), `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate), `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- `/components/schemas/TaskDtoV1/properties/duration/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `duration: null`, recorded 2026-12-14.
- Excerpt: GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 200, `[].duration: null`, recorded 2026-12-13 (2 rows).
- Also loosens 3 operation uses of the same definition that have no witness of their own.

### TaskStatus: widens the declared type

- ID: `task-status-type`, observed, witness rows: 2277.
- Operations: `createTask` (POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `deleteTask` (DELETE /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTask` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}), `getTasks` (GET /v1/workspaces/{workspaceId}/projects/{projectId}/tasks), `setTaskCostRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/cost-rate), `setTaskHourlyRate` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{id}/hourly-rate), `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- `/components/schemas/TaskStatus/type`: `"object"` → `"string"`.
- Excerpt: POST /v1/workspaces/{workspaceId}/projects/{projectId}/tasks → 201, `status: <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### TaxType: a string value

- ID: `tax-type-type`, documented, witness rows: 0.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: The schema's own example and its only alternative are strings, while it declares type object, which no published value satisfies.
- `/components/schemas/TaxType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/TaxType/example`: `SIMPLE`.

### TemplateDtoImpl weekStart: allows null

- ID: `template-dto-impl-week-start-nullable`, observed, witness rows: 595.
- Operations: `createMany` (POST /v1/workspaces/{workspaceId}/templates), `delete_1` (DELETE /v1/workspaces/{workspaceId}/templates/{templateId}), `update` (PATCH /v1/workspaces/{workspaceId}/templates/{templateId}).
- `/components/schemas/TemplateDtoImpl/properties/weekStart/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/templates → 200, `[].weekStart: null`, recorded 2026-12-13 (3 rows).

### TimeEntryDtoImplV1 description: allows null

- ID: `time-entry-dto-impl-v1-description-nullable`, observed, witness rows: 1053.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/components/schemas/TimeEntryDtoImplV1/properties/description/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries → 201, `description: null`, recorded 2026-12-13 (3 rows).
- Also loosens 3 operation uses of the same definition that have no witness of their own.

### TimeEntryDtoImplV1 projectId: allows null

- ID: `time-entry-dto-impl-v1-project-id-nullable`, observed, witness rows: 2707.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/components/schemas/TimeEntryDtoImplV1/properties/projectId/nullable`: absent → `true`.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].projectId: null`, recorded 2026-12-13 (3 rows).

### TimeEntryDtoImplV1 tagIds: allows null

- ID: `time-entry-dto-impl-v1-tag-ids-nullable`, observed, witness rows: 3328.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/components/schemas/TimeEntryDtoImplV1/properties/tagIds/nullable`: absent → `true`.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].tagIds: null`, recorded 2026-12-13 (3 rows).

### TimeEntryDtoImplV1 taskId: allows null

- ID: `time-entry-dto-impl-v1-task-id-nullable`, observed, witness rows: 4801.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/components/schemas/TimeEntryDtoImplV1/properties/taskId/nullable`: absent → `true`.
- Excerpt: DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].taskId: null`, recorded 2026-12-13 (3 rows).

### TimeEntryDtoV1 description: allows null

- ID: `time-entry-dto-v1-description-nullable`, observed, witness rows: 237.
- Operations: `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- `/components/schemas/TimeEntryDtoV1/properties/description/nullable`: absent → `true`.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].description: null`, recorded 2026-12-13 (3 rows).

### TimeEntryDtoV1 projectId: allows null

- ID: `time-entry-dto-v1-project-id-nullable`, observed, witness rows: 238.
- Operations: `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- `/components/schemas/TimeEntryDtoV1/properties/projectId/nullable`: absent → `true`.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].projectId: null`, recorded 2026-12-13 (3 rows).

### TimeEntryDtoV1 taskId: allows null

- ID: `time-entry-dto-v1-task-id-nullable`, observed, witness rows: 477.
- Operations: `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries).
- `/components/schemas/TimeEntryDtoV1/properties/taskId/nullable`: absent → `true`.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries → 200, `[].taskId: null`, recorded 2026-12-13 (3 rows).

### TimeEntryId: widens the declared type

- ID: `time-entry-id-type`, observed, witness rows: 83.
- Operations: `updateInvoicedStatus` (PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced).
- `/components/schemas/TimeEntryId/type`: `"object"` → `"string"`.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced → 200, `timeEntryIds[]: <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### TimeEntryReportTotals: allows null

- ID: `time-entry-report-totals-nullable`, observed, witness rows: 38.
- Operations: `generateDetailedReport` (POST /v1/workspaces/{workspaceId}/reports/detailed), `generateSharedReportV1` (GET /v1/shared-reports/{id}), `generateSummaryReport` (POST /v1/workspaces/{workspaceId}/reports/summary), `generateWeeklyReport` (POST /v1/workspaces/{workspaceId}/reports/weekly).
- `/components/schemas/TimeEntryReportTotals/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/reports/detailed → 200, `totals[]: null`, recorded 2026-12-13 (3 rows).
- Also loosens 2 operation uses of the same definition that have no witness of their own.

### TimeEntryWithRatesDtoV1 projectId: allows null

- ID: `time-entry-with-rates-dto-v1-project-id-nullable`, observed, witness rows: 3171.
- Operations: `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/components/schemas/TimeEntryWithRatesDtoV1/properties/projectId/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].projectId: null`, recorded 2026-12-13 (3 rows).

### TimeEntryWithRatesDtoV1 tagIds: allows null

- ID: `time-entry-with-rates-dto-v1-tag-ids-nullable`, observed, witness rows: 2346.
- Operations: `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/components/schemas/TimeEntryWithRatesDtoV1/properties/tagIds/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].tagIds: null`, recorded 2026-12-13 (3 rows).

### TimeEntryWithRatesDtoV1 taskId: allows null

- ID: `time-entry-with-rates-dto-v1-task-id-nullable`, observed, witness rows: 4276.
- Operations: `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/components/schemas/TimeEntryWithRatesDtoV1/properties/taskId/nullable`: absent → `true`.
- Excerpt: POST /v1/workspaces/{workspaceId}/time-entries/batch → 200, `[].taskId: null`, recorded 2026-12-13 (3 rows).

### TimeIntervalDtoV1 duration: allows null

- ID: `time-interval-dto-v1-duration-nullable`, observed, witness rows: 3976.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/components/schemas/TimeIntervalDtoV1/properties/duration/nullable`: absent → `true`.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 200, `[].timeInterval.duration: null`, recorded 2026-12-14 (2 rows).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/{id} → 200, `timeInterval.duration: null`, recorded 2026-12-13.
- Also loosens 7 operation uses of the same definition that have no witness of their own.

### TimeIntervalDtoV1 end: allows null

- ID: `time-interval-dto-v1-end-nullable`, observed, witness rows: 3976.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `deleteMany` (DELETE /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `duplicateTimeEntry` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries/{id}/duplicate), `getInProgressTimeEntries` (GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress), `getMultipleTimeEntries` (POST /v1/workspaces/{workspaceId}/time-entries/batch), `getTimeEntries` (GET /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `getTimeEntry` (GET /v1/workspaces/{workspaceId}/time-entries/{id}), `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `stopRunningTimeEntry` (PATCH /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/components/schemas/TimeIntervalDtoV1/properties/end/nullable`: absent → `true`.
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/status/in-progress → 200, `[].timeInterval.end: null`, recorded 2026-12-14 (2 rows).
- Excerpt: GET /v1/workspaces/{workspaceId}/time-entries/{id} → 200, `timeInterval.end: null`, recorded 2026-12-13.
- Also loosens 7 operation uses of the same definition that have no witness of their own.

### updateApprovalStatus responses: declares the recorded reply statuses

- ID: `update-approval-status-responses-status`, observed, witness rows: 12.
- Operations: `updateApprovalStatus` (PATCH /v1/workspaces/{workspaceId}/approval-requests/{approvalRequestId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1approval-requests~1{approvalRequestId}/patch/responses/403`: absent → declared (status only).
- Recorded context: TRIAL.
- Excerpt:  /v1/workspaces/{workspaceId}/approval-requests/{approvalRequestId} → 403, recorded undated (3 rows).

### updateBalanceAssignment responses: declares the recorded reply statuses

- ID: `update-balance-assignment-responses-status`, observed, witness rows: 6.
- Operations: `updateBalanceAssignment` (PUT /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1assignment~1{balanceAssignmentId}~1user~1{userId}~1policy~1{policyId}/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId} → 403, recorded 2026-12-16 (3 rows).

### updateBalance responses: declares the recorded reply statuses

- ID: `update-balance-responses-status`, observed, witness rows: 7.
- Operations: `updateBalance` (PATCH /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1policy~1{policyId}/patch/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1policy~1{policyId}/patch/responses/404`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/balance/policy/{policyId} → 403, recorded 2026-12-16 (3 rows).

### updateCategory responses: declares the recorded reply statuses

- ID: `update-category-responses-status`, observed, witness rows: 183.
- Operations: `updateCategory` (PUT /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories~1{categoryId}/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/expenses/categories/{categoryId} → 403, recorded 2026-12-13 (3 rows).

### updateClient responses: declares the recorded reply statuses

- ID: `update-client-responses-status`, observed, witness rows: 232.
- Operations: `updateClient` (PUT /v1/workspaces/{workspaceId}/clients/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/clients/{id} → 403, recorded 2026-12-13 (3 rows).

### UpdateCustomFieldRequestV1 workspaceDefaultValue: not limited to an object

- ID: `update-custom-field-request-v1-workspace-default-value-any-value`, documented, witness rows: 0.
- Operations: `editCustomField` (PUT /v1/workspaces/{workspaceId}/custom-fields/{customFieldId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UpdateCustomFieldRequestV1/properties/workspaceDefaultValue/type`: `"object"` → absent.
- The document says at `/components/schemas/UpdateCustomFieldRequestV1/properties/workspaceDefaultValue/example`: `["Manila"]`.

### UpdateCustomFieldRequest value: not limited to an object

- ID: `update-custom-field-request-value-any-value`, documented, witness rows: 0.
- Operations: `createForOthers` (POST /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `createTimeEntry` (POST /v1/workspaces/{workspaceId}/time-entries), `replaceMany` (PUT /v1/workspaces/{workspaceId}/user/{userId}/time-entries), `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UpdateCustomFieldRequest/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UpdateCustomFieldRequest/properties/value/example`: `new value`.

### updateEstimate responses: declares the recorded reply statuses

- ID: `update-estimate-responses-status`, observed, witness rows: 206.
- Operations: `updateEstimate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1estimate/patch/responses/403`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/estimate → 403, recorded 2026-12-13 (3 rows).

### updateExpenseCategoryStatus responses: declares the recorded reply statuses

- ID: `update-expense-category-status-responses-status`, observed, witness rows: 183.
- Operations: `updateExpenseCategoryStatus` (PATCH /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}/status).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1categories~1{categoryId}~1status/patch/responses/403`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/expenses/categories/{categoryId}/status → 403, recorded 2026-12-13 (3 rows).

### updateExpense responses: declares the recorded reply statuses

- ID: `update-expense-responses-status`, observed, witness rows: 358.
- Operations: `updateExpense` (PUT /v1/workspaces/{workspaceId}/expenses/{expenseId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/expenses/{expenseId} → 403, recorded 2026-12-13 (3 rows).

### updateHoliday responses: declares the recorded reply statuses

- ID: `update-holiday-responses-status`, observed, witness rows: 156.
- Operations: `updateHoliday` (PUT /v1/workspaces/{workspaceId}/holidays/{holidayId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/put/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1{holidayId}/put/responses/404`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/holidays/{holidayId} → 400, recorded 2026-12-19.
- Excerpt: PUT /v1/workspaces/{workspaceId}/holidays/{holidayId} → 403, recorded 2026-12-13 (2 rows).

### updateInvoice responses: declares the recorded reply statuses

- ID: `update-invoice-responses-status`, observed, witness rows: 168.
- Operations: `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1{invoiceId}/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId} → 403, recorded 2026-12-13 (3 rows).

### updateInvoiceSettings responses: declares the recorded reply statuses

- ID: `update-invoice-settings-responses-status`, observed, witness rows: 3.
- Operations: `updateInvoiceSettings` (PUT /v1/workspaces/{workspaceId}/invoices/settings).
- `/paths/~1v1~1workspaces~1{workspaceId}~1invoices~1settings/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/invoices/settings → 403, recorded 2026-12-16 (3 rows).

### updateInvoicedStatus responses: declares the recorded reply statuses

- ID: `update-invoiced-status-responses-status`, observed, witness rows: 246.
- Operations: `updateInvoicedStatus` (PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1invoiced/patch/responses/403`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-entries/invoiced → 403, recorded 2026-12-13 (3 rows).

### updateIsProjectTemplate responses: declares the recorded reply statuses

- ID: `update-is-project-template-responses-status`, observed, witness rows: 7.
- Operations: `updateIsProjectTemplate` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1template/patch/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1template/patch/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template → 400, recorded 2026-12-19.
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/template → 403, recorded 2026-12-14 (2 rows).

### updateMemberProfileWithAdditionalData responses: declares the recorded reply statuses

- ID: `update-member-profile-with-additional-data-responses-status`, observed, witness rows: 299.
- Operations: `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1member-profile~1{userId}/patch/responses/403`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/member-profile/{userId} → 403, recorded 2026-12-13 (3 rows).

### updateMemberships responses: declares the recorded reply statuses

- ID: `update-memberships-responses-status`, observed, witness rows: 174.
- Operations: `updateMemberships` (PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1memberships/patch/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1memberships/patch/responses/500`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/projects/{projectId}/memberships → 403, recorded 2026-12-13 (3 rows).

### UpdatePolicyRequestV1 required: archived and hasExpiration are optional

- ID: `update-policy-request-v1-required`, observed, witness rows: 1.
- Operations: `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- `/components/schemas/UpdatePolicyRequestV1/required`: `["allowHalfDay","allowNegativeBalance","approve","archived","everyoneIncludingNew","hasExpiration","name"]` → `["allowHalfDay","allowNegativeBalance","approve","everyoneIncludingNew","name"]`.
- Recorded context: API key, ENTERPRISE, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/policies/{id} → 200, `(body): <required>`, recorded 2026-12-19.

### updatePolicy responses: declares the recorded reply statuses

- ID: `update-policy-responses-status`, observed, witness rows: 168.
- Operations: `updatePolicy` (PUT /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/put/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/policies/{id} → 400, recorded 2026-12-19.
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, recorded 2026-12-13 (2 rows).

### updatePolicyStatus responses: declares the recorded reply statuses

- ID: `update-policy-status-responses-status`, observed, witness rows: 167.
- Operations: `updatePolicyStatus` (PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies~1{id}/patch/responses/403`: absent → declared (status only).
- Excerpt: PATCH /v1/workspaces/{workspaceId}/time-off/policies/{id} → 403, recorded 2026-12-13 (3 rows).

### updateProject responses: declares the recorded reply statuses

- ID: `update-project-responses-status`, observed, witness rows: 236.
- Operations: `updateProject` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId} → 400, recorded 2026-12-14.
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId} → 403, recorded 2026-12-13 (2 rows).

### updateSharedReportV1 responses: declares the recorded reply statuses

- ID: `update-shared-report-v1-responses-status`, observed, witness rows: 154.
- Operations: `updateSharedReportV1` (PUT /v1/workspaces/{workspaceId}/shared-reports/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1shared-reports~1{id}/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/shared-reports/{id} → 403, recorded 2026-12-13 (3 rows).

### updateTag responses: declares the recorded reply statuses

- ID: `update-tag-responses-status`, observed, witness rows: 247.
- Operations: `updateTag` (PUT /v1/workspaces/{workspaceId}/tags/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1tags~1{id}/put/responses/403`: absent → declared (status only).
- Recorded context: API key, ENTERPRISE, global; API key, TRIAL, global.
- Excerpt: PUT /v1/workspaces/{workspaceId}/tags/{id} → 400, recorded 2026-12-21 (2 rows).
- Excerpt: PUT /v1/workspaces/{workspaceId}/tags/{id} → 403, recorded 2026-12-13.

### updateTask responses: declares the recorded reply statuses

- ID: `update-task-responses-status`, observed, witness rows: 40.
- Operations: `updateTask` (PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/put/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1tasks~1{taskId}/put/responses/404`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId} → 403, recorded 2026-12-13 (3 rows).

### updateTimeEntry responses: declares the recorded reply statuses

- ID: `update-time-entry-responses-status`, observed, witness rows: 397.
- Operations: `updateTimeEntry` (PUT /v1/workspaces/{workspaceId}/time-entries/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/put/responses/403`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1time-entries~1{id}/put/responses/404`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/time-entries/{id} → 400, recorded 2026-12-13 (3 rows).

### updateUserGroup responses: declares the recorded reply statuses

- ID: `update-user-group-responses-status`, observed, witness rows: 164.
- Operations: `updateUserGroup` (PUT /v1/workspaces/{workspaceId}/user-groups/{id}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{id}/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1user-groups~1{id}/put/responses/403`: absent → declared (status only).
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/user-groups/{id} → 400, recorded undated.
- Excerpt: PUT /v1/workspaces/{workspaceId}/user-groups/{id} → 403, recorded 2026-12-13 (2 rows).

### updateUserStatus responses: declares the recorded reply statuses

- ID: `update-user-status-responses-status`, observed, witness rows: 14.
- Operations: `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}/put/responses/400`: absent → declared (status only).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}/put/responses/403`: absent → declared (status only).
- Recorded context: TRIAL; API key, TRIAL, global.
- Excerpt:  /v1/workspaces/{workspaceId}/users/{userId} → 400, recorded undated.
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId} → 403, recorded 2026-12-15 (2 rows).

### updateWebhook responses: declares the recorded reply statuses

- ID: `update-webhook-responses-status`, observed, witness rows: 144.
- Operations: `updateWebhook` (PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- `/paths/~1v1~1workspaces~1{workspaceId}~1webhooks~1{webhookId}/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId} → 403, recorded 2026-12-13 (3 rows).

### UpsertUserCustomFieldRequestV1 value: not limited to an object

- ID: `upsert-user-custom-field-request-v1-value-any-value`, documented, witness rows: 0.
- Operations: `upsertUserCustomFieldValue` (PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UpsertUserCustomFieldRequestV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UpsertUserCustomFieldRequestV1/properties/value/example`: `20231211-12345`.

### UpsertUserCustomFieldRequest value: not limited to an object

- ID: `upsert-user-custom-field-request-value-any-value`, documented, witness rows: 0.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UpsertUserCustomFieldRequest/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UpsertUserCustomFieldRequest/properties/value/example`: `20231211-12345`.

### upsertUserCustomFieldValue responses: declares the recorded reply statuses

- ID: `upsert-user-custom-field-value-responses-status`, observed, witness rows: 290.
- Operations: `upsertUserCustomFieldValue` (PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value).
- `/paths/~1v1~1workspaces~1{workspaceId}~1users~1{userId}~1custom-field~1{customFieldId}~1value/put/responses/403`: absent → declared (status only).
- Excerpt: PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value → 403, recorded 2026-12-13 (3 rows).

### UserCustomFieldValueDtoV1 value: not limited to an object

- ID: `user-custom-field-value-dto-v1-value-any-value`, documented, witness rows: 0.
- Operations: `filterUsersOfWorkspace` (POST /v1/workspaces/{workspaceId}/users/info), `getLoggedUser` (GET /v1/user), `getManagersOfUser` (GET /v1/workspaces/{workspaceId}/users/{userId}/managers), `getUsersOfWorkspace` (GET /v1/workspaces/{workspaceId}/users), `upsertUserCustomFieldValue` (PUT /v1/workspaces/{workspaceId}/users/{userId}/custom-field/{customFieldId}/value).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UserCustomFieldValueDtoV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UserCustomFieldValueDtoV1/properties/value/example`: `20231211-12345`.

### UserCustomFieldValueFullDtoV1 value: not limited to an object

- ID: `user-custom-field-value-full-dto-v1-value-any-value`, documented, witness rows: 0.
- Operations: `getMemberProfile` (GET /v1/workspaces/{workspaceId}/member-profile/{userId}), `updateMemberProfileWithAdditionalData` (PATCH /v1/workspaces/{workspaceId}/member-profile/{userId}).
- Why: The property's own example is not an object, and custom field values take several JSON types. The type is removed rather than replaced, so no published value is excluded.
- `/components/schemas/UserCustomFieldValueFullDtoV1/properties/value/type`: `"object"` → absent.
- The document says at `/components/schemas/UserCustomFieldValueFullDtoV1/properties/value/example`: `Asian`.

### VisibleZeroFieldsInvoice: a list of values

- ID: `visible-zero-fields-invoice-list`, documented, witness rows: 0.
- Operations: `addInvoiceItem` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items), `createInvoicePayment` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments), `deletePaymentById` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}), `duplicateInvoice` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/duplicate), `getInvoice` (GET /v1/workspaces/{workspaceId}/invoices/{invoiceId}), `getInvoicesInfo` (POST /v1/workspaces/{workspaceId}/invoices/info), `importTimeEntriesAndExpenses` (POST /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/import), `removeInvoiceItem` (DELETE /v1/workspaces/{workspaceId}/invoices/{invoiceId}/items/{order}), `updateInvoice` (PUT /v1/workspaces/{workspaceId}/invoices/{invoiceId}).
- Why: The schema's own example is a JSON array of the listed values, while the schema declares an object composed of one string. The list keeps every published value, including those added on 18 December.
- `/components/schemas/VisibleZeroFieldsInvoice/type`: `"object"` → `"array"`.
- `/components/schemas/VisibleZeroFieldsInvoice/items`: absent → `{"type":"string","enum":["TAX","TAX_2","DISCOUNT"]}`.
- `/components/schemas/VisibleZeroFieldsInvoice/oneOf/0`: `{"type":"string","enum":["TAX","TAX_2","DISCOUNT"]}` → absent.
- `/components/schemas/VisibleZeroFieldsInvoice/oneOf`: `[{"type":"string","enum":["TAX","TAX_2","DISCOUNT"]}]` → absent.
- The document says at `/components/schemas/VisibleZeroFieldsInvoice/example`: `["TAX","TAX_2","DISCOUNT"]`.

### WebhookEventTriggerSourceType: widens the declared type

- ID: `webhook-event-trigger-source-type-type`, observed, witness rows: 2700.
- Operations: `createWebhook` (POST /v1/workspaces/{workspaceId}/webhooks), `generateNewToken` (PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token), `getAddonWebhooks` (GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks), `getWebhook` (GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}), `getWebhooks` (GET /v1/workspaces/{workspaceId}/webhooks), `updateWebhook` (PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- `/components/schemas/WebhookEventTriggerSourceType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/WebhookEventTriggerSourceType/example`: `PROJECT_ID`.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 201, `triggerSourceType: <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### WebhookEventType: widens the declared type

- ID: `webhook-event-type-type`, observed, witness rows: 2700.
- Operations: `createWebhook` (POST /v1/workspaces/{workspaceId}/webhooks), `generateNewToken` (PATCH /v1/workspaces/{workspaceId}/webhooks/{webhookId}/token), `getAddonWebhooks` (GET /v1/workspaces/{workspaceId}/addons/{addonId}/webhooks), `getWebhook` (GET /v1/workspaces/{workspaceId}/webhooks/{webhookId}), `getWebhooks` (GET /v1/workspaces/{workspaceId}/webhooks), `updateWebhook` (PUT /v1/workspaces/{workspaceId}/webhooks/{webhookId}).
- `/components/schemas/WebhookEventType/type`: `"object"` → `"string"`.
- The document says at `/components/schemas/WebhookEventType/example`: `NEW_PROJECT`.
- Excerpt: POST /v1/workspaces/{workspaceId}/webhooks → 201, `webhookEvent: <a value of another JSON type>`, recorded 2026-12-13 (3 rows).

### WorkspaceSettingsDtoV1 adminOnlyPages: a list of page names

- ID: `workspace-settings-dto-v1-admin-only-pages-list`, observed, witness rows: 3602.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- Why: Recorded replies hold a JSON array of page names where the schema declares one string with a scalar enum. The page names keep their published enum. Uniqueness and size limits are not part of this correction.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/type`: `"string"` → `"array"`.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/items`: absent → `{"type":"string","enum":["PROJECT","TEAM","REPORTS"]}`.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/items/enum`: absent → `["PROJECT","TEAM","REPORTS"]`.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/enum`: `["PROJECT","TEAM","REPORTS"]` → absent.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/default`: `""` → absent.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.adminOnlyPages: <a value outside the published enum>`, recorded 2026-12-13 (3 rows).
- Also loosens 32 operation uses of the same definition that have no witness of their own.

### WorkspaceSettingsDtoV1 kioskAuthType: adds recorded values; allows null

- ID: `workspace-settings-dto-v1-kiosk-auth-type-enum-nullable`, observed, witness rows: 2316.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- `/components/schemas/WorkspaceSettingsDtoV1/properties/kioskAuthType/enum/-`: `["PIN_4_DIGITS","PIN_6_DIGITS","QR_CODE"]` → `["PIN_4_DIGITS","PIN_6_DIGITS","QR_CODE",null]`.
- `/components/schemas/WorkspaceSettingsDtoV1/properties/kioskAuthType/nullable`: absent → `true`.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.kioskAuthType: <a value outside the published enum>`, recorded 2026-12-14 (3 rows).
- Also loosens 20 operation uses of the same definition that have no witness of their own.

### WorkspaceSettingsDtoV1 lockTimeEntries: allows null

- ID: `workspace-settings-dto-v1-lock-time-entries-nullable`, observed, witness rows: 1784.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- `/components/schemas/WorkspaceSettingsDtoV1/properties/lockTimeEntries/nullable`: absent → `true`.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.lockTimeEntries: null`, recorded 2026-12-13 (3 rows).
- Also loosens 5 operation uses of the same definition that have no witness of their own.

### WorkspaceSettingsDtoV1 lockTimeZone: allows null

- ID: `workspace-settings-dto-v1-lock-time-zone-nullable`, observed, witness rows: 8.
- Operations: `addLimitedUsers` (POST /v1/workspaces/{workspaceId}/limited-users), `addUsers` (POST /v1/workspaces/{workspaceId}/users), `createWorkspace` (POST /v1/workspaces), `getWorkspaceOfUser` (GET /v1/workspaces/{workspaceId}), `getWorkspacesOfUser` (GET /v1/workspaces), `removeMember` (DELETE /v1/workspaces/{workspaceId}/users/{userId}), `setCostRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/cost-rate), `setHourlyRateForUser` (PUT /v1/workspaces/{workspaceId}/users/{userId}/hourly-rate), `setWorkspaceCostRate` (PUT /v1/workspaces/{workspaceId}/cost-rate), `setWorkspaceHourlyRate` (PUT /v1/workspaces/{workspaceId}/hourly-rate), `updateUserStatus` (PUT /v1/workspaces/{workspaceId}/users/{userId}).
- `/components/schemas/WorkspaceSettingsDtoV1/properties/lockTimeZone/nullable`: absent → `true`.
- Excerpt: GET /v1/workspaces/{workspaceId} → 200, `workspaceSettings.lockTimeZone: null`, recorded 2026-12-13 (3 rows).
- Also loosens 10 operation uses of the same definition that have no witness of their own.

## A. Local deviations the SDK keeps, not offered

Unless an entry gives another reason: No recording or Clockify document decides this difference, and an SDK caller depends on it. Each entry ends with the probe that can decide it.

- **AutomaticAccrualRequest timeUnit** (`automatic-accrual-request-time-unit-kept`). Probe: Create an isolated policy, then PUT the same accrual with unit omitted and with a unit distinct from the policy default. Compare read-back units and amounts.
- **CostRateRequest since format** (`cost-rate-request-since-format-kept`). Probe: For an embedded task cost rate compare a valid UTC instant, an impossible date and a missing offset. Read back the task.
- **CostRateRequestV1 since format** (`cost-rate-request-v1-since-format-kept`). Probe: Set only the project cost rate date. Compare a valid UTC instant, an impossible date and a missing offset. Read the resulting effective date.
- **CreateExpenseV1Request required** (`create-expense-v1-request-required-kept`). Probe: With project requirements disabled, compare a complete multipart expense with one omitting only file, one omitting only projectId and one omitting both. Read back created expenses.
- **CustomFieldDefaultValuesDtoV1 value nullable** (`custom-field-default-values-dto-v1-value-nullable-kept`). Probe: Read defaults from fresh workspace listings of text, number, checkbox and multiselect fields with and without overrides. Distinguish absent and null. Keep the documented arms separate.
- **CustomFieldFilterV1 value oneOf** (`custom-field-filter-v1-value-one-of-kept`). Probe: Compare matched and unmatched values by field type for each report. Number is documented. Test other arms without inferring a closed union.
- **CustomFieldRequestV1 required** (`custom-field-request-v1-required-kept`). Probe: Compare omitted, false and true on temporary definitions and inspect fresh workspace list results. This does not establish a server default.
- **CustomFieldType enum** (`custom-field-type-enum-kept`). Probe: Regenerate against a nested-only enum and verify the constant and its import in wrapper/internal/capability-entity.ts:5. Wire data cannot distinguish equivalent declarations.
- **DetailedFilterV1 sortColumn enum** (`detailed-filter-v1-sort-column-enum-kept`). Probe: Compare a listed column with a candidate outside the enum for each report kind. Verify sorting, rejection or ignored input before widening.
- **EntityCreationPermission oneOf** (`entity-creation-permission-one-of-kept`). Probe: Read settings with a named creator alongside an all-users setting. Capture each of the three property types, `value` and `creators`. Keep the documented string alternative.
- **generateSharedReportV1 responses 200 application/json** (`generate-shared-report-v1-responses-200-application-json-kept`). Probe: For the same private report request JSON, CSV and PDF. Record status, Content-Type and actual format. PDF is a generator dependency only. No direct consumer required XLSX or removal of the wildcard.
- **getBalancesForUser parameters 3 type** (`get-balances-for-user-parameters-3-type-kept`). Probe: For a test user assigned two policies, compare sizes 1, 2 and a nonnumeric value. Inspect actual page lengths and validation. Decimal digits on the URL cannot alone distinguish TS string and integer types.
- **getClients parameters 6 type** (`get-clients-parameters-6-type-kept`). Probe: List active and archived marked clients by the same search term, comparing omitted, true, false and invalid text. Capture the serialized value. A boolean and its text spelling can have identical wire bytes.
- **getCustomFieldsOfProject parameters 3 type** (`get-custom-fields-of-project-parameters-3-type-kept`). Probe: Compare scalar, repeated and comma-separated project filters on known field types. A singleton array serializing as one value cannot prove multi-value support or a closed enum.
- **getCustomFieldsOfProject parameters 5** (`get-custom-fields-of-project-parameters-5-kept`). Probe: Repeat the paging comparison on a single project with multiple associations. Detect ignored parameters by repeated IDs.
- **getHolidays parameters 3** (`get-holidays-parameters-3-kept`). Probe: With at least two visible holidays compare page-size=1 and pageSize=1 on pages 1 and 2. Check lengths, distinct IDs and Last-Page.
- **getTimeEntries parameters 13 type** (`get-time-entries-parameters-13-type-kept`). Probe: With a running and a completed entry compare omitted, true, false and invalid text on the same user. Check the returned IDs.
- **getUsersOfWorkspace parameters 11 type** (`get-users-of-workspace-parameters-11-type-kept`). Probe: Compare omitted, true and false on one manager account, retaining query and role-key presence. String `"true"` and a boolean serialize identically. Internal typing is distinguishable only in SDK tests.
- **HourlyRateRequest since format** (`hourly-rate-request-since-format-kept`). Probe: For an embedded task and a membership rate separately compare an impossible date, a valid UTC instant and a missing offset. Read both back.
- **MemberProfileFullRequestV1 workingDays enum** (`member-profile-full-request-v1-working-days-enum-kept`). Probe: On a disposable profile compare a two-day array and the documented serialized text, read the resulting days after each and restore. Preserve weekday constraints on members.
- **NegativeBalanceRequest amountValidForTimeUnit** (`negative-balance-request-amount-valid-for-time-unit-kept`). Probe: On a test policy with a fixed negative allowance, compare omitted, false and true, with other settings fixed. Check response validation and resulting allowance. An absent echo is inconclusive.
- **NegativeBalanceRequest timeUnit** (`negative-balance-request-time-unit-kept`). Probe: PUT a negative allowance with unit omitted, then with DAYS and HOURS on equivalent test policies. Check accepted units and read-back amount.
- **ofWorkspace parameters 5** (`of-workspace-parameters-5-kept`). Probe: With at least two entries compare pages 1 and 2 at size 1 against the unpaged IDs and Last-Page. Verify any upper bound independently.
- **ProjectDtoImplV1 required** (`project-dto-impl-v1-required-kept`). Probe: Capture the complete creation response for a minimal named project and a fully populated one. Compare their keys with GET.
- **ProjectDtoImplV1 required** (`project-dto-impl-v1-required-kept-2`). Probe: On a marked project compare complete PUT responses before and after an archive toggle with a GET after each.
- **ProjectDtoV1 clientId** (`project-dto-v1-client-id-kept`). Probe: Read and list a project bound to a marked client alongside one with no client. Compare the ID with the parent, separately for each operation.
- **ProjectDtoV1 client** (`project-dto-v1-client-kept`). Probe: List linked and unlinked projects with hydration on and off. Check object, null or missing.
- **ProjectDtoV1 clientName** (`project-dto-v1-client-name-kept`). Probe: List linked and unlinked projects and compare the linked name with the fixture.
- **ProjectDtoV1 currency** (`project-dto-v1-currency-kept`). Probe: List projects with and without an explicit currency, keeping only field presence and kind.
- **ProjectDtoV1 customFields** (`project-dto-v1-custom-fields-kept`). Probe: List a project with a marked field with hydration on and off. Check array membership.
- **ProjectDtoV1 estimateReset** (`project-dto-v1-estimate-reset-kept`). Probe: List a project with monthly estimate reset enabled and one with it disabled. Compare keys and value kinds.
- **ProjectDtoV1 expenses** (`project-dto-v1-expenses-kept`). Probe: List a project with a marked expense under both hydration settings. Compare missing, empty and populated arrays.
- **ProjectDtoV1 favorite** (`project-dto-v1-favorite-kept`). Probe: List a marked favorite and a control as the same user and check for a boolean.
- **ProjectDtoV1 required** (`project-dto-v1-required-kept`). Probe: Compare key presence and nulls for marked active and archived projects with and without hydration across visible roles.
- **ProjectDtoV1 required** (`project-dto-v1-required-kept-2`). Probe: Compare individual project GET replies under both hydration settings for active and archived projects. Check identity and each replacement field.
- **ProjectDtoV1 tasks** (`project-dto-v1-tasks-kept`). Probe: Read and list a project with one known active task with hydration on and off. Check the array and task ID.
- **SharedReportRequestV1 required** (`shared-report-request-v1-required-kept`). Probe: Omit type while supplying a valid filter and name. Compare response and stored type against an explicit SUMMARY control.
- **TaskDtoV1 active** (`task-dto-v1-active-kept`). Probe: List an ACTIVE and a DONE task. Record whether a separate active boolean exists and whether it tracks status.
- **TaskRequestV1 billable** (`task-request-v1-billable-kept`). Probe: Create a task whose explicit billable value differs from its parent and compare with an omitted-value control. Verify with GET.
- **TimeEntryDtoImplV1 approval fields: the SDK keeps them nullable** (`time-entry-dto-impl-v1-approval-nullable-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows approvalStatus, detailedApprovalStatus and currentApprovalLevel as null on create replies and currentApprovalLevel as null on update replies, where the 18 December schema declares a string enum and an integer; update replies carried UNSUBMITTED for both statuses while later reads of the same entry carried null. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Probe: In the Trial corpus, create, update and read an unsubmitted, a pending and an approved entry with the recorder keeping the three approval fields; check null against the declared types.
- **TimeEntryWithRatesDtoV1 approvalRequestId** (`time-entry-with-rates-dto-v1-approval-request-id-kept`). Probe: GET and list entries before and after approval. Distinguish missing, null and the linked approval ID.
- **TimeEntryWithRatesDtoV1 approvalStatus** (`time-entry-with-rates-dto-v1-approval-status-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows approvalStatus on get and list replies, null on an entry never submitted, and absent with hydrated=true. The schema of these replies does not declare it. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Probe: In the Trial corpus, read and list an unsubmitted, a pending and an approved entry with the recorder keeping approvalStatus; check presence, null and values, also with hydrated=true.
- **TimeEntryWithRatesDtoV1 currentApprovalLevel** (`time-entry-with-rates-dto-v1-current-approval-level-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows currentApprovalLevel on get and list replies, null on an entry never submitted, and absent with hydrated=true. The schema of these replies does not declare it. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Probe: In the Trial corpus, read and list an unsubmitted, a pending and an approved entry with the recorder keeping currentApprovalLevel; check presence, null and values, also with hydrated=true.
- **TimeEntryWithRatesDtoV1 description nullable** (`time-entry-with-rates-dto-v1-description-nullable-kept`). Probe: List entries created with omitted and empty descriptions. Check each JSON state. `wrapper/changes.ts:43` already widens the local feed type, so test whether this can remain a feed-only rule in 1.2.
- **TimeEntryWithRatesDtoV1 detailedApprovalStatus** (`time-entry-with-rates-dto-v1-detailed-approval-status-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows detailedApprovalStatus on get and list replies, null on an entry never submitted, and absent with hydrated=true. The schema of these replies does not declare it. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Probe: In the Trial corpus, read and list an unsubmitted, a pending and an approved entry with the recorder keeping detailedApprovalStatus; check presence, null and values, also with hydrated=true.
- **TimeEntryWithRatesDtoV1 kiosk** (`time-entry-with-rates-dto-v1-kiosk-kept`). Probe: List a kiosk entry and a manual control with hydration toggled. Check object, null or missing.
- **TimeEntryWithRatesDtoV1 project** (`time-entry-with-rates-dto-v1-project-kept`). Probe: List and batch-read a project entry with hydration toggled. Check object versus ID-only result.
- **TimeEntryWithRatesDtoV1 tags** (`time-entry-with-rates-dto-v1-tags-kept`). Probe: List and batch-read a tagged entry with hydration toggled and compare the nested tag IDs.
- **TimeEntryWithRatesDtoV1 task** (`time-entry-with-rates-dto-v1-task-kept`). Probe: List and batch-read a task entry with hydration toggled and compare the nested task ID.
- **TimeEntryWithRatesDtoV1 user** (`time-entry-with-rates-dto-v1-user-kept`). Probe: List an entry with hydration toggled and compare the nested user ID with the path.
- **TimeIntervalDtoV1 offEnd** (`time-interval-dto-v1-off-end-kept`). Probe: Compare end offset presence and JSON kind on running and completed entries at a timezone boundary.
- **TimeIntervalDtoV1 offStart** (`time-interval-dto-v1-off-start-kept`). Probe: List an entry spanning a timezone offset change, checking the start offset key and JSON kind.
- **TimeIntervalDtoV1 zonedStart and zonedEnd: the SDK reads them as text** (`time-interval-dto-v1-zoned-kept`). The developer workspace recording spec/evidence/drift/time-entry-approval-fields-2026-12-19.json (2026-12-19) shows timeInterval.zonedStart and zonedEnd on create, get, list and update replies as wall-clock text in the entry owner's timeZone without an offset (2026-12-19T13:19:00), which the declared date-time format rejects. This proposal cites only the Trial corpus and Clockify text, and the Trial recorder does not keep the field, so the difference is not offered. An SDK caller depends on the local form. Probe: In the Trial corpus, record entries of users in two time zones, one across a daylight-saving change, with the recorder keeping zonedStart, zonedEnd and timeZone; check the text form.
- **UpdateCustomFieldRequestV1 workspaceDefaultValue nullable** (`update-custom-field-request-v1-workspace-default-value-nullable-kept`). Probe: On a disposable field with a nonempty default compare omitted, explicit null and unchanged value. Read back the value after each.
- **UpdateCustomFieldRequestV1 workspaceDefaultValue oneOf** (`update-custom-field-request-v1-workspace-default-value-one-of-kept`). Probe: For an eligible field type compare an object default with the documented type, checking acceptance and later read-back. Do not infer that the alternatives are exhaustive.
- **UpdateInvoiceRequestV1 billFrom** (`update-invoice-request-v1-bill-from-kept`). Probe: PUT one synthetic billFrom change on an unsent draft and compare GET with the unchanged control.
- **UpdateInvoiceRequestV1 clientAddress** (`update-invoice-request-v1-client-address-kept`). Probe: PUT only a synthetic clientAddress change on an unsent draft and check the subsequent GET for the new value.
- **UpdateInvoiceRequestV1 visibleZeroFields type** (`update-invoice-request-v1-visible-zero-fields-type-kept`). Probe: Compare a scalar TAX, an array containing TAX and a two-entry array on equivalent drafts. Check field presence on GET.
- **UpdateProjectRequest costRateSet** (`update-project-request-cost-rate-set-kept`). Probe: Compare omission, true and false with identical explicit cost rates. Re-read both the rate and effective date.
- **UpdateProjectRequest hourlyRateSet** (`update-project-request-hourly-rate-set-kept`). Probe: Compare omission, true and false with identical explicit hourly rates. Re-read both the rate and effective date.
- **UpdateSharedReportRequestV1 filter** (`update-shared-report-request-v1-filter-kept`). Probe: Change only the date range of a private report and inspect the rendered interval on a fresh read. Compare a name-only control.
- **uploadImage requestBody required** (`upload-image-request-body-required-kept`). Probe: Compare POST without a body, empty multipart and a tiny valid image. Check which cases reach image creation. Separately check that the exact MCP tool rejects missing body before dispatch.
- **UserDtoV1 required** (`user-dto-v1-required-kept`). Probe: List accounts including limited and inactive members with different visibility. Retain each key separately and check ID type.
- **UserDtoV1 required** (`user-dto-v1-required-kept-2`). Probe: Read the current user under each authorized credential class with alternate memberships settings and check the ID key separately.
- **UserDtoV1 roles** (`user-dto-v1-roles-kept`). Probe: List a workspace with a known manager with include-roles on and off. Retain the role container and item types. No dependency established for the three other operations using this DTO.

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

Each held in every retained reply of its scan. Recordings cannot show that Clockify never sends another form. A scan with no context used an API key on the Trial plan in the global region.

- **AccountStatus enum** (`account-status-enum-regularity`). `/components/schemas/AccountStatus/enum`: absent → `["ACTIVE","DELETED","LIMITED","LIMITED_DELETED","NOT_REGISTERED","PENDING_EMAIL_VERIFICATION"]`. Scan: 222 rows, 3 operation uses.
- **AssignmentCreateRequestV1 end format** (`assignment-create-request-v1-end-format-regularity`). `/components/schemas/AssignmentCreateRequestV1/properties/end/format`: absent → `"date-time"`. Scan: 219 rows, 1 operation uses.
- **AssignmentCreateRequestV1 start format** (`assignment-create-request-v1-start-format-regularity`). `/components/schemas/AssignmentCreateRequestV1/properties/start/format`: absent → `"date-time"`. Scan: 219 rows, 1 operation uses.
- **AssignmentUpdateRequestV1 end format** (`assignment-update-request-v1-end-format-regularity`). `/components/schemas/AssignmentUpdateRequestV1/properties/end/format`: absent → `"date-time"`. Scan: 47 rows, 1 operation uses.
- **AssignmentUpdateRequestV1 start format** (`assignment-update-request-v1-start-format-regularity`). `/components/schemas/AssignmentUpdateRequestV1/properties/start/format`: absent → `"date-time"`. Scan: 47 rows, 1 operation uses.
- **ChangeInvoiceStatusRequestV1 required** (`change-invoice-status-request-v1-required-regularity`). `/components/schemas/ChangeInvoiceStatusRequestV1/required`: absent → `["invoiceStatus"]`. Scan: 52 rows, 1 operation uses.
- **ChangePolicyStatusRequestV1 status enum** (`change-policy-status-request-v1-status-enum-regularity`). `/components/schemas/ChangePolicyStatusRequestV1/properties/status/enum`: `["ACTIVE","ALL","ARCHIVED"]` → `["ACTIVE","ARCHIVED"]`. Scan: 241 rows, 1 operation uses.
- **ClientDtoV1 required** (`client-dto-v1-required-regularity`). `/components/schemas/ClientDtoV1/required`: absent → `["archived","id","name","workspaceId"]`. Scan: 1379 rows, 2 operation uses.
- **ClientWithCurrencyDtoV1 required** (`client-with-currency-dto-v1-required-regularity`). `/components/schemas/ClientWithCurrencyDtoV1/required`: absent → `["archived","id","name","workspaceId"]`. Scan: 1568 rows, 3 operation uses.
- **CopyAssignmentRequestV1 required** (`copy-assignment-request-v1-required-regularity`). `/components/schemas/CopyAssignmentRequestV1/required`: `["userId"]` → `["seriesUpdateOption","userId"]`. Scan: 47 rows, 1 operation uses.
- **CostRateRequestV1 since format** (`cost-rate-request-v1-since-format-regularity`). `/components/schemas/CostRateRequestV1/properties/since/format`: absent → `"date-time"`. Scan: 6 rows, 1 operation uses.
- **CreateClientRequestV1 required** (`create-client-request-v1-required-regularity`). `/components/schemas/CreateClientRequestV1/required`: absent → `["name"]`. Scan: 654 rows, 1 operation uses.
- **createExpense requestBody required** (`create-expense-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1expenses/post/requestBody/required`: `false` → `true`. Scan: 536 rows, 1 operation uses.
- **CreateInvoicePaymentRequest required** (`create-invoice-payment-request-required-regularity`). `/components/schemas/CreateInvoicePaymentRequest/required`: absent → `["amount"]`. Scan: 4 rows, 1 operation uses.
- **CreateTimeEntryRequest start minLength** (`create-time-entry-request-start-min-length-regularity`). `/components/schemas/CreateTimeEntryRequest/properties/start/minLength`: absent → `1`. Scan: 10430 rows, 2 operation uses.
- **CustomFieldDtoV1 entityType enum** (`custom-field-dto-v1-entity-type-enum-regularity`). `/components/schemas/CustomFieldDtoV1/properties/entityType/enum`: absent → `["TIMEENTRY","USER"]`. Scan: 4564 rows, 5 operation uses.
- **CustomFieldDtoV1 status enum** (`custom-field-dto-v1-status-enum-regularity`). `/components/schemas/CustomFieldDtoV1/properties/status/enum`: absent → `["INACTIVE","INVISIBLE","VISIBLE"]`. Scan: 4564 rows, 5 operation uses.
- **CustomFieldDtoV1 type enum** (`custom-field-dto-v1-type-enum-regularity`). `/components/schemas/CustomFieldDtoV1/properties/type/enum`: absent → `["CHECKBOX","DROPDOWN_MULTIPLE","DROPDOWN_SINGLE","LINK","NUMBER","TXT"]`. Scan: 4564 rows, 5 operation uses.
- **CustomFieldProjectDefaultValuesRequest defaultValue oneOf** (`custom-field-project-default-values-request-default-value-one-of-regularity`). `/components/schemas/CustomFieldProjectDefaultValuesRequest/properties/defaultValue/oneOf`: absent → `[{"format":"double","type":"number"},{"items":{"type":"string"},"type":"array"},{"type":"boolean"},{"type":"object"},{"type":"string"}]`. Scan: 452 rows, 1 operation uses.
- **ExpenseCategoryArchiveV1Request required** (`expense-category-archive-v1-request-required-regularity`). `/components/schemas/ExpenseCategoryArchiveV1Request/required`: absent → `["archived"]`. Scan: 360 rows, 1 operation uses.
- **findPoliciesForWorkspace parameters 1 maxLength** (`find-policies-for-workspace-parameters-1-max-length-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1policies/get/parameters/1/schema/maxLength`: absent → `1000`. Scan: 42 rows, 1 operation uses.
- **generateAttendanceReport requestBody required** (`generate-attendance-report-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1attendance/post/requestBody/required`: `false` → `true`. Scan: 264 rows, 1 operation uses.
- **generateDetailedReport requestBody required** (`generate-detailed-report-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1detailed/post/requestBody/required`: `false` → `true`. Scan: 1933 rows, 1 operation uses.
- **generateSummaryReport requestBody required** (`generate-summary-report-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1summary/post/requestBody/required`: `false` → `true`. Scan: 1945 rows, 1 operation uses.
- **generateWeeklyReport requestBody required** (`generate-weekly-report-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1reports~1weekly/post/requestBody/required`: `false` → `true`. Scan: 1920 rows, 1 operation uses.
- **getAllAssignments parameters 2 format** (`get-all-assignments-parameters-2-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1all/get/parameters/2/schema/format`: absent → `"date-time"`. Scan: 2095 rows, 1 operation uses.
- **getAllAssignments parameters 3 format** (`get-all-assignments-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1all/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 2095 rows, 1 operation uses.
- **getBalancesForUser parameters 3 format** (`get-balances-for-user-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1user~1{userId}/get/parameters/3/schema/format`: absent → `"int32"`. Scan: 370 rows, 1 operation uses.
- **getCreatedEntityInfo parameters 1 items enum** (`get-created-entity-info-parameters-1-items-enum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1created/get/parameters/1/schema/items/enum`: absent → `["APPROVAL_REQUESTS","BALANCE","CLIENTS","CUSTOM_FIELDS","HOLIDAYS","INVOICES","PROJECTS","PTO_POLICY","SCHEDULED_ASSIGNMENT","TAGS","TASKS","TIME_ENTRY","TIME_ENTRY_CUSTOM_FIELD_VALUE","TIME_ENTRY_RATE","TIME_OFF_REQUEST","USER","USER_GROUPS"]`. Scan: 104 rows, 1 operation uses.
- **getCustomFieldsOfProject parameters 3 items** (`get-custom-fields-of-project-parameters-3-items-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields/get/parameters/3/schema/items`: absent → `{"enum":["TIMEENTRY","USER"],"type":"string"}`. Scan: 1668 rows, 1 operation uses.
- **getDeletedEntityInfo parameters 1 items enum** (`get-deleted-entity-info-parameters-1-items-enum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1deleted/get/parameters/1/schema/items/enum`: absent → `["APPROVAL_REQUESTS","BALANCE","CLIENTS","CUSTOM_FIELDS","HOLIDAYS","INVOICES","PROJECTS","PTO_POLICY","SCHEDULED_ASSIGNMENT","TAGS","TASKS","TIME_ENTRY","TIME_ENTRY_CUSTOM_FIELD_VALUE","TIME_ENTRY_RATE","TIME_OFF_REQUEST","USER","USER_GROUPS"]`. Scan: 105 rows, 1 operation uses.
- **getHolidaysInPeriod parameters 2 format** (`get-holidays-in-period-parameters-2-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1in-period/get/parameters/2/schema/format`: absent → `"date-time"`. Scan: 530 rows, 1 operation uses.
- **getHolidaysInPeriod parameters 3 format** (`get-holidays-in-period-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1holidays~1in-period/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 530 rows, 1 operation uses.
- **getProjectTotalsForSingleProject parameters 2 format** (`get-project-totals-for-single-project-parameters-2-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals~1{projectId}/get/parameters/2/schema/format`: absent → `"date-time"`. Scan: 380 rows, 1 operation uses.
- **getProjectTotalsForSingleProject parameters 3 format** (`get-project-totals-for-single-project-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals~1{projectId}/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 380 rows, 1 operation uses.
- **getProjectTotals parameters 2 format** (`get-project-totals-parameters-2-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals/get/parameters/2/schema/format`: absent → `"date-time"`. Scan: 122 rows, 1 operation uses.
- **getProjectTotals parameters 3 format** (`get-project-totals-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1projects~1totals/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 122 rows, 1 operation uses.
- **getSharedReportsV1 parameters 1 minimum** (`get-shared-reports-v1-parameters-1-minimum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1shared-reports/get/parameters/1/schema/minimum`: absent → `1`. Scan: 1259 rows, 1 operation uses.
- **getTimeEntries parameters 11 minimum** (`get-time-entries-parameters-11-minimum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/parameters/11/schema/minimum`: absent → `1`. Scan: 39 rows, 1 operation uses.
- **getTimeEntries parameters 3 format** (`get-time-entries-parameters-3-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/parameters/3/schema/format`: absent → `"date-time"`. Scan: 41 rows, 1 operation uses.
- **getTimeEntries parameters 4 format** (`get-time-entries-parameters-4-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1user~1{userId}~1time-entries/get/parameters/4/schema/format`: absent → `"date-time"`. Scan: 41 rows, 1 operation uses.
- **getUpdatedEntityInfo parameters 1 items enum** (`get-updated-entity-info-parameters-1-items-enum-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1entities~1updated/get/parameters/1/schema/items/enum`: absent → `["APPROVAL_REQUESTS","BALANCE","CLIENTS","CUSTOM_FIELDS","HOLIDAYS","INVOICES","PROJECTS","PTO_POLICY","SCHEDULED_ASSIGNMENT","TAGS","TASKS","TIME_ENTRY","TIME_ENTRY_CUSTOM_FIELD_VALUE","TIME_ENTRY_RATE","TIME_OFF_REQUEST","USER","USER_GROUPS"]`. Scan: 104 rows, 1 operation uses.
- **getUserTotalsForSingleUser parameters 4 format** (`get-user-totals-for-single-user-parameters-4-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1users~1{userId}~1totals/get/parameters/4/schema/format`: absent → `"date-time"`. Scan: 379 rows, 1 operation uses.
- **getUserTotalsForSingleUser parameters 5 format** (`get-user-totals-for-single-user-parameters-5-format-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1scheduling~1assignments~1users~1{userId}~1totals/get/parameters/5/schema/format`: absent → `"date-time"`. Scan: 379 rows, 1 operation uses.
- **HourlyRateRequestV1 since format** (`hourly-rate-request-v1-since-format-regularity`). `/components/schemas/HourlyRateRequestV1/properties/since/format`: absent → `"date-time"`. Scan: 18 rows, 1 operation uses.
- **ofWorkspace parameters 3 items** (`of-workspace-parameters-3-items-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters/3/schema/items`: absent → `{"enum":["TIMEENTRY","USER"],"type":"string"}`. Scan: 3291 rows, 1 operation uses.
- **PatchProjectTemplateRequest required** (`patch-project-template-request-required-regularity`). `/components/schemas/PatchProjectTemplateRequest/required`: absent → `["isTemplate"]`. Scan: 467 rows, 1 operation uses.
- **PublishAssignmentsRequestV1 end format** (`publish-assignments-request-v1-end-format-regularity`). `/components/schemas/PublishAssignmentsRequestV1/properties/end/format`: absent → `"date-time"`. Scan: 46 rows, 1 operation uses.
- **PublishAssignmentsRequestV1 start format** (`publish-assignments-request-v1-start-format-regularity`). `/components/schemas/PublishAssignmentsRequestV1/properties/start/format`: absent → `"date-time"`. Scan: 46 rows, 1 operation uses.
- **RecurringAssignmentRequestV1 required** (`recurring-assignment-request-v1-required-regularity`). `/components/schemas/RecurringAssignmentRequestV1/required`: absent → `["repeat","weeks"]`. Scan: 47 rows, 1 operation uses.
- **RecurringAssignmentRequestV1 weeks maximum** (`recurring-assignment-request-v1-weeks-maximum-regularity`). `/components/schemas/RecurringAssignmentRequestV1/properties/weeks/maximum`: absent → `99`. Scan: 47 rows, 1 operation uses.
- **RecurringAssignmentRequestV1 weeks minimum** (`recurring-assignment-request-v1-weeks-minimum-regularity`). `/components/schemas/RecurringAssignmentRequestV1/properties/weeks/minimum`: absent → `1`. Scan: 47 rows, 1 operation uses.
- **StatusTimeOffRequestV1Request required** (`status-time-off-request-v1-request-required-regularity`). `/components/schemas/StatusTimeOffRequestV1Request/required`: absent → `["status"]`. Scan: 54 rows, 1 operation uses.
- **SummaryFilterV1 groups items enum** (`summary-filter-v1-groups-items-enum-regularity`). `/components/schemas/SummaryFilterV1/properties/groups/items/enum`: absent → `["CLIENT","DATE","MONTH","PROJECT","TAG","TASK","TIMEENTRY","USER","WEEK"]`. Scan: 1945 rows, 1 operation uses.
- **SummaryFilterV1 groups maxItems** (`summary-filter-v1-groups-max-items-regularity`). `/components/schemas/SummaryFilterV1/properties/groups/maxItems`: absent → `3`. Scan: 1945 rows, 1 operation uses.
- **SummaryFilterV1 groups minItems** (`summary-filter-v1-groups-min-items-regularity`). `/components/schemas/SummaryFilterV1/properties/groups/minItems`: absent → `1`. Scan: 1945 rows, 1 operation uses.
- **SummaryFilterV1 groups uniqueItems** (`summary-filter-v1-groups-unique-items-regularity`). `/components/schemas/SummaryFilterV1/properties/groups/uniqueItems`: absent → `true`. Scan: 1945 rows, 1 operation uses.
- **SummaryFilterV1 required** (`summary-filter-v1-required-regularity`). `/components/schemas/SummaryFilterV1/required`: absent → `["groups"]`. Scan: 1945 rows, 1 operation uses.
- **TagDtoV1 required** (`tag-dto-v1-required-regularity`). `/components/schemas/TagDtoV1/required`: absent → `["archived","id","name","workspaceId"]`. Scan: 2251 rows, 5 operation uses.
- **TagRequest required** (`tag-request-required-regularity`). `/components/schemas/TagRequest/required`: absent → `["name"]`. Scan: 900 rows, 1 operation uses.
- **TaskDtoV1 required** (`task-dto-v1-required-regularity`). `/components/schemas/TaskDtoV1/required`: absent → `["billable","id","name","projectId","status"]`. Scan: 2089 rows, 7 operation uses.
- **TaskStatus enum** (`task-status-enum-regularity`). `/components/schemas/TaskStatus/enum`: absent → `["ACTIVE","ALL","DONE"]`. Scan: 2089 rows, 7 operation uses.
- **TimeEntryDtoImplV1 required** (`time-entry-dto-impl-v1-required-regularity`). `/components/schemas/TimeEntryDtoImplV1/required`: absent → `["billable","description","id","isLocked","timeInterval","type","userId","workspaceId"]`. Scan: 3089 rows, 2 operation uses.
- **TimeEntryWithRatesDtoV1 required** (`time-entry-with-rates-dto-v1-required-regularity`). `/components/schemas/TimeEntryWithRatesDtoV1/required`: absent → `["billable","description","id","isLocked","timeInterval","type","userId","workspaceId"]`. Scan: 6849 rows, 2 operation uses.
- **TimeIntervalDtoV1 required** (`time-interval-dto-v1-required-regularity`). `/components/schemas/TimeIntervalDtoV1/required`: absent → `["start"]`. Scan: 9938 rows, 4 operation uses.
- **UpdateClientRequestV1 allOf** (`update-client-request-v1-all-of-regularity`). `/components/schemas/UpdateClientRequestV1/allOf`: absent → `[{"properties":{"address":{"type":"string"},"email":{"format":"email","type":"string"},"name":{"type":"string"},"note":{"type":"string"}},"required":["name"],"type":"object"},{"properties":{"archived":{"default":false,"type":"boolean"},"ccEmails":{"items":{"format":"email","type":"string"},"maxItems":3,"type":"array"},"currencyId":{"type":"string"}},"type":"object"}]`. Scan: 727 rows, 1 operation uses.
- **UpdateCustomFieldRequest sourceType enum** (`update-custom-field-request-source-type-enum-regularity`). `/components/schemas/UpdateCustomFieldRequest/properties/sourceType/enum`: `["PROJECT","TIMEENTRY","WORKSPACE"]` → `["PROJECT","WORKSPACE"]`. Scan: 148 rows, 1 operation uses.
- **UpdateCustomFieldRequestV1 required** (`update-custom-field-request-v1-required-regularity`). `/components/schemas/UpdateCustomFieldRequestV1/required`: `["name"]` → `["name","type"]`. Scan: 89 rows, 1 operation uses.
- **updateExpense requestBody required** (`update-expense-request-body-required-regularity`). `/paths/~1v1~1workspaces~1{workspaceId}~1expenses~1{expenseId}/put/requestBody/required`: `false` → `true`. Scan: 115 rows, 1 operation uses.
- **UpdatePolicyRequestV1 required** (`update-policy-request-v1-required-regularity`). `/components/schemas/UpdatePolicyRequestV1/required`: `["allowHalfDay","allowNegativeBalance","approve","archived","everyoneIncludingNew","hasExpiration","name"]` → `["allowHalfDay","allowNegativeBalance","approve","everyoneIncludingNew","name","userGroups","users"]`. Scan: 54 rows, 1 operation uses; API key, Trial plan (the original recording context) and Enterprise plan (the developer workspace), global region.
- **UpdatePolicyRequestV1 toilSyncMethod enum** (`update-policy-request-v1-toil-sync-method-enum-regularity`). `/components/schemas/UpdatePolicyRequestV1/properties/toilSyncMethod/enum`: absent → `["ADD_NEW_USERS","IGNORE_NEW_USERS","REMOVE_USERS"]`. Scan: 53 rows, 1 operation uses.
- **UpdateTimeEntryBulkRequest required** (`update-time-entry-bulk-request-required-regularity`). `/components/schemas/UpdateTimeEntryBulkRequest/required`: `["id"]` → `["end","id","start"]`. Scan: 977 rows, 1 operation uses.
- **UpdateTimeEntryRequest allOf** (`update-time-entry-request-all-of-regularity`). `/components/schemas/UpdateTimeEntryRequest/allOf`: absent → (value of 543 bytes, SHA-256 bd0f39da4e39…). Scan: 1408 rows, 1 operation uses.
- **UpdateUserGroupRequest required** (`update-user-group-request-required-regularity`). `/components/schemas/UpdateUserGroupRequest/required`: absent → `["name"]`. Scan: 54 rows, 1 operation uses.
- **UserGroupRequest required** (`user-group-request-required-regularity`). `/components/schemas/UserGroupRequest/required`: absent → `["name"]`. Scan: 407 rows, 1 operation uses.
- **WebhookEventTriggerSourceType enum** (`webhook-event-trigger-source-type-enum-regularity`). `/components/schemas/WebhookEventTriggerSourceType/enum`: absent → `["ASSIGNMENT_ID","EXPENSE_ID","PROJECT_ID","TAG_ID","TASK_ID","USER_ID","WORKSPACE_ID"]`. Scan: 2645 rows, 4 operation uses.
- **WebhookEventType enum** (`webhook-event-type-enum-regularity`). `/components/schemas/WebhookEventType/enum`: absent → `["APPROVAL_REQUEST_STATUS_UPDATED","ASSIGNMENT_CREATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED","ASSIGNMENT_UPDATED","BALANCE_UPDATED","BILLABLE_RATE_UPDATED","CLIENT_DELETED","CLIENT_UPDATED","COST_RATE_UPDATED","EXPENSE_CREATED","EXPENSE_DELETED","EXPENSE_RESTORED","EXPENSE_UPDATED","INVOICE_UPDATED","LIMITED_USERS_ADDED_TO_WORKSPACE","NEW_APPROVAL_REQUEST","NEW_CLIENT","NEW_INVOICE","NEW_PROJECT","NEW_TAG","NEW_TASK","NEW_TIMER_STARTED","NEW_TIME_ENTRY","PROJECT_DELETED","PROJECT_UPDATED","TAG_DELETED","TAG_UPDATED","TASK_DELETED","TASK_UPDATED","TIMER_STOPPED","TIME_ENTRY_DELETED","TIME_ENTRY_RESTORED","TIME_ENTRY_SPLIT","TIME_ENTRY_UPDATED","TIME_OFF_REQUESTED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_STARTED","TIME_OFF_REQUEST_UPDATED","TIME_OFF_REQUEST_WITHDRAWN","USERS_INVITED_TO_WORKSPACE","USER_ACTIVATED_ON_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_EMAIL_CHANGED","USER_GROUP_CREATED","USER_GROUP_DELETED","USER_GROUP_UPDATED","USER_JOINED_WORKSPACE","USER_UPDATED"]`. Scan: 1725 rows, 4 operation uses.
- **WeeklyFilterV1 group enum** (`weekly-filter-v1-group-enum-regularity`). `/components/schemas/WeeklyFilterV1/properties/group/enum`: absent → `["PROJECT","USER"]`. Scan: 1920 rows, 1 operation uses.
- **WeeklyFilterV1 required** (`weekly-filter-v1-required-regularity`). `/components/schemas/WeeklyFilterV1/required`: absent → `["group","subgroup"]`. Scan: 1920 rows, 1 operation uses.
- **WeeklyFilterV1 subgroup enum** (`weekly-filter-v1-subgroup-enum-regularity`). `/components/schemas/WeeklyFilterV1/properties/subgroup/enum`: absent → `["TIME"]`. Scan: 1920 rows, 1 operation uses.
- **WorkspaceSettingsDtoV1 adminOnlyPages items** (`workspace-settings-dto-v1-admin-only-pages-items-regularity`). `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/items`: absent → `{"enum":["PROJECT","REPORTS","TEAM"],"type":"string"}`. Scan: 138 rows, 5 operation uses.
- **WorkspaceSettingsDtoV1 adminOnlyPages uniqueItems** (`workspace-settings-dto-v1-admin-only-pages-unique-items-regularity`). `/components/schemas/WorkspaceSettingsDtoV1/properties/adminOnlyPages/uniqueItems`: absent → `true`. Scan: 1792 rows, 6 operation uses.
