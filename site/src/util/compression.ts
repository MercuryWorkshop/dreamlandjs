import { promisify } from "node:util";
import { brotliCompress as brotliCompressCb, constants } from "node:zlib";

let brotliCompress = promisify(brotliCompressCb);

// raw byte counts, formatting is left to whoever displays them
export interface BundleSize {
	bundle: number;
	brotli: number;
}

// the settings a static host would use, pinned so the numbers don't drift with
// the node version and so every bundle is measured identically
export async function computeBundleSize(
	bundle: Uint8Array
): Promise<BundleSize> {
	let brotlied = await brotliCompress(bundle, {
		params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
	});

	return {
		bundle: bundle.byteLength,
		brotli: brotlied.byteLength,
	};
}

export let formatKb = (bytes: number) => (bytes / 1024).toFixed(1);
