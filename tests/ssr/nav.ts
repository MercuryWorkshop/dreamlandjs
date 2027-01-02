import { check, checkFreed } from "../harness.ts";
import { jsx } from "../../dist/core.js";
import { hydrate } from "../../dist/ssr.client.js";
import {
	Route,
	Router,
	dataPath,
	router,
	routerData,
} from "../../dist/router.js";
import {
	ssrTest,
	serverRender,
	mountDocument,
	installClientDom,
	sleep,
} from "./harness.ts";

// loads are server only, so the client components are built without them
//
// `log` records which loads really ran, `side` tells the two environments apart
type Env = { side: string; log: string[]; delay?: Record<string, number> };

let loader = (env: Env, name: string, child?: () => any) =>
	function (this: any) {
		this.text = "default";
		if (env.side == "server")
			this.cx.load = async () => {
				env.log.push(name);
				await sleep(1);
				return { text: name + " from " + env.side };
			};
		if (env.side == "client")
			this.cx.mount = () => void env.log.push(this.text);
		return jsx("div", { id: name, children: [use(this.text), child?.()] });
	};

let mkApp = (env: Env, url: string) => {
	let show = (name: string, child?: () => any) => async () => {
		await sleep(env.delay?.[name] || 0);
		return jsx(loader(env, name, child), {});
	};
	let Layout = function (this: any) {
		this.text = "default";
		if (env.side == "server")
			this.cx.load = async () => {
				env.log.push("layout");
				return { text: "layout from " + env.side };
			};
		return jsx("section", {
			children: [
				jsx("h1", { children: use(this.text) }),
				jsx("h2", {
					children: use(this.routerState.error).map((x: any) => x?.message),
				}),
				use(this.routerState.outlet),
			],
		});
	};
	// two async children that settle in opposite orders on the two sides
	let Race = function (this: any) {
		this.key = 1;
		let slot = (name: string, ms: number) =>
			use(this.key)
				.mapAsync(async () => (await sleep(ms), name))
				.map((x) => x && jsx(loader(env, x), {}));
		let server = env.side == "server";
		return jsx("div", {
			id: "race",
			children: [slot("one", server ? 15 : 1), slot("two", server ? 1 : 15)],
		});
	};
	let Post = function (this: any) {
		this.text = "default";
		if (env.side == "server") this.cx.load = async () => ({ text: url });
		return jsx("div", { id: "post", children: use(this.text) });
	};
	return function () {
		return jsx("main", {
			children: jsx(Router as any, {
				location: [url, "http://x"],
				children: [
					jsx(Route as any, { show: show("home") }),
					jsx(Route as any, {
						path: "docs",
						layout: Layout,
						children: [
							jsx(Route as any, {
								path: "a",
								show: show("a", () => jsx(loader(env, "a-child"), {})),
							}),
							jsx(Route as any, { path: "b", show: show("b") }),
						],
					}),
					jsx(Route as any, {
						path: "post/:id",
						show: async () => jsx(Post, {}),
					}),
					jsx(Route as any, {
						path: "nested",
						children: jsx(Route as any, { show: show("nested") }),
					}),
					jsx(Route as any, { path: "race", show: async () => jsx(Race, {}) }),
					jsx(Route as any, {
						path: "bad",
						show: async () => {
							throw new Error("chunk failed");
						},
					}),
					jsx(Route as any, {
						path: "both",
						layout: Layout,
						show: show("both"),
					}),
					jsx(Route as any, {
						path: "cork",
						cork: true,
						layout: Layout,
						show: show("corked"),
					}),
				],
			}),
		});
	};
};

