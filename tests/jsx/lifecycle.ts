import { check } from "../harness.ts";
import { jsx } from "../../dist/core.js";
import { clientTest } from "./harness.ts";

// the client-only half of the lifecycle; tests/ssr/lifecycle.ts covers hydration

clientTest("mount-without-load-is-synchronous", () => {
	let rootAtMount: any;
	let App = function (this: any) {
		this.cx.mount = () => {
			rootAtMount = this.root;
		};
		return jsx("main", {});
	};

	let root = jsx(App, {});
	check("mount already ran, with root set").assertEq(rootAtMount, root);
});

clientTest("load-applies-before-mount", async () => {
	let calls: string[] = [];
	let App = function (this: any) {
		this.text = "default";
		this.cx.load = async () => {
			calls.push("load " + this.text);
			return { text: "loaded" };
		};
		this.cx.mount = () => void calls.push("mount " + this.text);
		return jsx("main", { children: use(this.text) });
	};

	let root = jsx(App, {});
	check("load starts synchronously, mount waits").assertDeepEq(calls, [
		"load default",
	]);
	check("dom shows the default meanwhile").assertEq(
		root.textContent,
		"default"
	);

	await new Promise((r) => setTimeout(r, 0));
	check("mount saw the patch").assertDeepEq(calls, [
		"load default",
		"mount loaded",
	]);
	check("dom updated").assertEq(root.textContent, "loaded");
});
