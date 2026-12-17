export type Unit<K extends string> = number & { readonly "@apet97/clockify115/unit": K };
export type UnbrandedNumber = number & { readonly "@apet97/clockify115/unit"?: never };
export type UnbrandedString = string & { readonly "@apet97/clockify115/id"?: never };
export type Identifier<K extends string> = string & { readonly "@apet97/clockify115/id": K };
