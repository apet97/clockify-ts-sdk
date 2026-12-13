// Namespaced phantom properties keep ESM, CJS and the dependency-free testkit structurally compatible.
// Plain inputs retain their previous meaning while a different brand cannot use the raw alternative.
export type Unit<K extends string> = number & { readonly "@apet97/clockify115/unit": K };
export type UnbrandedNumber = number & { readonly "@apet97/clockify115/unit"?: never };
export type UnbrandedString = string & { readonly "@apet97/clockify115/id"?: never };
export type Identifier<K extends string> = string & { readonly "@apet97/clockify115/id": K };
