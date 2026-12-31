import { FC } from "dreamland/core";
import { Route, Router } from "dreamland/router";
import { secret } from "./db";

let query = (path: string) => `load ran on ${path} with ${secret}`;

function Page(this: FC<{ url: string }, { text: string }>) {
	this.text = "default";
	this.cx.load = async () => ({ text: query(this.url) });
	return <main title="rendered title">{use(this.text)}</main>;
}

function Broken(this: FC<{}, { text: string }>) {
	this.text = "default";
	this.cx.load = async () => {
		throw new Error("db is down");
	};
	return <main>{use(this.text)}</main>;
}

export function App(this: FC<{ url: string }>) {
	if (this.url === "/throws") throw new Error("broken app");
	return (
		<div id="app">
			<Router location={[this.url, "http://x"]}>
				<Route show={async () => <Page url={this.url} />} />
				<Route path="a" show={async () => <Page url={this.url} />} />
				<Route path="broken" show={async () => <Broken />} />
			</Router>
		</div>
	);
}
