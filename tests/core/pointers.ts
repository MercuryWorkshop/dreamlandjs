import { test, check, checkAlive, checkFreed } from "../harness.ts";

import {
	createState,
	isStateful,
	stateListen,
	stateProxy,
	NO_CHANGE,
} from "../../dist/core.js";

// Behavioral coverage for the reactive features the consumer apps (browser.js,
// m3-dreamland) exercise but the suite did not previously test: multi-arg/zip use,
// usestr template pointers, .map/.mapEach, two-way .map + NO_CHANGE, and/or/not
// combinators, .value writes, and the stateListen/stateProxy/isStateful surface.

test("zip/multi-arg", () => {
	let state = createState({ a: 1, b: "x", c: true });
	let zipped = use(state.a, state.b, state.c);
	check("zip initial value shape").assertDeepEq(zipped.value, [1, "x", true]);

	let listen = check(
		"zip listener fires with the full tuple on any change"
	).expectCalls(3);
	let expected: any[] = [1, "x", true];
	zipped.listen((v) => listen.assertDeepEq(v, expected));

	expected = [2, "x", true];
	state.a = 2;
	expected = [2, "y", true];
	state.b = "y";
	expected = [2, "y", false];
	state.c = false;
});

test("zip/explicit", () => {
	let state = createState({ a: 1, b: 2 });
	let z = use(state.a).zip(use(state.b));
	check("explicit .zip() value").assertDeepEq(z.value, [1, 2]);

	let listen = check("explicit zip reacts to either source").expectCalls(2);
	let expected: any[] = [1, 2];
	z.listen((v) => listen.assertDeepEq(v, expected));
	expected = [9, 2];
	state.a = 9;
	expected = [9, 8];
	state.b = 8;
});

test("usestr", () => {
	let state = createState({ name: "world", n: 1 });
	let str = use`hello ${state.name} #${state.n}`;
	check("usestr initial value").assertEq(str.value, "hello world #1");

	let listen = check(
		"usestr recomputes when any interpolated pointer changes"
	).expectCalls(2);
	let expected = "hello world #1";
	str.listen(() => listen.assertEq(str.value, expected));

	expected = "hello dl #1";
	state.name = "dl";
	expected = "hello dl #2";
	state.n = 2;
});

test("map/single", () => {
	let state = createState({ n: 2 });
	let mapped = use(state.n).map((x) => x * x);
	check("map initial value").assertEq(mapped.value, 4);

	let listen = check("map recomputes on source change").expectCalls(2);
	let expected = 4;
	mapped.listen((v) => listen.assertEq(v, expected));
	expected = 9;
	state.n = 3;
	expected = 16;
	state.n = 4;
});

test("map/two-way", () => {
	let state = createState({ celsius: 0 });
	let f = use(state.celsius).map(
		(c) => (c * 9) / 5 + 32,
		(fVal) => ((fVal - 32) * 5) / 9
	);
	check("forward map").assertEq(f.value, 32);

	f.value = 212; // reverse runs and writes through to the source
	check("reverse map writes through to source").assertEq(state.celsius, 100);
	check("forward reflects the new source value").assertEq(f.value, 212);
});

test("map/two-way/no-change", () => {
	let state = createState({ x: 5 });
	let clamped = use(state.x).map(
		(x) => x,
		(v) => (v < 0 ? NO_CHANGE : v)
	);

	clamped.value = 10;
	check("valid reverse propagates").assertEq(state.x, 10);

	clamped.value = -1; // reverse returns NO_CHANGE -> propagation blocked
	check("NO_CHANGE blocks reverse propagation").assertEq(state.x, 10);
});

test("combinators/and-or-not", () => {
	let truthy = createState({ on: true, label: "hi" });
	let falsy = createState({ on: false });

	check("and with a value (truthy)").assertEq(
		use(truthy.on).and("Y").value,
		"Y"
	);
	check("and with a function (truthy)").assertEq(
		use(truthy.label).and((s) => s.toUpperCase()).value,
		"HI"
	);
	check("and short-circuits on falsy").assertEq(
		use(falsy.on).and("Y").value,
		false
	);
	check("or returns fallback on falsy").assertEq(
		use(falsy.on).or("fallback").value,
		"fallback"
	);
	check("or passes through truthy").assertEq(
		use(truthy.on).or("fallback").value,
		true
	);
	check("not inverts").assertEq(use(truthy.on).not().value, false);

	let listen = check("and-combined pointer reacts to source").once();
	let p = use(truthy.on).and("ON");
	let expected: any = "ON";
	p.listen((v) => listen.assertEq(v, expected));
	expected = false;
	truthy.on = false;
});

