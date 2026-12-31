import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import { renderSsr } from "dreamland/vite";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";

const __dirname = dirname(fileURLToPath(import.meta.url));
const resolve = (p) => resolvePath(__dirname, p);

const entry = await import(resolve("dist/server/main-server.js"));

await entry.default("/");
const paths = entry.router.ssgables();

let template = await readFile(resolve("dist/static/index.html"), "utf8");

let failed = false;
for (const [route, path] of paths) {
	const component = await entry.default(route);
	for (const { component: name, error } of component.loadErrors) {
		failed = true;
		console.error(`cx.load failed in ${name} on ${route}:`, error);
	}
	const rendered = await renderSsr(template, () => component);
	console.log(
		`prerendered: ${route}\t${(new TextEncoder().encode(rendered).byteLength / 1024).toFixed(2)}kb`
	);
	let resolved = resolve("dist/static/" + path);
	await mkdir(dirname(resolved), { recursive: true });
	await writeFile(resolved, rendered);
	// fetched by routerData() on client side navigations
	await writeFile(
		resolve("dist/static" + entry.dataPath(route)),
		JSON.stringify(component.stateData)
	);
}

await rm(resolve("dist/static/.vite"), { recursive: true });

// the pages were rendered without their data, don't let them get deployed
if (failed) process.exit(1);
