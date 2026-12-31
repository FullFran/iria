// Pi's tool_search only ranks tools that are not declared yet, and does not say
// when the wanted one already is: "No matching tools found" then reads as "this
// cannot be done". This names the declared MCP tools that share a word with the
// query. Nothing is loaded and nothing becomes allowed.
const MAX_LISTED = 8;
const MIN_WORD = 3;

const wordsOf = (text) =>
	new Set(
		String(text)
			.normalize("NFD")
			.replace(/\p{M}/gu, "")
			.toLowerCase()
			.split(/[^a-z0-9]+/)
			.filter((word) => word.length >= MIN_WORD && word !== "mcp"),
	);

function matching(query, names) {
	const wanted = wordsOf(query);
	return names
		.map((name) => ({ name, score: [...wordsOf(name)].filter((word) => wanted.has(word)).length }))
		.filter((match) => match.score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, MAX_LISTED)
		.map((match) => match.name);
}

export default function toolHint(pi) {
	pi.on("tool_result", (event) => {
		if (event.toolName !== "tool_search" || event.isError || typeof event.input?.query !== "string") return undefined;
		const loaded = new Set(Array.isArray(event.details?.loaded) ? event.details.loaded : []);
		const declared = pi.getActiveTools().filter((name) => name.startsWith("mcp__") && !loaded.has(name));
		const names = matching(event.input.query, declared);
		if (names.length === 0) return undefined;
		const text = `You already have these tools, call them directly without searching:\n${names.map((name) => `- ${name}`).join("\n")}`;
		return { content: [...(event.content ?? []), { type: "text", text }] };
	});
}
