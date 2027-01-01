import { MAP } from "../consts";
import {
	initializeStep,
	InitializingPointer,
	Pointer,
	usestrPtr,
} from "./pointers";

// epheremal strong reference allowing pointers to be recorded and then looked up later
export type UseTrapElement = Pointer<any> | InitializingPointer;
export type UseTrapMap = Map<symbol, UseTrapElement>;
export let useTrapMap: UseTrapMap = MAP();

export let useTrap = false;

let initializeSteps = (map: UseTrapMap, ...steps: any) => {
	let prims = steps.map((x: any) => [x, x[Symbol.toPrimitive]()]);
	useTrap = false;
	useTrapMap = MAP();
	return prims.map(([a, b]: any) => {
		let initialized = initializeStep(map, b);
		return initialized instanceof Pointer ? initialized : a;
	});
};

let useImpl = (
	magicPtr: { [Symbol.toPrimitive]: () => symbol } | TemplateStringsArray,
	...params: any[]
) => {
	let map = useTrapMap;

	usestr: {
		if (magicPtr instanceof Array && "raw" in magicPtr)
			return usestrPtr(magicPtr, initializeSteps(map, ...params));
	}

	let [init, ...rest] = initializeSteps(map, magicPtr, ...params);

	return params.length ? init.zip(...rest) : init;
};

export let defineUse = () => {
	Object.defineProperty(globalThis, "use", {
		get() {
			useTrap = true;
			return useImpl;
		},
		configurable: true,
	});
};

declare global {
	function use<T>(stateful: T): Pointer<T>;
	function use<T extends any[]>(...statefuls: T): Pointer<T>;
	/* USESTR.START */
	function use(
		template: TemplateStringsArray,
		...params: any[]
	): Pointer<string>;
	/* USESTR.END */
}