test("mapEach", () => {
	let state = createState({ items: [1, 2, 3] });
	let doubled = use(state.items).mapEach((x) => x * 2);
	check("mapEach initial value").assertDeepEq(doubled.value, [2, 4, 6]);

	let listen = check("mapEach reacts to array replacement").once();
	let expected: number[] = [2, 4, 6];
	doubled.listen((v) => listen.assertDeepEq(v, expected));
	expected = [20, 40];
	state.items = [10, 20];
});

test("mapEach/reuse", () => {
	let [a, b, c] = [{ n: "a" }, { n: "b" }, { n: "c" }];
	let state = createState({ items: [a, b] });
	let calls: string[] = [];
	let mapped = use(state.items).mapEach((x) => (calls.push(x.n), { of: x }));

	let latest = mapped.value;
	mapped.listen((v) => (latest = v));
	let [ma, mb] = latest;
	check("maps every initial item").assertDeepEq(calls, ["a", "b"]);

	// more than one update, a cache that is only valid once would pass with one
	state.items = [a, b];
	state.items = [a, b, c];
	check("only the new item is mapped").assertDeepEq(calls, ["a", "b", "c"]);
	check("first result reused").assertEq(latest[0], ma);
	check("second result reused").assertEq(latest[1], mb);

	let mc = latest[2];
	state.items = [c, a, b];
	check("reordering maps nothing").assertEq(calls.length, 3);
	check("results follow their items").assertEq(
		latest[0] === mc && latest[1] === ma && latest[2] === mb,
		true
	);
});

test("mapEach/reuse-undefined", () => {
	let state = createState({ items: [1] });
	let calls = 0;
	let mapped = use(state.items).mapEach(() => void calls++);
	mapped.listen(() => {});

	state.items = [1];
	state.items = [1];
	check("undefined results are cached too").assertEq(calls, 1);
});

test("mapEach/evict", () => {
	let state = createState({ items: ["a", "b"] });
	let calls: string[] = [];
	let mapped = use(state.items).mapEach((x) => (calls.push(x), { x }));

	let latest = mapped.value;
	mapped.listen((v) => (latest = v));
	let old = latest[1];

	state.items = ["a"];
	state.items = ["a", "b"];
	check("removed item is mapped again").assertDeepEq(calls, ["a", "b", "b"]);
	check("re-added item gets a new result").assertEq(latest[1] !== old, true);
});

// outlives the test, so the pointer's cache is still live when GC checks run
let held: any;
test("mapEach/evict-gc", () => {
	let state = createState({
		items: [{ n: 1 }, checkFreed("removed item", { n: 2 })],
	});
	let mapped = use(state.items).mapEach((x) =>
		x.n === 1
			? checkAlive("kept result", { x })
			: checkFreed("removed result", { x })
	);
	mapped.listen(() => {});
	held = [state, mapped];

	check("initial length").assertEq(mapped.value.length, 2);
	state.items = [state.items[0]];
});

test("mapEach/duplicates", () => {
	let state = createState({ items: ["a", "a"] });
	let mapped = use(state.items).mapEach((x) => ({ x }));

	let latest = mapped.value;
	mapped.listen((v) => (latest = v));
	let first = latest[0];
	check("repeated items get separate results").assertEq(
		latest[0] !== latest[1],
		true
	);

	state.items = ["a", "a", "a"];
	check("still separate after an update").assertEq(new Set(latest).size, 3);
	check("first occurrence reused").assertEq(latest[0], first);
});

test("value-set", () => {
	let state = createState({ a: 1, nested: createState({ b: 2 }) });

	let pa = use(state.a);
	pa.value = 5;
	check("setting a regular pointer writes through the path").assertEq(
		state.a,
		5
	);

	let pb = use(state.nested.b);
	pb.value = 20;
	check("setting a nested pointer writes through the path").assertEq(
		state.nested.b,
		20
	);

	let listen = check(
		"setting a pointer notifies the source's observers"
	).once();
	let obs = use(state.a);
	obs.listen((v) => listen.assertEq(v, 9));
	use(state.a).value = 9;
});

