import { render } from "../../dist/ssr.server.js";
import { check } from "../harness.ts";
import { jsx, createState } from "../../dist/core.js";
import {
	ssrTest,
	roundTrip,
	serverRender,
	norm,
	shape,
	sleep,
} from "./harness.ts";

// cx.load runs on the server and its patch is shipped to the client, which
// applies it instead of running the load again. cx.mount only runs in the
// browser, once the whole tree has hydrated.

ssrTest("load runs on the server, mount does not", async () => {
	let calls: string[] = [];
	let App = function (this: any) {
		this.cx.load = async () => {
			calls.push("load");
			return {};
		};
		this.cx.mount = () => void calls.push("mount");
		return jsx("main", {});
	};

	await serverRender(App);
	check("only load ran").assertDeepEq(calls, ["load"]);
});

ssrTest("a shipped load is not rerun, and mount sees the result", async () => {
	let calls: string[] = [];
	let rootAtMount: any, valueAtMount: any;
	let App = function (this: any) {
		this.cx.load = async () => {
			calls.push("load");
			return { value: "loaded" };
		};
		this.cx.mount = () => {
			calls.push("mount");
			rootAtMount = this.root;
			valueAtMount = this.value;
		};
		return jsx("main", { children: jsx("p", { children: "x" }) });
	};

	let r = await roundTrip(App);
	await sleep(0);

	// load on the server, mount on the client
	check("call sequence").assertDeepEq(calls, ["load", "mount"]);
	check("mount saw the adopted root").assertEq(
		rootAtMount,
		r.win.document.body.firstElementChild
	);
	check("mount saw the loaded state").assertEq(valueAtMount, "loaded");
});

ssrTest("jsx created in mount does not consume server ids", async () => {
	let Late = function (this: any) {
		this.cx.mount = () => {
			this.root.append(jsx("span", { children: "late" }));
		};
		return jsx("p", { children: "first" });
	};
	let App = function () {
		return jsx("main", {
			children: [jsx(Late, {}), jsx("footer", { children: "last" })],
		});
	};

	let r = await roundTrip(App);
	await sleep(0);

	check("client matches server plus mount").assertEq(
		norm(r.client),
		"<main><p>first<span>late</span></p><footer>last</footer></main>"
	);
});

ssrTest("the load patch reaches the dom on both sides", async () => {
	let App = function (this: any) {
		this.text = "default";
		this.cx.load = async () => {
			await Promise.resolve();
			return { text: "loaded" };
		};
		return jsx("main", { children: use(this.text) });
	};

	let r = await roundTrip(App);
	check("server rendered the loaded value").assertEq(
		norm(r.body),
		"<main><!--[-->loaded</main>"
	);
	check("client agrees").assertEq(norm(r.client), norm(r.body));
});

ssrTest("structural updates during hydration reach the dom", async () => {
	// mapAsync results are not shipped, so the client can legitimately come back
	// with more than the server had. the extra node has to be inserted
	let mk = (items: string[]) =>
		function (this: any) {
			this.key = 1;
			return jsx("ul", {
				children: use(this.key)
					.mapAsync(async () => items)
					.map((x) => x?.map((x) => jsx("li", { children: x }))),
			});
		};

	let r = await roundTrip(mk(["a"]), mk(["a", "b"]));
	check("second item was inserted").assertEq(
		norm(r.client),
		"<ul><!--[--><li>a</li><li>b</li></ul>"
	);
});

ssrTest(
	"a pointer child that changes type while loading leaks no nodes",
	async () => {
		// the value starts undefined, so mapChild mounts a placeholder comment. the
		// server swaps it for the <b> and removes the placeholder, so the client
		// cannot find one to adopt and creates its own -- which has to be gone again
		// once the <b> is adopted
		let App = function (this: any) {
			this.key = 1;
			return jsx("section", {
				children: [
					use(this.key)
						.mapAsync(async () => "late")
						.map((x) => x && jsx("b", { children: x })),
					jsx("hr", {}),
				],
			});
		};

		let r = await roundTrip(App);

		check("server settled correctly").assertEq(
			norm(r.body),
			"<section><!--[--><b>late</b><hr></section>"
		);
		check("client has no extra placeholder").assertEq(
			shape(r.win.document.body.firstElementChild),
			"!,<b>,<hr>"
		);
		check("client markup matches server").assertEq(
			norm(r.client),
			norm(r.body)
		);
	}
);

ssrTest("async load is awaited before render resolves", async () => {
	let App = function (this: any) {
		this.text = "pending";
		this.cx.load = async () => {
			await sleep(5);
			return { text: "resolved" };
		};
		return jsx("main", { children: use(this.text) });
	};

	let r = await serverRender(App);
	check("render waited for load").assertEq(r.body.includes("resolved"), true);
	check("no pending value left behind").assertEq(
		r.body.includes("pending"),
		false
	);
});

ssrTest("nested component load ordering is depth-first", async () => {
	let order: string[] = [];
	let mk = (name: string, children?: () => any) =>
		function (this: any) {
			this.cx.load = async () => {
				order.push(name);
				return {};
			};
			return jsx("div", { children: children?.() });
		};
	let Child = mk("child");
	let Parent = mk("parent", () => jsx(Child, {}));
	let App = function () {
		return jsx("main", { children: jsx(Parent, {}) });
	};

	await serverRender(App);
	// children are constructed before the parent that receives them
	check("child before parent").assertDeepEq(order, ["child", "parent"]);
});

ssrTest("state shared across components hydrates once", async () => {
	let state = createState({ n: 1 });
	let Show = function () {
		return jsx("span", { children: use(state.n) });
	};
	let App = function () {
		return jsx("main", { children: [jsx(Show, {}), jsx(Show, {})] });
	};

	let r = await roundTrip(App);
	let spans = [...r.win.document.querySelectorAll("span")];

	check("both rendered").assertEq(spans.length, 2);
	state.n = 2;
	check("both updated").assertEq(
		spans.every((s) => s.textContent === "2"),
		true
	);
});

ssrTest("failed loads are reported by render", async () => {
	let error = new Error("db is down");
	let Broken = function Broken(this: any) {
		this.text = "default";
		this.cx.load = async () => {
			throw error;
		};
		return jsx("p", { children: use(this.text) });
	};
	let Fine = function (this: any) {
		this.cx.load = async () => ({ text: "loaded" });
		return jsx("p", { children: use(this.text) });
	};
	let App = () => jsx("main", { children: [jsx(Broken, {}), jsx(Fine, {})] });

	let { loadErrors, stateData } = await render(() => jsx(App as any, {}));
	check("one error").assertEq(loadErrors.length, 1);
	check("component").assertEq(loadErrors[0].component, "Broken");
	check("error").assertEq(loadErrors[0].error, error);
	check("other loads still ship").assertEq(Object.keys(stateData.d).length, 1);
});
