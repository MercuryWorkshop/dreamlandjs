import { build, createServer } from "vite";
import { check, test } from "../harness.ts";
import { jsxPlugin, ssr } from "../../dist/vite.js";

let ROOT = import.meta.dirname + "/fixture";

let config = () => ({
	root: ROOT,
	configFile: false as const,
	logLevel: "silent" as const,
	plugins: [jsxPlugin(), ssr({ entry: "/server.tsx" })],
});

let buildCode = async (opts: any) => {
	let out: any = await build({
		...config(),
		build: { write: false, minify: false, ...opts },
	});
	return out.output.map((x: any) => x.code || "").join("\n");
};

test("ssr/build strips loads from the client only", async () => {
	let client = await buildCode({
		rollupOptions: {
			input: ROOT + "/app.tsx",
			preserveEntrySignatures: "strict",
		},
	});
	check("client has the app").assertEq(client.includes("rendered title"), true);
	check("client has no load").assertEq(client.includes("load ran"), false);
	check("client has no db").assertEq(client.includes("server secret"), false);

	let server = await buildCode({ ssr: ROOT + "/server.tsx" });
	check("server has the load").assertEq(server.includes("load ran"), true);
	check("server has the db").assertEq(server.includes("server secret"), true);
});

test("ssr/dev server", async () => {
	let server = await createServer({
		...config(),
		optimizeDeps: { noDiscovery: true },
		server: { port: 0, host: "127.0.0.1", ws: false, watch: null },
	});
	try {
		await server.listen();
		let { port } = server.httpServer!.address() as any;
		let get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`);

		let client = await (await get("/app.tsx")).text();
		check("client has the app").assertEq(
			client.includes("rendered title"),
			true
		);
		check("client has no load").assertEq(client.includes("load ran"), false);
		check("client doesn't import the db").assertEq(
			client.includes("/db.tsx"),
			false
		);

		let html = await (await get("/a")).text();
		check("page is rendered with its data").assertEq(
			html.includes("load ran on /a with server secret"),
			true
		);

		for (let [path, url] of [
			["/", "/index.data.json"],
			["/a", "/a.data.json?x=1"],
		]) {
			let res = await get(url);
			check(url + " type").assertEq(
				res.headers.get("content-type"),
				"application/json"
			);
			let data = await res.json();
			check(url + " data").assertEq(
				data.p.includes(`load ran on ${path} with server secret`),
				true
			);
			let scope = path === "/" ? "" : path;
			check(url + " scopes").assertDeepEq(Object.keys(data.s), [
				scope + "|page",
			]);
		}

		let logged: string[] = [];
		server.config.logger.error = (msg) => void logged.push(msg);
		for (let url of ["/broken", "/broken.data.json"])
			check(url + " still renders").assertEq((await get(url)).status, 200);
		check("both failed loads are logged").assertDeepEq(
			logged.map((x) => x.split("\n")[0]),
			Array(2).fill("cx.load failed in Broken on /broken: Error: db is down")
		);

		let failed = await get("/throws.data.json");
		check("errors fail the request").assertEq(failed.status, 500);
	} finally {
		await server.close();
	}
});
