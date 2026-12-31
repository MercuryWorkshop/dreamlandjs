import { createState, isStateful, NO_CHANGE, Stateful } from "dreamland/core";

export type PrimitiveVal = undefined | null | string | number | boolean;
export type SerializedPrimitiveVal = null | string | number | boolean | [];

const enum SerializedValType {
	Primitive,
	Ref,
}

const enum SerializedRefType {
	Object,
	Array,
	Set,
	Map,
}

type SerializedRefData =
	| {
			_type: SerializedRefType.Object;
			_stateful: boolean;
			_val: [string, SerializedVal][];
	  }
	| { _type: SerializedRefType.Array; _val: SerializedVal[] }
	| { _type: SerializedRefType.Set; _val: SerializedVal[] }
	| { _type: SerializedRefType.Map; _val: [SerializedVal, SerializedVal][] };

type SerializedRef = { _id: number; _data?: SerializedRefData };
export type SerializedVal =
	| { _type: SerializedValType.Primitive; _val: PrimitiveVal }
	| { _type: SerializedValType.Ref; _id: number };
export type ObjectMap = Map<any, SerializedRef>;

type BakedObjectVals = [number, BakedVal][];
type BakedMapVals = [BakedVal, BakedVal][];
type BakedRef =
	| [stateful: 0 | 1, ...vals: BakedObjectVals] // Object
	| [2, ...BakedVal[]] // Array
	| [3, ...BakedMapVals] // Map
	| [4, ...BakedVal[]]; // Set
type BakedRefShell =
	| [Record<string, any> | Stateful<Record<string, any>>, vals: BakedObjectVals]
	| [any[], BakedVal[]]
	| [Map<any, any>, BakedMapVals]
	| [Set<any>, BakedVal[]];
export type BakedVal = number | BakedRef; // positive ref to primstore, negative ref to refstore, or inline reference type

export type KeyStore = string[];
export type PrimStore = SerializedPrimitiveVal[];
export type RefStore = BakedRef[];
export type RefShellStore = BakedRefShell[];

export let serializeVal = (
	objects: ObjectMap,
	val: any
): SerializedVal | undefined => {
	let serialize = (val: unknown, set: Set<any>): SerializedVal | undefined => {
		if (
			typeof val == "string" ||
			typeof val == "number" ||
			typeof val == "boolean" ||
			val === undefined ||
			val === null
		) {
			return { _type: SerializedValType.Primitive, _val: val };
		} else {
			let entry: SerializedRef;
			let replace = !set.has(val);

			if (objects.has(val)) entry = objects.get(val)!;
			else {
				objects.set(val, (entry = { _id: objects.size } as SerializedRef));
				replace = true;
			}

			set.add(val);
			if (replace) {
				let data: SerializedRefData;
				if (val instanceof Array) {
					data = {
						_type: SerializedRefType.Array,
						_val: val.map(
							(x) =>
								serialize(x, set) || {
									_type: SerializedValType.Primitive,
									_val: undefined,
								}
						),
					};
				} else if (val instanceof Map) {
					data = {
						_type: SerializedRefType.Map,
						_val: [...val.entries()].flatMap(([k, v]) => {
							let key = serialize(k, set);
							let val = serialize(v, set);
							if (key && val) return [[key, val]];
							else return [];
						}),
					};
				} else if (val instanceof Set) {
					data = {
						_type: SerializedRefType.Set,
						_val: [...val].flatMap((x) => {
							let serialized = serialize(x, set);
							if (serialized) return [serialized];
							else return [];
						}),
					};
				} else if (
					typeof val == "object" &&
					(val.constructor === undefined || val.constructor === Object) &&
					!(val as any)[NO_CHANGE]
				) {
					let props = [];
					for (let prop in val) {
						let serialized = serialize((val as any)[prop], set);
						if (serialized)
							props.push([prop, serialized] as [string, SerializedVal]);
					}
					data = {
						_type: SerializedRefType.Object,
						_stateful: isStateful(val),
						_val: props,
					};
				} else {
					dev: {
						console.warn(
							"[dreamland/ssr] unsupported ref type skipped while serializing",
							val
						);
					}
					set.delete(val);
					// not safe to delete from objects map
					return undefined;
				}
				entry._data = data;
			}

			return { _type: SerializedValType.Ref, _id: entry._id };
		}
	};

	return serialize(val, new Set());
};