let setup = async (
	paths: string[],
	opts: {
		delay?: Env["delay"];
		fail?: boolean;
		data?: boolean;
		start?: string;
		/// use routerData's own fetcher
		defaultFetcher?: boolean;
		/// runs while hydration is still waiting
		during?: () => void;
	} = {}
) => {
	// the hook is module state, a real page only ever hydrates once
	routerData(async () => 0)(() => async () => {});
	let start = opts.start || "/";
	let server: Env = { side: "server", log: [] };
	let payloads: Record<string, any> = {};
	for (let p of paths)
		payloads[p] = (await serverRender(mkApp(server, p))).payload;
	let win: any = mountDocument(await serverRender(mkApp(server, start)));
	installClientDom(win);
	Object.assign(globalThis, {
		history: { pushState() {} },
		addEventListener() {},
		location: { origin: "http://x", pathname: start },
	});

	let env: Env = { side: "client", log: [], delay: opts.delay };
	let fetched: string[] = [];
	let state = { fail: opts.fail };
	let parsed: any;
	let parse = JSON.parse;
	JSON.parse = (...args) => (parsed = new WeakRef(parse(...args))).deref();
	try {
		if (opts.during) setTimeout(opts.during, 5);
		await hydrate(
			() => jsx(mkApp(env, start), {}),
			win.document.body.firstElementChild,
			win.document.head,
			win.document.querySelector("[dlssr-d]"),
			opts.data === false
				? undefined
				: opts.defaultFetcher
					? routerData()
					: routerData(async (path) => {
							fetched.push(path);
							await sleep(2);
							if (state.fail) throw new Error("offline");
							return payloads[path];
						})
		);
	} finally {
		JSON.parse = parse;
	}
	await sleep(0);
	env.log.length = 0; // drop mounts from hydration
	let text = (sel: string) =>
		win.document.querySelector(sel)?.firstChild?.nextSibling?.data;
	return { state, win, env, fetched, text, ssrData: () => parsed.deref() };
};

ssrTest(
	"navigation applies shipped loads before showing the page",
	async () => {
		let t = await setup(["/docs/a", "/docs/b"]);
		check("nothing fetched for the initial page").assertDeepEq(t.fetched, []);
		await router.navigate("/docs/a");
		check("page").assertEq(t.text("#a"), "a from server");
		check("child").assertEq(t.text("#a-child"), "a-child from server");
		check("layout").assertEq(t.text("h1"), "layout from server");
		// the layout is cached now, so only the page is new
		await router.navigate("/docs/b");
		check("second page").assertEq(t.text("#b"), "b from server");
		await router.navigate("/docs/a");
		check("cached pages are not refetched").assertDeepEq(t.fetched, [
			"/docs/a",
			"/docs/b",
		]);
	}
);

ssrTest("each path of a dynamic route gets its own data", async () => {
	let t = await setup(["/post/1", "/post/2"]);
	await router.navigate("/post/1");
	check("first").assertEq(t.text("#post"), "/post/1");
	await router.navigate("/post/2");
	check("second").assertEq(t.text("#post"), "/post/2");
	await router.navigate("/post/1");
	check("back to the first").assertEq(t.text("#post"), "/post/1");
	check("fetched once each").assertDeepEq(t.fetched, ["/post/1", "/post/2"]);
});

ssrTest("navigating during hydration waits for it to finish", async () => {
	let early: Promise<any> | undefined;
	let t = await setup(["/docs/a"], {
		delay: { home: 30 },
		during: () => (early = router.navigate("/docs/a")),
	});
	check("started during hydration").assertEq(!!early, true);
	await early;
	check("page").assertEq(t.text("#a"), "a from server");
	check("fetched").assertDeepEq(t.fetched, ["/docs/a"]);
	await router.navigate("/");
	check("initial page is intact").assertEq(t.text("#home"), "home from server");
	await router.navigate("/docs/a");
	check("cached page").assertEq(t.text("#a"), "a from server");
});

ssrTest("overlapping navigations keep their own data", async () => {
	let t = await setup(["/docs/a", "/docs/b"], { delay: { a: 30 } });
	let first = router.navigate("/docs/a");
	await sleep(5);
	await router.navigate("/docs/b");
	check("fast page").assertEq(t.text("#b"), "b from server");
	await first;
	await router.navigate("/");
	await router.navigate("/docs/a");
	check("slow page").assertEq(t.text("#a"), "a from server");
});

