// custom css rewriter v2 - opus 5.6

// added to every component's root, determines start of scoped css scope
export let CSS_COMPONENT = "dlc";

// everything a selector can hold that matters here, in order: an escape, a string,
// a pseudo (with its opening paren), a run of separators, any other single char.
// the trailing empty match closes off the last compound
//
// the string body excludes a bare backslash so there is only one way to match an
// escape -- otherwise an unterminated string backtracks exponentially
let TOKEN =
	/\\([\da-f]{1,6}\s?|.)|(["'])(\\.|[^\\])*?\2|::?[-\w\P{ASCII}]+\(?|[\s>+~,]+|.|$/gisu;

// rewrites `sel` so that every compound selector in it also has to match `[tag]`.
//
// `:where()` contributes no specificity, so with `[tag]` on every element of the
// component this is an identity transform: same elements matched, same cascade.
// scoping every compound rather than only the subject is what keeps a selector
// from reaching through a child component's subtree.
//
// the ident is an attribute rather than a class so it shares no namespace with
// user-controlled `class` bindings, which would otherwise clobber it
export let rewriteSelector = (sel: string, tag: string): string => {
	// enclosing brackets: [verbatim, state to resume with, was it :global()]
	let stack: [any?, number?, any?][] = [];
	// whether we are inside something that must not be scoped: an attribute, a
	// :global(), or the argument of a pseudo-class that is not a selector list.
	// scoping :nth-child(2n+1) or :lang(en) produces a selector the browser rejects,
	// and that drops the whole rule
	//
	// :host()/:host-context() count as the latter on purpose: components render into
	// the light dom, so a :host() rule never applies either way. so does the `of S`
	// of :nth-child(An+B of S) -- leaving S unscoped only shifts which siblings get
	// counted, never which elements can match
	let verbatim: any;
	// the current compound: 0 is empty, 1 needs scoping, 2 is done. nothing may
	// follow a pseudo-element, so the scope goes in front of the first one and the
	// compound is done from there on. :global() opts its compound out the same way
	let state: number | undefined = 0;
	let global: any;

	return sel.replace(TOKEN, (token) => {
		let name = token.toLowerCase();
		// these four predate `::` and still accept a single colon
		let pseudoEl = /^:(:|(before|after|first-l\w+)$)/.test(name);
		let ends = /^([\s>+~,)\]]|$)/.test(name);
		let scope =
			!verbatim && (ends ? state == 1 : pseudoEl && state != 2)
				? `:where([${tag}])`
				: "";

		if (name == ")" || name == "]") {
			[verbatim, state, global] = stack.pop() || [];
			return scope + (global ? "" : token);
		}
		if (ends) {
			state = 0;
			// the run collapses to its combinator: `  >  ` is one child combinator,
			// and whitespace around a `,` is not a descendant combinator
			return scope + (verbatim ? token : token.trim() || (token && " "));
		}

		state = pseudoEl ? 2 : state || 1;
		if (name == "[" || /^:.*\($/.test(name)) {
			global = name == ":global(";
			stack.push([verbatim, global ? 2 : state, global]);
			verbatim ||= !/^:(is|where|not|has)\(/.test(name);
			state = 0;
			if (global) return "";
		}
		return scope + (name == ":scope" ? `[${tag}][${CSS_COMPONENT}]` : token);
	});
};

// scopes every selector in a stylesheet, leaving everything else as written.
//
// this works on the source text rather than the browser's cssom because cssom does
// not round-trip: `border: 1px solid var(--x); border-bottom: 0` serializes to
// longhands with empty values, which do not parse back
export let rewriteCss = (css: string, tag: string): string =>
	css
		// strings are matched only so that a comment opener inside one is skipped
		.replace(/(["'])(\\.|[^\\])*?\1|\/\*.*?\*\//gs, (x) =>
			x[0] == "/" ? "" : x
		)
		// a chunk of text and whatever ends it. one ending in `{` is a selector,
		// unless it is an at-rule, a custom property or a keyframe
		.replace(
			/((?:\\.|(["'])(?:\\.|[^\\])*?\2|[^{};"'\\])*)([{};]|$)/gs,
			(chunk, text, _quote, end) =>
				end == "{" && !/^\s*(@|--)|(\d%|^\s*(from|to))\s*(,|$)/i.test(text)
					? rewriteSelector(text, tag) + end
					: chunk
		);
