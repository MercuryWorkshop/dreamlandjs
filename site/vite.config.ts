import { defineConfig } from "vite";
import { ssr, cssMinifier } from "dreamland/vite";

// @ts-expect-error @types import needed
import type { Node } from "@types/estree-jsx";
import mdx from "@mdx-js/rollup";
import rehypeStarryNight from "rehype-starry-night";
import remarkFrontmatter from "remark-frontmatter";
import { compile, ProcessorOptions } from "@mdx-js/mdx";
import { all as grammars } from "@wooorm/starry-night";
import { SKIP, visit } from "estree-util-visit";
import { read as readVFile } from "to-vfile";
import { matter } from "vfile-matter";

import { readFile } from "node:fs/promises";

let { version } = JSON.parse(
	await readFile(
		new URL("./node_modules/dreamland/package.json", import.meta.url),
		"utf-8"
	)
);

function recmaUseThis() {
	return (tree: any) => {
		visit(tree, (node) => {
			if (node.type === "ExportDefaultDeclaration") {
				let decl = node.declaration;
				if (
					decl.type === "FunctionDeclaration" &&
					decl.params[0]?.type === "AssignmentPattern" &&
					decl.params[0].left.type === "Identifier" &&
					decl.params[0].left.name === "props"
				) {
					decl.params = [];
					visit(decl.body, (decl) => {
						if (decl.type === "Identifier" && decl.name === "props") {
							decl.name = "this";
						}
					});
				}
			}
		});
	};
}

function recmaRenameDefault(name: string) {
	return () => (tree: any) => {
		visit(tree, (node, key, index, ancestors) => {
			let parent: any = ancestors.at(-1);
			if (
				parent &&
				key &&
				index !== undefined &&
				node.type === "ExportDefaultDeclaration"
			) {
				let decl = node.declaration;
				if (decl.type === "FunctionDeclaration" && decl.id) {
					decl.id.name = name;
					let newNode: Node = {
						type: "ExportNamedDeclaration",
						specifiers: [],
						attributes: [],
						declaration: decl as any,
					};

					parent[key][index] = newNode;

					return SKIP;
				}
			}
		});
	};
}

let mdxConfig = (recma: any[] = []) =>
	({
		outputFormat: "program",
		jsxImportSource: "dreamland",
		remarkPlugins: [remarkFrontmatter],
		rehypePlugins: [[rehypeStarryNight, { grammars }]],
		recmaPlugins: [recmaUseThis, ...recma],
		stylePropertyNameCase: "css",
		elementAttributeNameCase: "html",
	}) satisfies ProcessorOptions;

async function compileMdx(content: string, name?: string) {
	return await compile(
		content,
		mdxConfig(name ? [recmaRenameDefault(name)] : [])
	);
}

export default defineConfig({
	define: { __DREAMLAND_VERSION__: JSON.stringify(version) },
	build: {
		chunkSizeWarningLimit: Infinity,
		rolldownOptions: {
			checks: {
				pluginTimings: false,
			},
			output: {
				manualChunks: (id) => {
					if (id.includes("monaco-editor")) {
						return "monaco";
					}
				},
			},
		},
	},
	plugins: [
		{
			name: "ignore-chrome-devtools-json",
			configureServer(server) {
				server.middlewares.use((req, res, next) => {
					if (req.url === "/.well-known/appspecific/com.chrome.devtools.json") {
						res.statusCode = 200;
						res.setHeader("Content-Type", "application/json");
						res.end(JSON.stringify({ workspace: null }));
						return;
					}
					next();
				});
			},
		},
		cssMinifier({
			include: ["src/**/*.tsx"],
		}),
		ssr({
			entry: "/src/main-server.ts",
		}),
		mdx(mdxConfig()),
		{
			name: "mdx-frontmatter",
			enforce: "pre",
			load: {
				filter: {
					id: /^.*\?frontmatter=true$/,
				},
				async handler(_id) {
					let [id, query] = _id.split("?");
					if (query === "frontmatter=true") {
						let vfile = await readVFile(id);
						matter(vfile);
						return {
							code: `export let frontmatter = ${JSON.stringify(vfile.data.matter)}`,
						};
					}
				},
			},
		},
		{
			name: "dl-examples",
			enforce: "pre",
			load: {
				filter: {
					id: /^.*src\/examples\/.*\.tsx$/,
				},
				async handler(id) {
					let file = await readFile(id);

					return `
						${file}

						${await compileMdx("```tsx\n" + file + "\n```", "Code")}
					`;
				},
			},
		},
	],
});
