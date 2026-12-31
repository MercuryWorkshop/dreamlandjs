import type { Plugin, PluginOption, UserConfig, ViteDevServer } from "vite";
import renderToString, { DomSerializerOptions } from "dom-serializer";
import type { RenderedComponent } from "dreamland/ssr/server";
import { stripLoad } from "./strip-load";

export { stripLoad };
export { cssMinifier } from "./css-minifier";
export type { CssMinifierOptions } from "./css-minifier";

export let jsxPlugin = (): Plugin => ({
	name: "dreamland/vite/jsx",
	config(config: UserConfig) {
		config.oxc ||= {};
		config.oxc.jsx = { runtime: "automatic", importSource: "dreamland" };
	},
});

export let renderSsr = async (
	html: string,
	render: () => Promise<RenderedComponent> | RenderedComponent,
	transform?: (html: string) => Promise<string> | string
): Promise<string> => {
	if (transform) html = await transform(html);

	let cfg: DomSerializerOptions = {
		encodeEntities: "utf8",
		decodeEntities: false,
	};
	let dom = await render();
	let head = renderToString([dom.data, ...dom.head], cfg);
	let body = renderToString(dom.component, cfg);

	return html.replace(`<!--ssr-head-->`, head).replace(`<!--ssr-body-->`, body);
};

export type SsrPluginOptions = {
	/// server entrypoint, default exports a function that renders a path
	entry: string;
	transform?: (html: string) => string;
};

// keep in sync with dataPath in dreamland/router
let DATA_SUFFIX = ".data.json";

let devRenderer = (options: SsrPluginOptions): Plugin => {
	let render = async (
		server: ViteDevServer,
		path: string
	): Promise<RenderedComponent> => {
		let entry = await server.ssrLoadModule(options.entry);
		let rendered: RenderedComponent = await entry.default(path);

		for (let { component, error } of rendered.loadErrors) {
			if (error instanceof Error) server.ssrFixStacktrace(error);
			let details = error instanceof Error ? error.stack : error;
			server.config.logger.error(
				`cx.load failed in ${component || "a component"} on ${path}: ${details}`,
				{ timestamp: true }
			);
		}
		return rendered;
	};

	return {
		name: "dreamland/vite/dev-ssr",
		apply: "serve",
		configureServer(server) {
			// state data for client side navigations
			server.middlewares.use(async (req, res, next) => {
				let path = req.url!.split("?")[0];
				if (req.method !== "GET" || !path.endsWith(DATA_SUFFIX)) return next();
				path = path.slice(0, -DATA_SUFFIX.length);

				try {
					let { stateData } = await render(
						server,
						path === "/index" ? "/" : path
					);
					res.setHeader("Content-Type", "application/json");
					res.setHeader("Cache-Control", "no-store");
					res.end(JSON.stringify(stateData));
				} catch (e) {
					server.ssrFixStacktrace(e as Error);
					next(e);
				}
			});
		},
		async transformIndexHtml(input, ctx) {
			let server = ctx.server!;
			try {
				return await renderSsr(
					input,
					() => render(server, ctx.originalUrl!),
					options.transform
				);
			} catch (e) {
				server.ssrFixStacktrace(e as Error);
				throw e;
			}
		},
	};
};

let _ssr = (options: SsrPluginOptions): PluginOption => [
	stripLoad(),
	devRenderer(options),
];
// vite types are broken
export let ssr: (options: SsrPluginOptions) => any = _ssr;
