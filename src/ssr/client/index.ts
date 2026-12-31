import {
	ComponentContext,
	DomComponentCallback,
	DomComponentState,
	DomElement,
	domImpl,
	DomImpl,
	DomStyleElement,
	MapAsyncHook,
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
	SsrStateData,
} from "../common/definitions";
import { getValueDecoder } from "../common/serialize";

let CREATE_ELEMENT = "createElement" as const;
let DLSSR_SELECTOR = `[${SSR_ID}]`;

interface ComponentData {
	_key: SsrComponentKey;
	_componentCount: number;
	_elementCount: number;
	_mapAsyncCount: number;

	// hold load/mapAsync until this batch
	_batch: number;
}

type SettleKey = SsrComponentKey | SsrMapAsyncKey;

export type { SsrStateData };
/// call when a navigation starts; call the returned function once everything it
/// built has been scoped. it resolves when the data has been applied, and rejects
/// if there wasn't any
export type BeginNav = (data: Promise<SsrStateData>) => () => Promise<void>;
export type NavSource = (begin: BeginNav) => void;

interface ElementData {
	_texts: Map<number, Text>;
	_comments: Map<number, Comment>;
	_textCounter: number;
	_commentCounter: number;
}

type Roots = [server: SsrComponentKey, client: SsrComponentKey][];
let EVERYTHING = [["", ""]] as any as Roots;
let inScope = (key: string, root: string) =>
	!root || (key + ".").replace("#", ".").startsWith(root + ".");

// dont inline to make sure ssr data is properly freed
let createReplay = () => {
	let active = 1,
		batch = 1;
	let oldMapAsync = mapAsyncHook;
	let newData = (_key: string): ComponentData => ({
		_key: _key as SsrComponentKey,
		_componentCount: 0,
		_elementCount: 0,
		_mapAsyncCount: 0,
		_batch: active && batch,
	});
	let root = newData("");
	let cxMap: WeakMap<ComponentContext<any>, ComponentData> = new WeakMap();
	let getCx = (cx?: ComponentContext<any>): ComponentData =>
		(cx && cxMap.get(cx)) || root;

	let scopes: [id: string, key: SsrComponentKey][] = [];
	let pending = new Map<SettleKey, (shipped?: any) => any>();
	let release = (key: SettleKey, shipped?: any) => {
		let settle = pending.get(key);
		pending.delete(key);
		return settle?.(shipped);
	};
	let flush = (roots: Roots = EVERYTHING) =>
		Promise.all(
			[...pending.keys()]
				.filter((key) => roots.some(([, client]) => inScope(key, client)))
				.map((key) => release(key))
		);

	let component: DomComponentCallback = (stage, _init, _state, cx, parent) => {
		if (stage == DomComponentState.BeforeComponentInit) {
			let { _key } = getCx(parent);
			cxMap.set(
				cx,
				newData((_key && _key + ".") + getCx(parent)._componentCount++)
			);
		} else {
			let { _key, _batch } = getCx(cx);
			if (_batch == batch)
				cx.load = () => new Promise((res) => pending.set(_key, res));
		}
	};
	let mapAsync: MapAsyncHook = (cx, promise) => {
		let data = getCx(cx);
		if (data._batch != batch) return oldMapAsync()(cx, promise);
		promise.catch(() => {});
		return new Promise((res, rej) =>
			pending.set(
				(data._key + "#" + data._mapAsyncCount++) as SsrMapAsyncKey,
				() => promise.then(res, rej)
			)
		);
	};

	let apply = async (data: SsrStateData, roots: Roots) => {
		let decode = getValueDecoder(data.k, data.p, data.r);
		for (let key of data.o)
			for (let [server, client] of roots)
				if (inScope(key, server))
					await release(
						(client + key.slice(server.length)) as SettleKey,
						decode(data.d[key as SsrComponentKey])
					);
		flush(roots);
	};
	let end = () => {
		if (!--active) {
			batch++;
			scopes = [];
			flush();
		}
	};

	return {
		_getCx: getCx,
		_component: component,
		_mapAsync: mapAsync,
		async _hydrate(data: SsrStateData) {
			await apply(data, EVERYTHING);
			while (pending.size) await flush();
		},
		_end: end,
		_listen(source: NavSource, old: DomImpl) {
			let impl = [...old] as DomImpl;
			impl[7] = component;
			impl[9] = (id, cx) => active && scopes.push([id, getCx(cx)._key]);
			setDomImpl(() => impl);
			setMapAsyncHook(() => mapAsync);

			source((promise) => {
				active++;
				promise.catch(() => {});

				let run = async () => {
					try {
						let data = await promise;
						await apply(
							data,
							scopes.flatMap(([id, key]) =>
								data.s[id] ? [[data.s[id], key]] : []
							)
						);
					} finally {
						end();
					}
				};
				let applied: Promise<void> | undefined;
				return () => (applied ||= run());
			});
		},
	};
};

export let hydrate = async (
	component: () => any,
	ssrRoot: HTMLElement,
	documentHead: HTMLElement,
	ssrDataEl: HTMLElement,
	source?: NavSource
) => {
	dev: {
		if (ssrDataEl.getAttribute(SSR_DATA) !== ":3") throw "invalid ssr data";
		if (!ssrRoot.getAttribute(SSR_ID)) throw "invalid ssr root";
	}
	let ssrData: SsrData = JSON.parse(ssrDataEl.textContent);
	let replay = /* @__NOINLINE__ */ createReplay();

	let ids = new Map(
		[
			...ssrRoot.querySelectorAll(DLSSR_SELECTOR),
			...documentHead.querySelectorAll(DLSSR_SELECTOR),
			ssrRoot,
		].map((_el) => [_el.getAttribute(SSR_ID) as SsrElementKey, _el])
	);
	let elData: Map<Element, ElementData> = new Map();
	let adopted = (el: DomElement) => !!el.getAttribute(SSR_ID);

	let hydratedCb: () => void,
		hydratedPromise = new Promise<void>((r) => (hydratedCb = r));

	let promises: (Promise<any> | any)[] = [];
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
		let data = replay._getCx(cx);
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
		replay._component,
		adopted,
	];
	let mapAsync = mapAsyncHook;

	setDomImpl(() => vdom);
	setMapAsyncHook(() => replay._mapAsync);
	let ret = await component();

	await replay._hydrate(ssrData);
	while (promises.length) await Promise.allSettled(promises.splice(0));
	setMapAsyncHook(mapAsync);
	setDomImpl(_old);
	replay._end();
	for (let el of ids.values()) el.removeAttribute(SSR_ID);
	if (source) replay._listen(source, old);
	hydratedCb!();

	return ret;
};
