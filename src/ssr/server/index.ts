import {
	Element as DomHandlerElement,
	Text as DomHandlerText,
} from "domhandler";
import {
	setDomImpl,
	domImpl,
	mapAsyncHook,
	setMapAsyncHook,
} from "dreamland/core";
import { Comment, Element, LoadError, newVDom, Node, Text } from "./vdom";
import { AsyncLocalStorage } from "node:async_hooks";
import {
	CommentInfo,
	CSS_IDENT,
	SSR_DATA,
	SsrData,
	SsrElementKey,
	SsrStateData,
	TextInfo,
} from "../common/definitions";
import { bakeSerializedValues } from "../common/serialize";

export { newVDom as __unstable_newVdom };
export type { LoadError };

export interface RenderedComponent {
	head: DomHandlerElement[];
	data: DomHandlerElement;
	stateData: SsrStateData;
	component: DomHandlerElement;
	/// loads that rejected. their components were rendered with default state
	loadErrors: LoadError[];
}

let storage = new AsyncLocalStorage<ReturnType<typeof newVDom>>();
let dom = domImpl;
let mapAsync = mapAsyncHook;
setDomImpl(() => storage.getStore() || dom());
setMapAsyncHook(() => storage.getStore()?.[0].mapAsyncHandler || mapAsync());

export async function render(
	component: () => Promise<any> | any
): Promise<RenderedComponent> {
	let vdom = newVDom();

	let [head, root] = await storage.run(vdom, async () => {
		let ret = await component();

		while (vdom[0].promises.length)
			await Promise.allSettled(vdom[0].promises.splice(0));

		let root: Element;
		let head: Element[] = [];

		if (ret instanceof Array) {
			root = ret[0];
			head = ret[1];
		} else {
			root = ret;
		}

		return [head, root];
	});

	let statesInput = [...vdom[0].cxMap.values()].flatMap((x) =>
		x._state ? [[x._key, x._state] as const] : []
	);
	let [keys, prims, refs, statesOutput] = bakeSerializedValues(
		vdom[0].objectMap,
		statesInput
	);
	let states = Object.fromEntries(statesOutput);

	let domCssIdents = new Set<string>();

	let textMap: Record<SsrElementKey, TextInfo[]> = {};
	let commentMap: Record<SsrElementKey, CommentInfo[]> = {};
	let walk = (el: Element) => {
		if (el.component?.id) domCssIdents.add(el.component.id);

		let parsed = 0;

		let texts: TextInfo[] = [];
		let comments: CommentInfo[] = [];
		for (let i = 0; i < el.childNodes.length; i++) {
			let node = el.childNodes[i];
			if (node instanceof Text) {
				let run: Text[] = [],
					j = i,
					next: Node;
				while ((next = el.childNodes[j]) instanceof Text) {
					run.push(next);
					j++;
				}
				i = j - 1;

				texts.push([
					parsed,
					...run.map(
						(x) =>
							[x.__ssr_text, x.data.length] satisfies [number | null, number]
					),
				]);

				if (!run.reduce((acc, x) => acc && x.data.length === 0, true)) parsed++;
			} else if (node instanceof Comment) {
				if (node.__ssr_comment !== null)
					comments.push([parsed, node.__ssr_comment]);
				parsed++;
			} else if (node instanceof Element) {
				walk(node);
				parsed++;
			}
		}

		if (el.__ssr_el_key) {
			if (texts.length) textMap[el.__ssr_el_key] = texts;
			if (comments.length) commentMap[el.__ssr_el_key] = comments;
		}
	};
	walk(root);
	head.map(walk);

	let statedataobj = {
		k: keys,
		p: prims,
		r: refs,
		d: states,
		o: vdom[0].order,
		s: vdom[0].scopes,
	} satisfies SsrStateData;
	let dataobj = {
		...statedataobj,

		t: textMap,
		c: commentMap,
	} satisfies SsrData;

	let datastr = JSON.stringify(dataobj)
		.replace(/<!--/g, "\\u003c!--")
		.replace(/<\/(script)/gi, "<\\/$1");
	let data = new DomHandlerElement(
		"script",
		{ type: "application/json", [SSR_DATA]: ":3" },
		[new DomHandlerText(datastr)]
	);
	// dom-serializer only leaves script contents unescaped if the text knows its parent
	data.children[0].parent = data;

	let styles = vdom[0].head.childNodes.filter(
		(x) =>
			x instanceof Element &&
			domCssIdents.has(x.attributes.get(CSS_IDENT + "id") || "")
	) as Element[];

	return {
		head: [...head, ...styles].map((x) => x.toStandard()),
		data,
		stateData: statedataobj,
		component: root.toStandard(),
		loadErrors: vdom[0].loadErrors,
	};
}
