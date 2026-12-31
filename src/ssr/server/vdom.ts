import {
	ComponentContext,
	DomClassList,
	DomCommentNode,
	DomComponentState,
	DomElement,
	DomImpl,
	DomNode,
	DomStyleElement,
	DomTextNode,
	MapAsyncHook,
} from "dreamland/core";

// @ts-expect-error rrweb-cssom doesn't have types
import { CSSOM } from "rrweb-cssom";

import {
	Element as DomHandlerElement,
	Comment as DomHandlerComment,
	Text as DomHandlerText,
	AnyNode as DomHandlerNode,
} from "domhandler";
import { parseDocument } from "htmlparser2";
import renderToString from "dom-serializer";
import {
	SSR_DATA,
	SSR_ID,
	SsrComponentKey,
	SsrElementKey,
	SsrMapAsyncKey,
} from "../common/definitions";
import { ObjectMap, SerializedVal, serializeVal } from "../common/serialize";

function fromDomhandler(node: DomHandlerNode, parent: Node): Node {
	let newNode: Node;
	if (node.type === "text") {
		newNode = new Text((node as DomHandlerText).data);
	} else if (node.type === "comment") {
		newNode = new Comment((node as DomHandlerComment).data);
	} else if (node.type === "tag") {
		const element = new Element((node as DomHandlerElement).name);
		for (const key in (node as DomHandlerElement).attribs) {
			element.setAttribute(key, (node as DomHandlerElement).attribs[key]);
		}
		for (const child of (node as DomHandlerElement).childNodes) {
			element.appendChild(fromDomhandler(child, element));
		}
		newNode = element;
	} else {
		newNode = new Node();
	}
	newNode.parent = parent;
	return newNode;
}

export class Node implements DomNode {
	nodeType!: number;

	parent: Node | null = null;
	childNodes: Node[] = [];

	appendChild(node: Node) {
		node.parent?.removeChild(node);
		node.parent = this;
		if (!this.childNodes.includes(node)) this.childNodes.push(node);
		return node;
	}
	append(node: Node) {
		return this.appendChild(node);
	}

	removeChild(node: Node) {
		node.parent = null;
		this.childNodes = this.childNodes.filter((x) => x !== node);
	}

	insertBefore(node: Node, anchor: Node) {
		node.parent?.removeChild(node);
		node.parent = this;
		// a null/absent anchor means append, per the DOM spec -- findIndex would
		// return -1 and splice(-1) inserts before the *last* child instead
		let idx = this.childNodes.findIndex((x) => x === anchor);
		this.childNodes.splice(idx < 0 ? this.childNodes.length : idx, 0, node);
	}

	toStandard(): DomHandlerNode {
		return null!;
	}

	get parentNode(): Node | null {
		return this.parent;
	}

	get firstChild(): Node | null {
		return this.childNodes[0] ?? null;
	}

	get nextSibling(): Node | null {
		let self = this.parent?.childNodes?.findIndex((x) => x === this);
		return this.parent?.childNodes[self! + 1] ?? null;
	}
}

class ClassList extends Array implements DomClassList {
	constructor() {
		super();
	}

	add(...classes: string[]) {
		this.push(...classes.filter((x) => !this.includes(x)));
	}
	remove(...classes: string[]) {
		for (let cls of classes) {
			let idx = this.findIndex((x) => x === cls);
			if (idx !== -1) this.splice(idx, 1);
		}
	}

	set value(val: string) {
		this._replace(val.split(" "));
	}

	empty(): boolean {
		return this.length == 0;
	}

	toString(): string {
		return this.join(" ");
	}

	_replace(classes: string[]) {
		this.splice(0, this.length, ...classes);
	}
}

export class Element extends Node implements DomElement {
	__ssr_el_key: SsrElementKey | null = null;
	__ssr_text_count: number = 0;
	__ssr_comment_count: number = 0;

	nodeType: number = 1;

	namespace?: string;

	type: string;
	attributes: Map<string, string> = new Map();
	classList = new ClassList();

	component: ComponentContext<any> | undefined;

	style = new CSSOM.CSSStyleDeclaration();

	constructor(type: string, namespace?: string) {
		super();

		this.type = type;
		this.namespace = namespace;
	}

	addEventListener() {}

