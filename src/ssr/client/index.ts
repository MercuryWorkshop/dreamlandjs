import {
	ComponentContext,
	DomComponentState,
	DomElement,
	domImpl,
	DomImpl,
	DomStyleElement,
	mapAsyncHook,
	setDomImpl,
	setMapAsyncHook,
} from "dreamland/core";
import {
	SSR_DATA,
	SSR_ID,
	SsrComponentKey,
	SsrData,
	SsrElementKey,
	SsrMapAsyncKey,
} from "../common/definitions";
import { getValueDecoder } from "../common/serialize";

let CREATE_ELEMENT = "createElement" as const;
let DLSSR_SELECTOR = `[${SSR_ID}]`;

interface ComponentData {
	_key: SsrComponentKey;
	_componentCount: number;
	_elementCount: number;
	_mapAsyncCount: number;
}

interface ElementData {
	_texts: Map<number, Text>;
	_comments: Map<number, Comment>;
	_textCounter: number;
	_commentCounter: number;
}

export let hydrate = async (
	component: () => any,
	ssrRoot: HTMLElement,
	documentHead: HTMLElement,
	ssrDataEl: HTMLElement
) => {
	dev: {
		if (ssrDataEl.getAttribute(SSR_DATA) !== ":3") throw "invalid ssr data";
		if (!ssrRoot.getAttribute(SSR_ID)) throw "invalid ssr root";
	}
	let ssrData: SsrData = JSON.parse(ssrDataEl.textContent);
	let deserialize = getValueDecoder(ssrData.k, ssrData.p, ssrData.r);

	let ids = new Map(
		[
			...ssrRoot.querySelectorAll(DLSSR_SELECTOR),
			...documentHead.querySelectorAll(DLSSR_SELECTOR),
			ssrRoot,
		].map((_el) => [_el.getAttribute(SSR_ID) as SsrElementKey, _el])
	);
	let elData: Map<Element, ElementData> = new Map();
	let adopted = (el: DomElement) => !!el.getAttribute(SSR_ID);

	let loadData = new Map(Object.entries(ssrData.d));

	let rootCxData = {
		_key: "" as SsrComponentKey,
		_componentCount: 0,
		_elementCount: 0,
		_mapAsyncCount: 0,
	} satisfies ComponentData;
	let cxMap: Map<ComponentContext<any>, ComponentData> = new Map();
	let getCx = (cx?: ComponentContext<any>): ComponentData => {
		return (cx && cxMap.get(cx)) || rootCxData;
	};

	let hydratedCb: () => void,
		hydratedPromise = new Promise<void>((r) => (hydratedCb = r));

	let promises: (Promise<any> | any)[] = [];
	let pending = new Map<
		SsrComponentKey | SsrMapAsyncKey,
		() => Promise<void>
	>();
	let hold = <T>(key: SsrComponentKey | SsrMapAsyncKey, result: Promise<T>) => {
		result.catch(() => {});
		return new Promise<T>((res, rej) =>
			pending.set(key, () => result.then(res, rej))
		);
	};
	let replay = async (key: SsrComponentKey | SsrMapAsyncKey) => {
		let release = pending.get(key);
		pending.delete(key);
		await release?.();
	};

	let _old = domImpl,
		old = _old();

	function createEl(
		type: "style",
		xmlns?: string,
		cx?: ComponentContext<any>
	): DomStyleElement;
	function createEl(
		type: string,
		xmlns?: string,
		cx?: ComponentContext<any>
	): DomElement;
	function createEl(
		type: string,
		xmlns?: string,
		cx?: ComponentContext<any>
	): DomElement {
		let data = getCx(cx);
		let key = `${data._key}:${data._elementCount++}` as SsrElementKey;
		let el: Element | undefined;
		if (!(el = ids.get(key))) {
			return old[0][xmlns ? (`${CREATE_ELEMENT}NS` as const) : CREATE_ELEMENT](
				type,
				xmlns!,
				cx
			);
		}

		let children = [...el.childNodes];
		let textData = ssrData.t[key],
			commentData = ssrData.c[key];
		let texts = new Map(),
			comments = new Map();
		if (textData) {
			for (let [idx, ...splits] of textData) {
				let text: Text = children[idx] as Text;
				for (let [counter, len] of splits) {
					if (!len) continue; // recreate empty text node later
					texts.set(counter, text);
					if (text.data.length !== len) text = text.splitText(len);
				}
			}
		}
		if (commentData) {
			for (let [parsedIndex, counter] of commentData) {
				comments.set(counter, children[parsedIndex] as Comment);
			}
		}

		elData.set(el, {
			_texts: texts,
			_comments: comments,
			_textCounter: 0,
			_commentCounter: 0,
		});

		return el as HTMLElement;
	}
	let vdom: DomImpl = [
		{
			createElement: createEl,
			createElementNS: createEl,
			head: documentHead,
		},
		old[1],
		(text, parent) => {
			let el = elData.get(parent as HTMLElement);
			return el?._texts.get(el._textCounter++) || old[2](text, parent);
		},
		(comment, parent) => {
			let el = elData.get(parent as HTMLElement);
			return el?._comments.get(el._commentCounter++) || old[3](comment, parent);
		},
		(init, style) => style.getAttribute(SSR_DATA) || old[4](init, style),
		adopted,
		(_cx, result) => {
			promises.push(result);
			return hydratedPromise;
		},
		(lifecycle, _init, _state, cx, parent) => {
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
				if (loadData.has(data._key))
					cx.load = () =>
						hold(
							data._key,
							Promise.resolve(deserialize(loadData.get(data._key)!))
						);
			}
		},
		adopted,
	];
	let mapAsync = mapAsyncHook;

	setDomImpl(() => vdom);
	setMapAsyncHook(() => (cx, promise) => {
		let data = getCx(cx);
		return hold(
			(data._key + "#" + data._mapAsyncCount++) as SsrMapAsyncKey,
			promise
		);
	});
	let root = await component();

	for (let key of ssrData.o) await replay(key);
	while (pending.size) await replay(pending.keys().next().value!);

	while (promises.length) await Promise.allSettled(promises.splice(0));
	setMapAsyncHook(mapAsync);
	setDomImpl(_old); // TODO replace with minimal domimpl for cx.load on navigation
	hydratedCb!();

	return root;
};
