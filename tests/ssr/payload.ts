import { check } from "../harness.ts";
import { jsx } from "../../dist/core.js";
import {
	ssrTest,
	roundTrip,
	serverRender,
	mountDocument,
	hydrateIn,
	comments,
} from "./harness.ts";

// The payload rides inside <script type="application/json"> in the head, so it
// has to survive both the html serializer and the html parser without the
// content being able to reach back out into markup.

let HOSTILE = `</script><img src=x onerror=alert(1)>`;

ssrTest("state cannot break out of the data script", async () => {
	let App = function (this: any) {
		this.cx.load = async () => ({ evil: HOSTILE });
		return jsx("main", {});
	};

	let r = await serverRender(App);
	// without this the test passes for the wrong reason if the value never gets
	// serialized at all
	check("the value really is in the payload").assertEq(
		JSON.stringify(r.payload.p).includes("onerror"),
		true
	);
	// exactly one </script -- the tag that closes the payload itself
	let closers = r.head.split("</script").length - 1;
	check("no early script close").assertEq(closers, 1);
	// the raw text may well contain "<img", which is inert inside a script. what
	// matters is what the parser makes of it
	let doc = mountDocument(r).document;
	check("nothing escaped into the document").assertEq(
		doc.querySelectorAll("img").length,
		0
	);
	check("the script holds the whole payload").assertDeepEq(
		JSON.parse(doc.querySelector("[dlssr-d]")!.textContent!),
		r.payload
	);
});

ssrTest("hostile state still hydrates to the original string", async () => {
	let side = "server";
	let App = function (this: any) {
		this.cx.load = async () => ({
			evil: side === "server" ? HOSTILE : "",
		});
		return jsx("main", {});
	};

	let r = await serverRender(App);
	let win = mountDocument(r);
	side = "client";
	let root: any = await hydrateIn(win, App);

	check("decoded byte for byte").assertEq(root.$.state.evil, HOSTILE);
	check("nothing was injected into the document").assertEq(
		win.document.querySelectorAll("img").length,
		0
	);
});

ssrTest("quotes, newlines and astral characters survive", async () => {
	let tricky =
		// \u2028/\u2029 are legal inside a json string but were historically illegal
		// inside a js string literal, which is why react and next escape them
		`"double" 'single' &amp; <b> \n\t \u2028 \u2029 \u00a0 \u{1F600} \\ back`;
	let side = "server";
	let App = function (this: any) {
		this.cx.load = async () => ({
			text: side === "server" ? tricky : "",
		});
		return jsx("main", {});
	};

	let r = await serverRender(App);
	let win = mountDocument(r);
	side = "client";
	let root: any = await hydrateIn(win, App);

	check("round-tripped exactly").assertEq(root.$.state.text, tricky);
});

ssrTest("text content is escaped in markup, not injected", async () => {
	let App = function () {
		return jsx("main", { children: "<b>not bold</b>" });
	};

	let r = await roundTrip(App);
	check("server escaped it").assertEq(r.body.includes("&lt;b&gt;"), true);
	check("no element was created").assertEq(
		r.win.document.querySelectorAll("b").length,
		0
	);
	check("text is intact after hydration").assertEq(
		r.win.document.body.firstElementChild!.textContent,
		"<b>not bold</b>"
	);
});

ssrTest("text and comment entries point at real nodes", async () => {
	let Child = function () {
		return jsx("p", { children: ["one", "two", jsx("i", {}), null] });
	};
	let App = function () {
		return jsx("main", {
			children: [jsx("p", { children: "a" }), null, jsx(Child, {})],
		});
	};

	// indexes are into what the parser produced, so look before hydration re-splits
	let r = await serverRender(App);
	let win = mountDocument(r);

	let bad: string[] = [];
	let verify = (
		map: Record<string, [number, ...any[]][]>,
		nodeType: number
	) => {
		for (let [key, entries] of Object.entries(map)) {
			let parent: any = win.document.querySelector(`[dlssri="${key}"]`);
			if (!parent) bad.push(`${key} not in the document`);
			for (let [idx] of entries) {
				let type = parent?.childNodes[idx]?.nodeType;
				if (type !== nodeType)
					bad.push(`${key}[${idx}]: type ${type}, expected ${nodeType}`);
			}
		}
	};
	verify(r.payload.t, 3);
	verify(r.payload.c, 8);

	check("both text parents have entries").assertEq(
		Object.keys(r.payload.t).length,
		2
	);
	check("both comment parents have entries").assertEq(
		Object.keys(r.payload.c).length,
		2
	);
	check("every entry resolves").assertEq(bad.join("; ") || "ok", "ok");
});

ssrTest("a null child serializes as an empty comment", async () => {
	// new_Comment() is called with no argument, and the ssr vdom stringifies it
	// as "" + undefined. nine wasted bytes on every conditional in the tree, and
	// the client's fallback would produce "" instead
	let App = function () {
		return jsx("main", { children: [null, jsx("hr", {})] });
	};

	let r = await roundTrip(App);
	check("server markup").assertEq(r.body.includes("<!--undefined-->"), false);
	check("comment is empty").assertEq(
		comments(r.win.document.body.firstElementChild).join("|"),
		""
	);
});

ssrTest(
	"entries are emitted only where there is something to carry",
	async () => {
		// text/comment nodes need one to be locatable, and a component needs one only
		// if its load actually returned something. a tree of plain elements under a
		// component that never loads should cost nothing beyond its dlssri attributes
		let App = function () {
			return jsx("main", {
				children: jsx("div", {
					children: jsx("span", { children: jsx("i", {}) }),
				}),
			});
		};

		let r = await serverRender(App);
		let { d, o, t, c } = r.payload;
		check("nothing to carry, nothing emitted").assertDeepEq(
			{ d, o, t, c },
			{ d: {}, o: [], t: {}, c: {} }
		);

		let Loading = function (this: any) {
			this.cx.load = async () => ({ v: 1 });
			return jsx("main", {
				children: jsx("div", { children: jsx("span", {}) }),
			});
		};

		let r2 = await serverRender(Loading);
		check("one entry for the component that loaded").assertEq(
			Object.keys(r2.payload.d).length,
			1
		);
		check("and it is the only thing to replay").assertDeepEq(
			r2.payload.o,
			Object.keys(r2.payload.d)
		);
	}
);
