import { MAP, NO_CHANGE, WEAKMAP } from "../consts";
import { currentComponentCx, CxListener, withCx } from "../cx";
import { ComponentContext } from "../jsx/definitions";
import { ObjectProp } from "../utils";
import {
	_stateListen,
	_stateListenRemove,
	isStateful,
	Stateful,
	StepCollector,
	stepCollectors,
	InternalStateful,
	_callStateListeners,
	createState,
} from "./state";
import { useTrap, UseTrapMap, useTrapMap } from "./use";
import { StateListenerNode, walkStateListeners } from "./util";

export type MapAsyncHook = <T>(
	cx: ComponentContext<any> | undefined,
	result: Promise<T>
) => Promise<T>;
export let mapAsyncHook: () => MapAsyncHook = () => (_cx, result) => result;
export let setMapAsyncHook = (hook: () => MapAsyncHook) => {
	mapAsyncHook = hook;
};

let constraints: WeakMap<any, Pointer<any>[]> = WEAKMAP();

const enum PointerType {
	Regular = 0,
	Mapped = 1,
	Zipped = 2,
}

type StateStepVal = Pointer<ObjectProp> | ObjectProp;
type StateStep = {
	readonly _prop: StateStepVal;
	// the computed value used in _recalculate
	_computed?: any;
	// the current state object that has the listener, and the prop the listener
	// was registered under (_prop may be a pointer, so it can change under us)
	_state?: Stateful<any>;
	_lprop?: ObjectProp;
};
type InternalPointer<T> =
	| {
			readonly _type: PointerType.Regular;
			readonly _state: Stateful<any>;
			readonly _path: ReadonlyArray<StateStep>;
	  }
	| {
			readonly _type: PointerType.Mapped;

			readonly _ptr: Pointer<any>;
			readonly _map: (val: any) => T;
			readonly _reverse?: (val: T) => any | typeof NO_CHANGE;
	  }
	| {
			readonly _type: PointerType.Zipped;

			readonly _ptrs: ReadonlyArray<Pointer<any>>;
	  };
type InternalRegularPointer<T> = InternalPointer<T> & {
	readonly _type: PointerType.Regular;
};

export interface InitializingPointer {
	_state: Stateful<any>;
	_path: ObjectProp[];
	_collector: StepCollector;
}

let unwrapStep = (val: StateStep): any => unwrapValue(val._prop);
let followPath = (obj: any, path: ReadonlyArray<StateStep>): any =>
	path.length - 1
		? path.reduce((acc, x) => acc[unwrapStep(x)], obj)
		: obj[unwrapStep(path[0])];

let newPtr = (ptr: InternalPointer<any>) => new Pointer<any>(ptr);
export let usestrPtr = (
	template: TemplateStringsArray,
	params: any[]
): Pointer<string> =>
	newPtr({
		_type: PointerType.Zipped,
		_ptrs: params.filter((x) => x instanceof Pointer),
	}).map((vals) => {
		let i = 0;
		return template
			.flatMap((str, j) => [
				str,
				params[j] instanceof Pointer ? vals[i++] : params[j],
			])
			.join("");
	});

export let initializeStep = (
	map: UseTrapMap,
	step: ObjectProp
): StateStepVal => {
	// map will just return nothing, cast to reduce code size
	let init = map.get(step as symbol);
	if (init instanceof Pointer) return init;
	else if (!init) return step;

	stepCollectors.push(init._collector);
	init._collector._ptr = null!;

	return newPtr({
		_type: PointerType.Regular,
		_state: init._state,
		_path: init._path.map((x) => ({ _prop: initializeStep(map, x) })),
	});
};

type Truthy<T> = NonNullable<Exclude<T, false | 0 | "" | null | undefined>>;
type Falsy<T> = Extract<T, false | 0 | "" | null | undefined>;

export type PointerListener<T> = (val: T) => void;

export class Pointer<T> {
	// @internal
	declare _id?: symbol;
	// @internal
	_weak = new WeakRef(this);
	// @internal
	declare _cx?: ComponentContext<any>;

