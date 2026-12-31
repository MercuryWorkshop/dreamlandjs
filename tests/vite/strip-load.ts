import { check, test } from "../harness.ts";
import { stripLoad } from "../../dist/vite.js";

let strip = (code: string): string | undefined =>
	(stripLoad() as any).transform.call(
		{
			error(msg: string) {
				throw new Error(msg);
			},
		},
		code,
		"/test.js"
	)?.code;
let squash = (code?: string) => code?.replace(/\s+/g, " ").trim();

let cases: [name: string, input: string, output: string | undefined][] = [
	[
		"arrow",
		`import { db } from "db"; function A() { this.cx.load = async () => ({ x: await db() }); }`,
		`function A() { this.cx.load = void 0; }`,
	],
	[
		"function and parentheses",
		`import { db } from "db"; function A() { (this.cx).load = (async function () { return db; }); }`,
		`function A() { (this.cx).load = (void 0); }`,
	],
	[
		"function reference",
		`import { load } from "db"; function A() { if (x) this.cx.load = load; }`,
		`function A() { if (x) this.cx.load = void 0; }`,
	],
	[
		"aliased this",
		`import { db } from "db"; function A() { let self = this; self.cx.load = async () => db; }`,
		`function A() { let self = this; self.cx.load = void 0; }`,
	],
	[
		"dynamic import",
		`function A() { this.cx.load = async () => (await import("db")).x; }`,
		`function A() { this.cx.load = void 0; }`,
	],
	[
		"partly used imports",
		`import D, { a as b, c } from "x"; function A() { this.cx.load = async () => D(b); return c; }`,
		`import { c } from "x"; function A() { this.cx.load = void 0; return c; }`,
	],
	[
		"default import survives named",
		`import D, { a } from "x"; function A() { this.cx.load = async () => a; return D; }`,
		`import D from "x"; function A() { this.cx.load = void 0; return D; }`,
	],
	[
		"namespace import",
		`import * as ns from "x"; function A() { this.cx.load = async () => ns.y; }`,
		`function A() { this.cx.load = void 0; }`,
	],
	[
		"transitive declarations",
		`import D from "x"; const db = new D(); function get(n) { return n ? get(n - 1) : db; } class Q { q = get; } function A() { this.cx.load = async () => new Q(); }`,
		`function A() { this.cx.load = void 0; }`,
	],
	[
		"some declarators",
		`import { f } from "x"; let a = f(), b = 1, c = f(), d = f(); function A() { this.cx.load = async () => a + c + d; return b; }`,
		`let b = 1; function A() { this.cx.load = void 0; return b; }`,
	],
	[
		"declarators around a component",
		`import { f } from "x"; let a = f(), A = function () { this.cx.load = async () => [a, b]; }, b = f(); export { A };`,
		`let A = function () { this.cx.load = void 0; }; export { A };`,
	],
	[
		"destructuring goes only when all of it is dead",
		`import { f, g } from "x"; let { a, b } = f(), { c, d } = g(); function A() { this.cx.load = async () => [a, c, d]; return b; }`,
		`import { f } from "x"; let { a, b } = f(); function A() { this.cx.load = void 0; return b; }`,
	],
	[
		"shadowed names don't count as uses",
		`import { db } from "x"; function A() { this.cx.load = async () => db; } function B(db) { return db; }`,
		`function A() { this.cx.load = void 0; } function B(db) { return db; }`,
	],
	[
		"exports, unused and bare imports are kept",
		`import "side"; import { unused } from "u"; import { f } from "x"; export const db = f(); function A() { this.cx.load = async () => db; }`,
		`import "side"; import { unused } from "u"; import { f } from "x"; export const db = f(); function A() { this.cx.load = void 0; }`,
	],
	[
		"export specifiers are uses",
		`import { db } from "x"; export { db as y }; function A() { this.cx.load = async () => db; }`,
		`import { db } from "x"; export { db as y }; function A() { this.cx.load = void 0; }`,
	],
	[
		"a declaration written outside the load is kept",
		`import { f } from "x"; let db; db = f(); function A() { this.cx.load = async () => db; }`,
		`import { f } from "x"; let db; db = f(); function A() { this.cx.load = void 0; }`,
	],
	[
		"bare cx is untouched",
		`import { db } from "x"; let f = (cx) => { cx.load = () => db; };`,
		undefined,
	],
	[
		"reads are untouched",
		`let f = (x) => x.cx.load == 1 && x.cx.load();`,
		undefined,
	],
];

for (let [name, input, output] of cases)
	test("strip-load/" + name, () => {
		check("output").assertEq(squash(strip(input)), output);
	});

test("strip-load/unparseable code is an error", () => {
	let threw = false;
	try {
		strip("this.cx.load = async () => {");
	} catch {
		threw = true;
	}
	check("threw").assertEq(threw, true);
});
