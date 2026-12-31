import type { ESTree, Plugin } from "vite";
import { parseSync } from "vite";
import MagicString from "magic-string";
import { analyze } from "eslint-scope";
import type { Variable } from "eslint-scope";

type Range = [start: number, end: number];
interface AstNode {
	type: string;
	start: number;
	end: number;
	[key: string]: any;
}

/// something at module scope that gets removed as a whole
interface Unit {
	range: Range;
	variables: Variable[];
}

let isMember = (node: AstNode, name: string) =>
	node.type === "MemberExpression" &&
	!node.computed &&
	node.property.name === name;

let isLoadAssignment = (node: AstNode) =>
	node.type === "AssignmentExpression" &&
	node.operator === "=" &&
	isMember(node.left, "load") &&
	// a bare `cx.load` has to be left alone: hydrate() assigns that to replay loads
	isMember(node.left.object, "cx");

let findLoads = (node: any, out: Range[]) => {
	if (!node || typeof node !== "object") return;
	if (isLoadAssignment(node)) {
		out.push([node.right.start, node.right.end]);
		return;
	}
	for (let key in node) findLoads(node[key], out);
};

let within = (pos: number, [start, end]: Range) => pos >= start && pos < end;

interface Declaration {
	node:
		| ESTree.ImportDeclaration
		| ESTree.VariableDeclaration
		| ESTree.Function
		| ESTree.Class;
	units: Unit[];
}

/// removes `cx.load` functions from client code, along with any imports and top
/// level declarations that were only used by them
export let stripLoad = (): Plugin => ({
	name: "dreamland/vite/strip-load",
	// typescript, jsx, mdx and import.meta.glob have been compiled away by then, but
	// vite hasn't followed the imports yet
	enforce: "post",
	applyToEnvironment: (env) => env.config.consumer === "client",
	transform(code, id) {
		if (!code.includes("cx") || !/\.\s*load\b/.test(code)) return;

		let { program, errors } = parseSync(id, code, {
			lang: "js",
			sourceType: "module",
			range: true,
			preserveParens: false,
		});
		// passing it through could leak server code
		if (errors.length)
			this.error(`could not strip cx.load: ${errors[0].message}`);

		let loads: Range[] = [];
		findLoads(program, loads);
		if (!loads.length) return;

		let scopes = analyze(program as any, {
			ecmaVersion: 2022,
			sourceType: "module",
		});
		let toUnit = (node: ESTree.Node): Unit => ({
			range: [node.start, node.end],
			variables: scopes.getDeclaredVariables(node as any),
		});
		// exported declarations are wrapped in an export node, so they never end up here
		let declarations = program.body.flatMap((node): Declaration[] => {
			if (node.type === "ImportDeclaration")
				return [{ node, units: node.specifiers.map(toUnit) }];
			if (node.type === "VariableDeclaration")
				return [{ node, units: node.declarations.map(toUnit) }];
			if (
				node.type === "FunctionDeclaration" ||
				node.type === "ClassDeclaration"
			)
				return [{ node, units: [toUnit(node)] }];
			return [];
		});

		let removed = [...loads];
		let dead = new Set<Unit>();
		let isDead = ({ range, variables }: Unit) => {
			let uses = variables
				.flatMap((x) => x.references)
				.map((x) => (x.identifier as any as AstNode).start)
				.filter((pos) => !within(pos, range));
			return (
				// anything that was already unused is not ours to remove
				uses.length > 0 &&
				variables.every((x) => x.defs.length === 1) &&
				uses.every((pos) => removed.some((x) => within(pos, x)))
			);
		};
		let changed = true;
		while (changed) {
			changed = false;
			for (let { units } of declarations) {
				for (let unit of units) {
					if (dead.has(unit) || !isDead(unit)) continue;
					dead.add(unit);
					removed.push(unit.range);
					changed = true;
				}
			}
		}

		let s = new MagicString(code);
		for (let [start, end] of loads) {
			if (![...dead].some((x) => within(start, x.range)))
				s.overwrite(start, end, "void 0");
		}
		for (let { node, units } of declarations) {
			let alive = units.filter((x) => !dead.has(x));
			if (alive.length === units.length) continue;

			if (!alive.length) {
				s.remove(node.start, node.end);
			} else if (node.type === "ImportDeclaration") {
				let names = node.specifiers.filter((_, i) => !dead.has(units[i]));
				let text = (x: ESTree.Node) => code.slice(x.start, x.end);
				let named = names.filter((x) => x.type === "ImportSpecifier");
				let clause = names
					.filter((x) => x.type !== "ImportSpecifier")
					.map(text);
				if (named.length) clause.push(`{ ${named.map(text).join(", ")} }`);

				s.overwrite(
					node.start,
					node.source.start,
					`import ${clause.join(", ")} from `
				);
			} else {
				// take the comma after a dead declarator, or the one before it at the end
				let last = alive[alive.length - 1].range[1];
				units.forEach((unit, i) => {
					if (!dead.has(unit)) return;
					let [start, end] = unit.range;
					if (start < last) s.remove(start, units[i + 1].range[0]);
					else s.remove(last, end);
				});
			}
		}

		return { code: s.toString(), map: s.generateMap({ hires: true }) };
	},
});