test("state-api/stateListen", () => {
	let state = createState({ a: 1, b: "x" });
	let listen = check("stateListen fires with (newValue, prop)").expectCalls(2);
	let expected: [any, any] = [2, "a"];
	stateListen(state, (newValue, prop) =>
		listen.assertDeepEq([newValue, prop], expected)
	);

	expected = [2, "a"];
	state.a = 2;
	expected = ["y", "b"];
	state.b = "y";
});

test("state-api/stateProxy", () => {
	let src = createState({ a: 10 });
	let dst = createState({ b: 0 });
	stateProxy(dst, "b", use(src.a));
	check("stateProxy initial read reflects the source").assertEq(dst.b, 10);

	let listen = check("proxied prop notifies the dest state's listeners").once();
	stateListen(dst, (v, prop) => {
		if (prop === "b") listen.assertEq(v, 42);
	});
	src.a = 42;
	check("proxied prop reflects the source update").assertEq(dst.b, 42);
});

test("state-api/isStateful", () => {
	let state = createState({ a: 1 });
	check("isStateful is true for a state").assertEq(isStateful(state), true);
	check("isStateful is false for a plain object").assertEq(
		isStateful({ a: 1 }),
		false
	);
	check("isStateful is false for a primitive").assertEq(
		isStateful(5 as any),
		false
	);
});

test("listener-added-during-dispatch", () => {
	// A pointer registered on (state, prop) from inside a listener that fires for
	// that same (state, prop) must survive the dispatch and react to later changes.
	// Regresses a linked-list clobber: the head was reassigned after dispatch,
	// discarding any node prepended while dispatching.
	let state = createState({ a: 1 });
	let keep: any[] = [];

	let added = check(
		"pointer added mid-dispatch reacts to the next change"
	).once();

	let p1 = use(state.a);
	keep.push(p1);
	let createdOnce = false;
	p1.listen(() => {
		if (createdOnce) return;
		createdOnce = true;
		let p2 = use(state.a);
		keep.push(p2);
		p2.listen((v) => added.assertEq(v, 20));
	});

	state.a = 10; // p1 fires -> registers p2 on state."a" mid-dispatch
	state.a = 20; // p2 must fire here
});

test("dynamic-key", () => {
	// a pointer used as a path step: the step's listener has to move to the new
	// prop when the key pointer changes. _recalculate used to compare the key
	// against itself (both reads happen after the key already changed), so the
	// listener stayed registered under the old key forever.
	let inner = createState({ a: 1, b: 2 });
	let state = createState({ obj: inner, key: "a" as "a" | "b" });

	let key = use(state.key);
	let p = use(state.obj[key]);
	check("initial value").assertEq(p.value, 1);

	let listen = check(
		"reacts to the key change, then to the new key"
	).expectCalls(2);
	let expected = 2;
	p.listen((v) => listen.assertEq(v, expected));

	state.key = "b";
	check("value after key change").assertEq(p.value, 2);

	expected = 20;
	inner.b = 20;

	let stale = 0;
	p.listen(() => stale++);
	inner.a = 99; // the old key must no longer be listened to
	check("old key no longer fires").assertEq(stale, 0);
});

test("falsy-intermediate", () => {
	// a falsy (but present) intermediate value used to fall back to the root
	// state, registering the next step's listener on the root under its own prop
	let state = createState({ a: 0 as any, b: "unrelated" });
	let p = use(state.a.b);
	check("falsy intermediate value").assertEq(p.value, undefined);

	let listen = check("only the real dependency fires").once();
	p.listen((v) => listen.assertEq(v, 5));

	state.b = "still unrelated";
	state.a = { b: 5 };
});

test("stateful-prototype", () => {
	// the StatefulClass pattern from browser.js: createState over an object whose
	// methods live on the prototype, accessed through the proxy.
	let proto = {
		greet(this: { name: string }) {
			return "hi " + this.name;
		},
	};
	let obj: any = Object.create(proto);
	obj.name = "a";
	let state = createState(obj);

	check("prototype method works through the proxy").assertEq(
		state.greet(),
		"hi a"
	);

	let listen = check("prototype-based state is reactive").once();
	let obs = use(state.name);
	obs.listen((v) => listen.assertEq(v, "b"));
	state.name = "b";

	check("method reflects the updated state").assertEq(state.greet(), "hi b");
});
