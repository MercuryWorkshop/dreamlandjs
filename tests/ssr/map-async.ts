import { check } from "../harness.ts";
import { jsx } from "../../dist/core.js";
import {
	ssrTest,
	roundTrip,
	serverRender,
	mountDocument,
	hydrateIn,
	norm,
	sleep,
} from "./harness.ts";

// mapAsync results do not ship: the function runs again on the client. What does
// ship is the order everything settled in on the server, which the client replays
// so that elements get created in the order their keys were handed out. The tests
// that reverse the timing between sides are the ones that prove it.
//
// Elements have to be built in a .map() after the .mapAsync(), never after an
// await inside it: the component context does not survive the await.

const FAST = 1;
const SLOW = 15;

ssrTest("render waits for mapAsync to settle", async () => {
	let App = function (this: any) {
		this.key = "k";
		let res = use(this.key).mapAsync(async (key) => {
			await sleep(FAST);
			return key + " resolved";
		});
		return jsx("main", {
			children: [res, jsx("i", { children: res.pending.map(String) })],
		});
	};

	let r = await roundTrip(App);
	check("server markup").assertEq(
		norm(r.body),
		"<main><!--[-->k resolved<i><!--[-->false</i></main>"
	);
	check("client matches server").assertEq(norm(r.client), norm(r.body));
});

ssrTest("a rejection renders through .error", async () => {
	let App = function (this: any) {
		this.key = 1;
		let res = use(this.key).mapAsync(async () => {
			throw new Error("broken");
		});
		return jsx("main", { children: res.error.map((e: any) => e?.message) });
	};

	let r = await roundTrip(App);
	check("server markup").assertEq(norm(r.body), "<main><!--[-->broken</main>");
	check("client matches server").assertEq(norm(r.client), norm(r.body));
});

ssrTest("a mapAsync started by another one is awaited too", async () => {
	let App = function (this: any) {
		this.key = "a";
		let first = use(this.key).mapAsync(async (x) => {
			await sleep(FAST);
			return x + "b";
		});
		let second = first.mapAsync(async (x) => {
			await sleep(FAST);
			return x && x + "c";
		});
		return jsx("main", { children: second });
	};

	let r = await roundTrip(App);
	check("server rendered the end of the chain").assertEq(
		norm(r.body),
		"<main><!--[-->abc</main>"
	);
	check("client matches server").assertEq(norm(r.client), norm(r.body));
});

ssrTest("the client settles mapAsyncs in server order", async () => {
	let mk = (first: number, second: number, log: string[]) =>
		function (this: any) {
			this.key = 1;
			let delayed = (name: string, ms: number) => {
				let res = use(this.key).mapAsync(async () => {
					await sleep(ms);
					return name;
				});
				res.listen((x) => log.push(x!));
				return res;
			};
			return jsx("main", {
				children: [delayed("first", first), delayed("second", second)],
			});
		};

	let server: string[] = [],
		client: string[] = [];
	let r = await roundTrip(mk(SLOW, FAST, server), mk(FAST, SLOW, client));

	check("server order").assertDeepEq(server, ["second", "first"]);
	check("payload recorded it").assertDeepEq(r.payload.o, ["0#1", "0#0"]);
	check("client replayed it").assertDeepEq(client, ["second", "first"]);
});

ssrTest("the client settles loads and mapAsyncs in server order", async () => {
	// a shipped load is ready immediately on the client, so without the replay it
	// would always win against a mapAsync
	let mk = (log: string[]) =>
		function (this: any) {
			this.key = 1;
			this.loaded = undefined;
			this.cx.load = async () => {
				await sleep(SLOW);
				return { loaded: "load" };
			};
			use(this.loaded).listen((x) => log.push(x));
			use(this.key)
				.mapAsync(async () => {
					await sleep(FAST);
					return "mapAsync";
				})
				.listen((x) => log.push(x!));
			return jsx("main", {});
		};

	let server: string[] = [],
		client: string[] = [];
	let r = await roundTrip(mk(server), mk(client));

	check("server order").assertDeepEq(server, ["mapAsync", "load"]);
	check("payload recorded it").assertDeepEq(r.payload.o, ["0#0", "0"]);
	check("client replayed it").assertDeepEq(client, ["mapAsync", "load"]);
});

for (let [name, first, second] of [
	["in order", FAST, SLOW],
	["out of order", SLOW, FAST],
] as const) {
	ssrTest(`elements are adopted when the server settled ${name}`, async () => {
		let mk = (first: number, second: number) =>
			function (this: any) {
				this.key = 1;
				let delayed = (tag: string, ms: number) =>
					use(this.key)
						.mapAsync(async () => {
							await sleep(ms);
							return tag;
						})
						.map((x) => x && jsx(x, { children: x }));
				return jsx("main", {
					children: [delayed("b", first), delayed("i", second)],
				});
			};

		let r = await serverRender(mk(first, second));
		let win = mountDocument(r);
		let before = [...win.document.body.querySelectorAll("*")];
		// the client races the other way around
		await hydrateIn(win, mk(second, first));
		let after = [...win.document.body.querySelectorAll("*")];

		check("markup unchanged").assertEq(
			norm(win.document.body.innerHTML),
			"<main><!--[--><b>b</b><!--[--><i>i</i></main>"
		);
		check("same number of elements").assertEq(after.length, before.length);
		check("every element is the same object").assertEq(
			after.every((x, i) => x === before[i]),
			true
		);
	});
}

ssrTest("mapAsync stays live after hydration", async () => {
	let App = function (this: any) {
		this.key = "a";
		return jsx("main", {
			children: use(this.key)
				.mapAsync(async (x) => x + "!")
				.map((x) => x && jsx("b", { children: x })),
		});
	};

	let r = await roundTrip(App);
	r.root.$.state.key = "b";
	await sleep(FAST);
	check("source change reached the dom").assertEq(
		r.win.document.querySelector("b")!.textContent,
		"b!"
	);
	check("old element was replaced").assertEq(
		r.win.document.querySelectorAll("b").length,
		1
	);
});