ssrTest("a failed fetch fails the navigation and can be retried", async () => {
	let t = await setup(["/docs/a", "/race"], { fail: true });
	await router.navigate("/docs/a");
	check("no page without its data").assertEq(t.text("#a"), undefined);
	check("layout got the error").assertEq(t.text("h2"), "offline");
	let threw = await router.navigate("/race").then(
		() => false,
		() => true
	);
	check("rejects without a layout").assertEq(threw, true);
	// the page was still built, let its mapAsyncs settle while the dom is installed
	await sleep(30);
	t.state.fail = false;
	await router.navigate("/docs/a");
	check("retried page").assertEq(t.text("#a"), "a from server");
	check("retried layout").assertEq(t.text("h1"), "layout from server");
});

ssrTest("mounts wait for the data on navigation", async () => {
	let t = await setup(["/docs/a"]);
	await router.navigate("/docs/a");
	await sleep(0);
	check("mounted once each, with data").assertDeepEq(
		t.env.log.toSorted(),
		["a-child from server", "a from server"].toSorted()
	);
});

ssrTest("a stuck navigation doesn't hold up another page", async () => {
	let t = await setup(["/docs/a", "/docs/b"], { delay: { a: 60 } });
	let stuck = router.navigate("/docs/a");
	await sleep(5);
	await router.navigate("/docs/b");
	await sleep(0);
	check("mounted").assertDeepEq(t.env.log, ["b from server"]);
	await stuck;
});

ssrTest("mapAsyncs settle in server order on navigation", async () => {
	let t = await setup(["/race"]);
	await router.navigate("/race");
	await sleep(30);
	check("first").assertEq(t.text("#one"), "one from server");
	check("second").assertEq(t.text("#two"), "two from server");
});

ssrTest("a page that throws doesn't wedge later navigations", async () => {
	let t = await setup(["/docs/b"]);
	await router.navigate("/bad").catch(() => {});
	await router.navigate("/docs/b");
	check("page").assertEq(t.text("#b"), "b from server");
});

ssrTest("corked pages get no data", async () => {
	let t = await setup(["/cork"]);
	await router.navigate("/cork");
	check("layout").assertEq(t.text("h1"), "layout from server");
	check("page").assertEq(t.text("#corked"), "default");
});

ssrTest("a layout and page on one route get their own data", async () => {
	let t = await setup(["/both"]);
	await router.navigate("/both");
	check("layout").assertEq(t.text("h1"), "layout from server");
	check("page").assertEq(t.text("#both"), "both from server");
});

ssrTest("hydration data is freed while the page stays mounted", async () => {
	let t = await setup(["/docs/a"]);
	(globalThis as any).__keep = t.win;
	checkFreed("ssr data", t.ssrData());
});

ssrTest("data paths", () => {
	check("root").assertEq(dataPath("/"), "/index.data.json");
	check("page").assertEq(dataPath("/docs/a"), "/docs/a.data.json");
	check("trailing slash").assertEq(dataPath("/docs/a/"), "/docs/a.data.json");
});

// serves `pages` the way a static host would
let withFetch = async (pages: string[], fn: (urls: string[]) => any) => {
	let files = new Map<string, any>();
	for (let p of pages) {
		let server: Env = { side: "server", log: [] };
		files.set(dataPath(p), (await serverRender(mkApp(server, p))).payload);
	}
	let old = globalThis.fetch;
	let urls: string[] = [];
	globalThis.fetch = (async (url: string) => {
		urls.push(url);
		return { ok: files.has(url), json: async () => files.get(url) };
	}) as any;
	try {
		await fn(urls);
	} finally {
		globalThis.fetch = old;
	}
};

ssrTest("the default fetcher requests data paths", () =>
	withFetch(["/docs/a"], async (urls) => {
		let t = await setup([], { defaultFetcher: true });
		await router.navigate("/docs/a");
		check("page").assertEq(t.text("#a"), "a from server");
		await router.navigate("/docs/b");
		check("missing data fails the navigation").assertEq(
			t.text("h2"),
			"Failed to load data for /docs/b"
		);
		check("urls").assertDeepEq(urls, [
			"/docs/a.data.json",
			"/docs/b.data.json",
		]);
	})
);

ssrTest("a trailing slash uses the same data", () =>
	withFetch(["/nested"], async () => {
		let t = await setup([], { defaultFetcher: true });
		await router.navigate("/nested/");
		check("page").assertEq(t.text("#nested"), "nested from server");
	})
);