	// @internal
	declare _ptr: InternalPointer<T>;
	// @internal
	_listeners: CxListener<T>[] = [];
	// @internal
	declare d /* _deps */?: StateListenerNode<Pointer<T>, number | undefined>;
	// @internal
	declare p /* _proxied */?: StateListenerNode<InternalStateful, ObjectProp>;

	// @internal
	_recalculate(i: number, ptr: InternalRegularPointer<T>, step: StateStep) {
		let old = step._state,
			oldProp = step._lprop,
			// the previous step's _computed is always up to date here: both callers
			// walk forward from the step that changed
			last = i ? ptr._path[i - 1]._computed : ptr._state,
			prop = unwrapStep(step);

		step._computed = last[prop];
		step._state = isStateful(last) ? last : null;

		if (old !== step._state || oldProp !== prop) {
			if (old) _stateListenRemove(old, oldProp!, this, i);
			if (step._state)
				_stateListen(step._state, (step._lprop = prop), this._weak, i);
		}
	}

	// @internal
	// called on step pointer changes and for dependencies of this pointer depending on pointer type
	_pointerChanged(i?: number) {
		if (this._ptr._type == PointerType.Regular) {
			this._changed(i!);
		} else {
			// zipped/mapped. nothing to recalculate
			this._callListeners();
		}
	}

	// @internal
	// called on regular pointer changes. recalculates step tree for stuff after itself
	_changed(i: number) {
		let ptr = this._ptr;
		dev: {
			if (ptr._type != PointerType.Regular) throw "unreachable";
		}

		for (; i < ptr._path.length; i++) {
			this._recalculate(i, ptr, ptr._path[i]);
		}

		this._callListeners();
	}

	// @internal
	_callListeners(this: Pointer<T>) {
		let listeners = this._listeners,
			value: T;
		if (listeners.length || this.p) {
			value = this.value;
			listeners.forEach(([a, b]) => withCx(b, a, value));
			walkStateListeners(
				(internal, key) => _callStateListeners(internal, key, value),
				this,
				"p"
			);
		}
		walkStateListeners((ptr, index) => ptr._pointerChanged(index), this, "d");
	}

	// @internal
	constructor(internal: InternalPointer<T>) {
		this._ptr = internal;

		if (internal._type == PointerType.Regular) {
			internal._path.forEach((x, i) => {
				if (x._prop instanceof Pointer) x._prop._listenDep(this._weak, i);
				this._recalculate(i, internal, x);
			});
		} else if (internal._type == PointerType.Mapped) {
			internal._ptr._listenDep(this._weak);
		} else if (internal._type == PointerType.Zipped) {
			internal._ptrs.forEach((x) => x._listenDep(this._weak));
		}

		this._cx = currentComponentCx;
	}

	get value(): T {
		let ptr = this._ptr;

		if (ptr._type == PointerType.Regular) {
			return followPath(ptr._state, ptr._path);
		} else if (ptr._type == PointerType.Mapped) {
			return withCx(this._cx, ptr._map, ptr._ptr.value);
		} else if (ptr._type == PointerType.Zipped) {
			return ptr._ptrs.map((x) => x.value) as any;
		}
		dev: {
			throw "unreachable";
		}
	}

	// @internal
	_set(val: T): boolean {
		let ptr = this._ptr;
		let recalculated: any;

		if (ptr._type == PointerType.Regular) {
			followPath(ptr._state, ptr._path.slice(0, -1))[
				unwrapStep(ptr._path[ptr._path.length - 1])
			] = val;
			return true;
		} else if (ptr._type == PointerType.Mapped) {
			if (
				ptr._reverse &&
				(recalculated = withCx(this._cx, ptr._reverse, val)) !== NO_CHANGE
			) {
				ptr._ptr.value = recalculated;
				return true;
			}
		}
		// zipped
		return false;
	}
	set value(val: T) {
		this._set(val);
	}

	[Symbol.toPrimitive]() {
		if (useTrap) useTrapMap.set((this._id ||= Symbol()), this);
		return this._id;
	}

	// @internal
	_listenDep(ptr: WeakRef<Pointer<any>>, i?: number): void {
		this.d = { _value: ptr, _index: i, _next: this.d };
	}
	// @internal
	_listen(func: PointerListener<T>) {
		this._listeners.push([func, currentComponentCx]);
	}
	listen(func: PointerListener<T>) {
		if (this._cx) this.constrain(this._cx);
		this._listen(func);
	}