export let bakeSerializedValues = <StateKey extends PropertyKey>(
	_objects: ObjectMap,
	vals: (readonly [StateKey, SerializedVal])[]
): [KeyStore, PrimStore, RefStore, (readonly [StateKey, BakedVal])[]] => {
	let objects = new Map([..._objects].map((x) => [x[1]._id, x[1]]));

	let keyCounts = new Map<string, number>();
	let primCounts = new Map<PrimitiveVal, number>();
	let refCounts = new Map<number, number>();
	let refq: number[] = [];
	let inc = <T>(map: Map<T, number>, val: T) =>
		map.set(val, (map.get(val) || 0) + 1);
	let count = (val: SerializedVal) => {
		if (val._type == SerializedValType.Primitive) {
			inc(primCounts, val._val);
		} else {
			let n = refCounts.get(val._id) || 0;
			refCounts.set(val._id, n + 1);
			if (!n) refq.push(val._id);
		}
	};
	for (let [_, val] of vals) {
		count(val);
	}
	while (refq.length) {
		let ref = objects.get(refq.pop()!)!._data;
		if (ref?._type === SerializedRefType.Object) {
			for (let [k, v] of ref._val) {
				inc(keyCounts, k);
				count(v);
			}
		} else if (ref?._type === SerializedRefType.Array) {
			ref._val.forEach((x) => {
				if (x) count(x);
			});
		} else if (ref?._type === SerializedRefType.Set) {
			ref._val.forEach(count);
		} else if (ref?._type === SerializedRefType.Map) {
			ref._val.forEach(([k, v]) => {
				count(k);
				count(v);
			});
		}
	}

	let keyStore = [...keyCounts].sort((a, b) => b[1] - a[1]).map(([x]) => x);
	let primStore = [...primCounts].sort((a, b) => b[1] - a[1]).map(([x]) => x);
	let refStore = [...refCounts]
		.filter(([_, n]) => n > 1)
		.sort((a, b) => b[1] - a[1])
		.map(([x]) => x);

	let keys = new Map(keyStore.map((x, i) => [x, i]));
	let prims = new Map(primStore.map((x, i) => [x, i]));
	let refs = new Map(refStore.map((x, i) => [x, i]));

	let convertRef = (val: SerializedRef): BakedRef => {
		let obj = objects.get(val._id)!._data;
		if (obj?._type === SerializedRefType.Object) {
			return [
				obj._stateful ? 1 : 0,
				...obj._val.map(
					([k, v]) => [keys.get(k)!, convertVal(v)] as [number, BakedVal]
				),
			];
		} else if (obj?._type === SerializedRefType.Array) {
			return [2, ...obj._val.map((x) => (x ? convertVal(x) : x))];
		} else if (obj?._type === SerializedRefType.Map) {
			return [
				3,
				...obj._val.map(
					([k, v]) => [convertVal(k), convertVal(v)] as [BakedVal, BakedVal]
				),
			];
		} else if (obj?._type === SerializedRefType.Set) {
			return [4, ...obj._val.map((x) => convertVal(x))];
		}
		throw new Error("unreachable??");
	};
	let convertVal = (val: SerializedVal): BakedVal => {
		if (val._type === SerializedValType.Primitive) {
			return prims.get(val._val)!;
		} else {
			if (refs.has(val._id)) {
				return -1 - refs.get(val._id)!;
			} else {
				return convertRef(val);
			}
		}
	};

	return [
		keyStore,
		primStore.map((x) => (x === undefined ? [] : x)),
		refStore.map((x) => convertRef(objects.get(x)!)),
		vals.map(([i, x]) => [i, convertVal(x)]),
	];
};

export let getValueDecoder = (
	keyStore: KeyStore,
	primStore: PrimStore,
	refStore: RefStore
) => {
	let shellFor = ([n, ...x]: BakedRef): BakedRefShell => {
		if (n < 2) return [n ? createState({}) : {}, x as any];
		else if (n == 2) return [[], x as any];
		else if (n == 3) return [new Map(), x as any];
		else if (n == 4) return [new Set(), x as any];
		dev: {
			throw new Error("unreachable??");
		}
	};
	let fill = ([shell, vals]: BakedRefShell): any => {
		if (shell instanceof Array) {
			(vals as any as BakedVal[]).forEach((x) => {
				shell.push(hydrateVal(x));
			});
		} else if (shell instanceof Map) {
			(vals as any as BakedMapVals).forEach(([k, v]) => {
				shell.set(hydrateVal(k), hydrateVal(v));
			});
		} else if (shell instanceof Set) {
			(vals as any as BakedVal[]).forEach((x) => {
				shell.add(hydrateVal(x));
			});
		} else {
			(vals as any as BakedObjectVals).forEach(([k, v]) => {
				shell[keyStore[k]] = hydrateVal(v);
			});
		}
		return shell;
	};
	let hydrateVal = (val: BakedVal): any => {
		if (val instanceof Array) {
			return fill(shellFor(val));
		} else if (val < 0) {
			return refs[-1 - val][0];
		} else {
			return prims[val];
		}
	};
	let prims = primStore.map((x) => (x instanceof Array ? undefined : x));
	let refs = refStore.map(shellFor);
	refs.forEach(fill);

	return hydrateVal;
};
