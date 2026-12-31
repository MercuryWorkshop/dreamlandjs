import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { computeBundleSize, formatKb } from "./compression.ts";

export interface FrameworkSize {
	bundle: string;
	gzip: string;
	brotli: string;
}
export interface FrameworkInfo {
	dl: FrameworkSize;
	ssr: FrameworkSize;
}

let sizeOf = async (path: string): Promise<FrameworkSize> => {
	let { bundle, gzip, brotli } = await computeBundleSize(await readFile(path));
	return {
		bundle: formatKb(bundle),
		gzip: formatKb(gzip),
		brotli: formatKb(brotli),
	};
};

async function measure(): Promise<FrameworkInfo> {
	// relative to the site root, this gets bundled into dist/server
	let dist = resolve("node_modules/dreamland/dist");
	let dl = await sizeOf(resolve(dist, "core.js"));
	let ssr = await sizeOf(resolve(dist, "ssr.client.js"));

	return { dl, ssr };
}

// loads run on every render, so only measure once
let info: Promise<FrameworkInfo> | undefined;
export let getFrameworkInfo = () => (info ||= measure());