	setAttribute(key: string, value: any) {
		if (key === "class") this.classList.value = value;
		this.attributes.set(key, "" + value);
	}
	getAttribute(key: string) {
		return this.attributes.get(key) ?? null;
	}
	removeAttribute(key: string) {
		if (key === "class") this.classList.value = "";
		this.attributes.delete(key);
	}
	// applyIdent walks this to find the scope ident; without it every stamp it
	// would apply is silently skipped during ssr
	getAttributeNames() {
		return [...this.attributes.keys()];
	}
	hasAttribute(key: string) {
		return this.attributes.has(key);
	}

	get $() {
		return this.component;
	}

	set $(value: any) {
		this.component = value;
	}

	get innerHTML() {
		return renderToString(this.childNodes.map((x) => x.toStandard()));
	}
	set innerHTML(value: string) {
		let parsed = parseDocument(value);
		this.childNodes = parsed.childNodes.map((node) =>
			fromDomhandler(node, this)
		);
	}

	set innerText(value: string) {
		this.childNodes = [new Text(value)];
	}

	toStandard(): DomHandlerElement {
		if (this.style.cssText) {
			this.attributes.set("style", this.style.cssText);
		}

		let el = new DomHandlerElement(this.type, {
			...Object.fromEntries(this.attributes.entries()),
			...(this.classList.empty() ? {} : { class: this.classList.toString() }),
		});
		el.namespace = this.namespace;
		el.children = this.childNodes.map((x) => {
			let child = x.toStandard();
			child.parent = el;
			return child;
		});
		return el;
	}
}

