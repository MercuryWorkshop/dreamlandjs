import { hydrate } from "dreamland/ssr/client";
import { routerData } from "dreamland/router";
import App from "./main";

hydrate(
	App,
	document.querySelector("#app")!,
	document.head,
	document.querySelector("[dlssr-d]")!,
	routerData()
);
// document.querySelector("#app")!.replaceWith(App());
