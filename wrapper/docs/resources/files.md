# files

`client.files`: 1 method. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `uploadImage`

Add a photo

`UploadImageFilesRequest`:

- `file` (`Blob | File | Buffer | Uint8Array | string`, required) — Image to be uploaded
