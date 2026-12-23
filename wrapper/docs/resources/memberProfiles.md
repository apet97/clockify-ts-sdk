# memberProfiles

`client.memberProfiles`: 2 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `get`

Get a member's profile

`GetMemberProfilesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)

## `update`

Update a member's profile

`UpdateMemberProfilesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `imageUrl` (`string`, optional) — Represents an image url. A field that can only be updated for limited users.
- `name` (`string`, optional) — Deprecated. Represents name of the user and can only be updated for limited users.
- `removeProfileImage` (`boolean`, optional) — Indicates whether to remove profile image or not.
- `userCustomFields` (`ClockifyApi.UpsertUserCustomFieldRequest[]`, optional) — Represents a list of upsert user custom field objects.
- `weekStart` (`ClockifyApi.UsersDayOfWeek`, optional)
- `workCapacity` (`string`, optional) — Represents work capacity as a time duration in ISO-8601 format. For example, PT7H.
- `workingDays` (`("MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY")[]`, optional) — Live Clockify serializes working days as an array of day enum strings; JSON-encoded strings are rejected.

## Types

### `UpsertUserCustomFieldRequest`

- `customFieldId` (`string`, required)
- `value` (`unknown | null`, optional) — Represents custom field value.
