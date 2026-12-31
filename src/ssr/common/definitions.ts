import { KeyStore, PrimStore, RefStore, BakedVal } from "./serialize";

export let SSR = "dlssr" as const;
export let SSR_DATA = SSR + "-d";
export let SSR_ID = SSR + "i";

export let CSS_IDENT = "dlcss-";

export type SsrComponentKey = string & { __brand: 0 }; // `${number}.${number}...` or ""
export type SsrElementKey = string & { __brand: 1 }; // `${SsrComponentKey}:${number}`
export type SsrMapAsyncKey = string & { __brand: 2 }; // `${SsrComponentKey}#${number}`

export type TextInfo = [
	parsedIndex: number,
	...[parentCounter: number | null, length: number][],
];
export type CommentInfo = [parsedIndex: number, parentCounter: number];

export interface SsrStateData {
	k /* keys */: KeyStore;
	p /* prims */: PrimStore;
	r /* refs */: RefStore;
	d /* data */: Record<SsrComponentKey, BakedVal>;
	o /* order */: (SsrComponentKey | SsrMapAsyncKey)[];
	s /* scopes */: Record<string, SsrComponentKey>;
}

export interface SsrData extends SsrStateData {
	// keyed by `parent` param
	t /* texts */: Record<SsrElementKey, TextInfo[]>;
	c /* comments */: Record<SsrElementKey, CommentInfo[]>;
}