// ::before, ::after, ::first-line and ::first-letter are the four pseudo-elements
// that predate the `::` syntax, so they still accept a one-colon spelling -- and a
// minifier will happily emit that spelling to save a byte. a browser's cssom
// normalizes it back to `::` on parse, and the scoper depends on that: it treats
// only `::` as a pseudo-element, and a one-colon `:after` reads to it as a
// pseudo-class, so the scope selector lands *behind* the pseudo-element instead of
// in front of it. that is not a parse error a browser reports -- it empties the
// `:where()` argument list and the rule quietly stops matching anything.
//
// rrweb-cssom hands the selector back exactly as it was written, so do the
// normalization here, where the rest of the pipeline already assumes it happened.
//
// the leading alternatives exist to be skipped over: an escape, an attribute
// selector or a string may hold a literal `:after` that is not a pseudo-element.
// the lookbehind leaves an already-correct `::after` alone, and the lookahead
// keeps a longer ident like `:after-foo` from matching its prefix
let LEGACY_PSEUDO =
	/\\.|\[(?:[^\]\\"']|\\.|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')*\]|(?<!:):(?:before|after|first-line|first-letter)(?![-\w\P{ASCII}])/giu;

let normalizeSelector = (sel: string) =>
	sel.replace(LEGACY_PSEUDO, (m) => (m[0] == ":" ? ":" + m : m));

// grouping rules nest, and a rule inside @media needs the same treatment
let normalizeRules = (list: any) =>
	[...list].forEach((rule: any) => {
		if (rule.selectorText)
			rule.selectorText = normalizeSelector(rule.selectorText);
		if (rule.cssRules) normalizeRules(rule.cssRules);
	});

let parseSheet = (value: string) => {
	let sheet = CSSOM.parse(value);
	normalizeRules(sheet.cssRules);
	return sheet;
};

export class Style extends Element implements DomStyleElement {
	constructor() {
		super("style");
	}

	sheet = new CSSOM.CSSStyleSheet();

	set innerText(value: string) {
		this.sheet = parseSheet(value);
	}

	toStandard(): DomHandlerElement {
		this.childNodes = [new Text(this.sheet.toString())];
		return super.toStandard();
	}
}

export class Comment extends Node implements DomCommentNode {
	__ssr_comment: number | null = null;
	nodeType: number = 8;

	_data: string = "";

	get data(): string {
		return this._data;
	}
	set data(val: string | number) {
		this._data = "" + val;
	}

	constructor(text: string) {
		super();

		this.data = text;
	}

	toStandard(): DomHandlerComment {
		return new DomHandlerComment(this.data);
	}
}

export class Text extends Node implements DomTextNode {
	__ssr_text: number | null = null;
	nodeType: number = 3;

	_data: string = "";

	get data(): string {
		return this._data;
	}
	set data(val: string | number) {
		this._data = "" + val;
	}

	constructor(text: string) {
		super();

		this.data = text;
	}

	toStandard(): DomHandlerText {
		return new DomHandlerText(this.data);
	}
}

interface ComponentData {
	_key: SsrComponentKey;
	_componentCount: number;
	_elementCount: number;
	_mapAsyncCount: number;
	_state?: SerializedVal;
}

export interface LoadError {
	/// name of the component function
	component: string;
	error: unknown;
}

export let newVDom = () => {
	let identCount = 0;

	let rootCxData = {
		_key: "" as SsrComponentKey,
		_componentCount: 0,
		_elementCount: 0,
		_mapAsyncCount: 0,
	} satisfies ComponentData;
	let cxMap: Map<ComponentContext<any>, ComponentData> = new Map();
	let objectMap: ObjectMap = new Map();

	let getCx = (cx?: ComponentContext<any>): ComponentData => {
		return (cx && cxMap.get(cx)) || rootCxData;
	};

	let push = <T extends Element>(
		cx: ComponentContext<any> | undefined,
		el: T
	): T => {
		let data = getCx(cx);
		let key = (data._key + ":" + data._elementCount++) as SsrElementKey;
		el.__ssr_el_key = key;
		el.setAttribute(SSR_ID, key);
		return el;
	};

	let promises: (Promise<any> | any)[] = [];
	let scopes: Record<string, SsrComponentKey> = {};
	let loadErrors: LoadError[] = [];

	let order: (SsrComponentKey | SsrMapAsyncKey)[] = [];
	let record = <T>(
		key: SsrComponentKey | SsrMapAsyncKey,
		promise: Promise<T>
	) =>
		// so that its one promise step
		promise.then(
			(v) => {
				order.push(key);
				return v;
			},
			(e) => {
				order.push(key);
				throw e;
			}
		);

	let mapAsyncHandler: MapAsyncHook = (cx, promise) => {
		let data = getCx(cx);
		let out = record(
			(data._key + "#" + data._mapAsyncCount++) as SsrMapAsyncKey,
			promise
		);
		promise.catch(() => {});
		promises.push(out);
		return out;
	};

	function createElement(
		type: "style",
		xmlns?: string,
		cx?: ComponentContext<any>
	): DomStyleElement;
	function createElement(
		type: string,
		xmlns?: string,
		cx?: ComponentContext<any>
	): DomElement;
	function createElement(
		type: string,
		_: any,
		cx?: ComponentContext<any>
	): DomElement {
		if (type === "style") return push(cx, new Style());
		return push(cx, new Element(type));
	}

	let doc = {
		createElement,
		createElementNS(ns: string, type: string, cx: ComponentContext<any>) {
			return push(cx, new Element(type, ns));
		},

		cxMap,
		objectMap,
		order,
		scopes,
		loadErrors,

		mapAsyncHandler,

		promises,

		head: new Element("head"),

		Comment,
		Text,
		Node,
		Element,
	};

	return [
		doc,
		Node,
		(text, parent) => {
			let node = new Text("" + text);
			node.__ssr_text = (parent as Element).__ssr_text_count++;
			return node;
		},
		(text, parent) => {
			let node = new Comment("" + text);
			node.__ssr_comment = (parent as Element).__ssr_comment_count++;
			return node;
		},
		(_component, style) => {
			let ret = "" + identCount++;
			style.setAttribute(SSR_DATA, ret);
			return ret;
		},
		() => false,
		(_cx, result) => {
			promises.push(result);
		},
		(lifecycle, init, _state, cx, parent) => {
			let parentData = getCx(parent);
			if (lifecycle == DomComponentState.BeforeComponentInit) {
				let keyRoot = parentData._key ? parentData._key + "." : "";
				let data = {
					_key: (keyRoot + parentData._componentCount++) as SsrComponentKey,
					_componentCount: 0,
					_elementCount: 0,
					_mapAsyncCount: 0,
				} satisfies ComponentData;

				cxMap.set(cx, data);
			} else if (lifecycle == DomComponentState.AfterComponentInit) {
				let data = getCx(cx);

				// we are in ssr, no running mounts
				cx.mount = undefined;
				let load = cx.load;
				if (load) {
					cx.load = () => {
						cx.load = load;
						return record(
							data._key,
							load().then(
								(x) => {
									data._state = serializeVal(objectMap, x);
									return x;
								},
								(error) => {
									loadErrors.push({ component: init.name, error });
									throw error;
								}
							)
						);
					};
				}
			}
		},
		() => true,
		(id, cx) => (scopes[id] = getCx(cx)._key),
	] as const satisfies DomImpl;
};
