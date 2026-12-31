import { render } from "dreamland/ssr/server";
import { jsx } from "dreamland/jsx-runtime";
import { App } from "./app";

export default (url: string) => render(() => jsx(App, { url }));
