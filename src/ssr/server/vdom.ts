import { ComponentContext, DomImpl } from "dreamland/core";

// @ts-expect-error rrweb-cssom doesn't have types
import { CSSOM } from "rrweb-cssom";

import {
	Element as DomElement,
	Comment as DomComment,
	Text as DomText,
	AnyNode as DomNode,
} from "domhandler";
import { parseDocument } from "htmlparser2";
import renderToString from "dom-serializer";
import { SSR_DATA, SSR_ID } from "../common/consts";
import { ObjectMap, WatchedState, watchState } from "../common/serialize";

export class Node {
	_id!: number;
	nodeType!: number;

	parent?: Node;
	childNodes: Node[] = [];

	appendChild(node: Node) {
		if (node.parent !== this) {
			node.parent = this;
			this.childNodes.push(node);
		}
		return node;
	}
	append(node: Node) {
		return this.appendChild(node);
	}

	removeChild(node: Node) {
		const idx = this.childNodes.indexOf(node);
		if (idx < 0) return;
		node.parent = undefined;
		this.childNodes.splice(idx, 1);
	}

	replaceChild(el: Node, node: Node) {
		let idx = this.childNodes.findIndex((x) => x === node);
		this.childNodes[idx] = el;
		el.parent = this;
		node.parent = undefined;
	}

	insertBefore(node: Node, anchor: Node) {
		this.removeChild(node);
		node.parent = this;
		// a null/absent anchor means append, per the DOM spec -- findIndex would
		// return -1 and splice(-1) inserts before the *last* child instead
		let idx = this.childNodes.findIndex((x) => x === anchor);
		this.childNodes.splice(idx < 0 ? this.childNodes.length : idx, 0, node);
	}

	toStandard(): DomNode {
		return null!;
	}

	get parentNode() {
		return this.parent;
	}

	get firstChild() {
		return this.childNodes[0];
	}

	get nextSibling() {
		let self = this.parent?.childNodes?.findIndex((x) => x === this);
		return this.parent?.childNodes[self! + 1];
	}
}

class ClassList extends Array {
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

export class Element extends Node {
	nodeType: number = 1;

	namespace?: string;

	type: string;
	attributes: Map<string, string> = new Map();
	classList = new ClassList();

	component: ComponentContext<any> | undefined;
	watchedState: WatchedState | undefined;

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

	replaceWith(el: Element) {
		if (!this.parent) throw new Error("element has no parent");
		this.parent.replaceChild(el, this);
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
	set textContent(value: string) {
		this.childNodes = [new Text(value)];
	}

	toStandard(): DomElement {
		if (this.style.cssText) {
			this.attributes.set("style", this.style.cssText);
		}

		let el = new DomElement(this.type, {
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

function fromDomhandler(node: DomNode, parent: Node): Node {
	let newNode: Node;
	if (node.type === "text") {
		newNode = new Text((node as DomText).data);
	} else if (node.type === "comment") {
		newNode = new Comment((node as DomComment).data);
	} else if (node.type === "tag") {
		const element = new Element((node as DomElement).name);
		for (const key in (node as DomElement).attribs) {
			element.setAttribute(key, (node as DomElement).attribs[key]);
		}
		for (const child of (node as DomElement).childNodes) {
			element.appendChild(fromDomhandler(child, element));
		}
		newNode = element;
	} else {
		newNode = new Node();
	}
	newNode.parent = parent;
	return newNode;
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

export class Style extends Element {
	constructor() {
		super("style");
	}

	sheet = new CSSOM.CSSStyleSheet();

	set innerText(value: string) {
		this.sheet = parseSheet(value);
	}
	set textContent(value: string) {
		this.sheet = parseSheet(value);
	}

	toStandard(): DomElement {
		this.childNodes = [new Text(this.sheet.toString())];
		return super.toStandard();
	}
}

export class Comment extends Node {
	nodeType: number = 8;
	data: string;

	constructor(text: string) {
		super();

		this.data = text;
	}

	toStandard(): DomComment {
		return new DomComment(this.data);
	}
}

export class Text extends Node {
	nodeType: number = 3;

	data: string;

	constructor(text: string) {
		super();

		this.data = text;
	}

	toStandard(): DomText {
		return new DomText(this.data);
	}
}

export let newVDom = () => {
	let elArr: Node[] = [];
	let push = (el: Node) => {
		let i = elArr.push(el) - 1;
		el._id = i;
		if (el instanceof Element) el.setAttribute(SSR_ID, "" + i);
		return el;
	};

	let identArr: Map<number, string> = new Map();

	let objectMap: ObjectMap = new Map();

	let promises: (Promise<any> | any)[] = [];

	return [
		{
			createElement(type: string) {
				return push(type === "style" ? new Style() : new Element(type));
			},
			createElementNS(ns: string, type: string) {
				return push(new Element(type, ns));
			},

			elArr,
			identArr,
			objectMap,

			promises,

			head: new Element("head"),

			Comment,
			Text,
			Node,
			Element,
		},
		Node,
		(text?: any) => push(new Text("" + text)),
		(text?: any) => push(new Comment("" + text)),
		(_component, style) => {
			let ret = "" + identArr.size;
			identArr.set(elArr.length, ret);
			(style as any as Style).setAttribute(SSR_DATA, ret);
			return ret;
		},
		() => false,
		(_state, _cx, result) => {
			promises.push(result);
		},
		(_init, state, cx) => {
			if (cx) {
				// we are in ssr, no running mounts
				cx.mount = undefined;
				let load = cx.load;
				if (load) {
					cx.load = async () => {
						(state.root as any as Element).watchedState = await watchState(
							state,
							objectMap,
							load
						);
					};
				}
			}
		},
	] as const satisfies DomImpl;
};
