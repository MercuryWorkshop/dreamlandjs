import { test, check } from "../harness.ts";
import { createState } from "../../dist/core.js";

// resolve/reject by hand rather than by timer, so the order runs settle in is
// chosen by the test
let deferred = () => {
	let runs: {
		arg: any;
		resolve: (val: any) => void;
		reject: (err: any) => void;
	}[] = [];
	let func = (arg: any) =>
		new Promise<any>((resolve, reject) => runs.push({ arg, resolve, reject }));
	return { runs, func };
};
let settle = () => new Promise<void>((r) => setTimeout(r, 0));

test("mapAsync/settles", async () => {
	let state = createState({ n: 1 });
	let { runs, func } = deferred();
	let res = use(state.n).mapAsync(func);

	check("runs immediately with the current value").assertDeepEq(
		runs.map((x) => x.arg),
		[1]
	);
	check("no value yet").assertEq(res.value, undefined);
	check("pending").assertEq(res.pending.value, true);
	check("no error").assertEq(res.error.value, undefined);

	runs[0].resolve("one");
	await settle();
	check("resolved value").assertEq(res.value, "one");
	check("no longer pending").assertEq(res.pending.value, false);
	check("still no error").assertEq(res.error.value, undefined);
});

test("mapAsync/reruns", async () => {
	let state = createState({ n: 1 });
	let { runs, func } = deferred();
	let res = use(state.n).mapAsync(func);
	runs[0].resolve("one");
	await settle();

	state.n = 2;
	check("ran again with the new value").assertDeepEq(
		runs.map((x) => x.arg),
		[1, 2]
	);
	check("pending again").assertEq(res.pending.value, true);
	check("keeps the last value meanwhile").assertEq(res.value, "one");

	runs[1].resolve("two");
	await settle();
	check("new value").assertEq(res.value, "two");
	check("settled again").assertEq(res.pending.value, false);
});

test("mapAsync/stale-result", async () => {
	let state = createState({ n: 1 });
	let { runs, func } = deferred();
	let res = use(state.n).mapAsync(func);
	let listen = check("listener only sees the latest run").once();
	res.listen((x) => listen.assertEq(x, "two"));

	state.n = 2;
	runs[1].resolve("two");
	await settle();
	runs[0].resolve("one");
	await settle();

	check("stale result dropped").assertEq(res.value, "two");
	check("not pending").assertEq(res.pending.value, false);
});

test("mapAsync/stale-while-pending", async () => {
	let state = createState({ n: 1 });
	let { runs, func } = deferred();
	let res = use(state.n).mapAsync(func);

	state.n = 2;
	runs[0].resolve("one");
	await settle();
	check("stale result dropped").assertEq(res.value, undefined);
	check("still waiting for the latest run").assertEq(res.pending.value, true);
});

test("mapAsync/stale-rejection", async () => {
	let state = createState({ n: 1 });
	let { runs, func } = deferred();
	let res = use(state.n).mapAsync(func);

	state.n = 2;
	runs[1].resolve("two");
	await settle();
	runs[0].reject("stale");
	await settle();

	check("stale rejection dropped").assertEq(res.error.value, undefined);
	check("value untouched").assertEq(res.value, "two");
});

test("mapAsync/error", async () => {
	let state = createState({ n: 1 });
	let { runs, func } = deferred();
	let res = use(state.n).mapAsync(func);
	runs[0].resolve("one");
	await settle();

	state.n = 2;
	runs[1].reject("broken");
	await settle();
	check("error is exposed").assertEq(res.error.value, "broken");
	check("not pending").assertEq(res.pending.value, false);
	check("last value is kept").assertEq(res.value, "one");

	state.n = 3;
	runs[2].resolve("three");
	await settle();
	check("success clears the error").assertEq(res.error.value, undefined);
	check("new value").assertEq(res.value, "three");
});