	zip<Ptrs extends ReadonlyArray<Pointer<any>>>(
		...pointers: Ptrs
	): Pointer<
		[
			T,
			...{
				[Idx in keyof Ptrs]: Ptrs[Idx] extends Pointer<infer Val> ? Val : never;
			},
		]
	> {
		return newPtr({
			_type: PointerType.Zipped,
			_ptrs: [this, ...pointers],
		});
	}

	and<R>(then: R | ((val: Truthy<T>) => R)): Pointer<Falsy<T> | R> {
		return this.map(
			(val): Falsy<T> | R =>
				(val as Falsy<T>) &&
				(typeof then === "function"
					? (then as (val: Truthy<T>) => R)(val as Truthy<T>)
					: then)
		);
	}

	or<R>(then: R | ((val: Falsy<T>) => R)): Pointer<Truthy<T> | R> {
		return this.map(
			(val) =>
				(val as Truthy<T>) ||
				(typeof then === "function"
					? (then as (val: Falsy<T>) => R)(val as Falsy<T>)
					: then)
		);
	}
	not(): Pointer<boolean> {
		return this.map((val) => !val);
	}

	map<U>(func: (val: T) => U): Pointer<U>;
	map<U>(
		func: (val: T) => U,
		reverse: (val: U) => T | typeof NO_CHANGE
	): Pointer<U>;
	map<U>(_map: (val: T) => U, _reverse?: (val: U) => T | typeof NO_CHANGE) {
		return newPtr({
			_type: PointerType.Mapped,
			_ptr: this,
			_map,
			_reverse,
		});
	}
	mapEach<U, R>(
		this: Pointer<ArrayLike<U>>,
		func: (val: U) => R
	): Pointer<R[]> {
		let cache: Map<U, R> = MAP();
		return this.map((x) => {
			let next: typeof cache = MAP();
			let ret = Array.from(x, (val) => {
				// dont cache repeated vals, since i.e. they cannot share nodes
				if (next.has(val)) return func(val);
				let mapped = cache.has(val) ? cache.get(val)! : func(val);
				next.set(val, mapped);
				return mapped;
			});
			cache = next;
			return ret;
		});
	}

	mapAsync<U>(func: (val: T) => Promise<U>): MapAsyncPointer<U> {
		let state = createState({ _pending: true }) as Stateful<{
			_val?: U;
			_error?: unknown;
			_pending: boolean;
		}>;
		let run = 0;
		let ret = use(state._val) as MapAsyncPointer<U>;
		ret.pending = use(state._pending);
		ret.error = use(state._error);
		maybeListen(this, state, (x) => {
			let id = ++run;
			state._pending = true;
			mapAsyncHook()(currentComponentCx, func(x))
				.then((v) => {
					if (id == run) {
						state._val = v;
						state._error = undefined;
						state._pending = false;
					}
				})
				.catch((e) => {
					if (id == run) {
						state._error = e;
						state._pending = false;
					}
				});
		});
		return ret;
	}

	constrain(to: any) {
		let arr = to[NO_CHANGE];
		if (!arr && !(arr = constraints.get(to))) constraints.set(to, (arr = []));
		arr.push(this);
		return this;
	}
	unconstrain(to: any) {
		let arr = to[NO_CHANGE] || constraints.get(to),
			idx;
		if (arr && (idx = arr.indexOf(this)) >= 0) {
			arr.splice(idx, 1);
		}
	}
}

export interface MapAsyncPointer<T> extends Pointer<T | undefined> {
	pending: Pointer<boolean>;
	error: Pointer<unknown | undefined>;
}

export let unwrapValue = <T>(val: Pointer<T> | T): T =>
	val instanceof Pointer ? val.value : (val as T);
export let maybeListen = <T>(
	val: Pointer<T> | T,
	constrain: any,
	func: (val: T) => void,
	pointer?: () => void
) => {
	let old = val;
	if (val instanceof Pointer) {
		pointer?.();
		val
			.constrain(constrain)
			._listen((val) => old !== val && (func(val), (old = val)));
	}
	func(unwrapValue(val));
};
