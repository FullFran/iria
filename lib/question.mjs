// A `question` tool: the model asks with choices and waits, instead of ending its
// turn with a question in prose. It fails closed: no terminal, a dismissal or a
// timeout give no answer, never a default one.
const TYPED = "Type another answer";
const DONE = "Done";
const TIMEOUT_MS = 5 * 60_000;

const PARAMETERS = {
	type: "object",
	properties: {
		questions: {
			type: "array",
			minItems: 1,
			items: {
				type: "object",
				properties: {
					question: { type: "string", description: "Complete question" },
					options: {
						type: "array",
						description: "Choices, the recommended one first. Leave out for a free answer.",
						items: {
							type: "object",
							properties: { label: { type: "string" }, description: { type: "string" } },
							required: ["label"],
						},
					},
					multiple: { type: "boolean", description: "Allow several choices" },
				},
				required: ["question"],
			},
		},
	},
	required: ["questions"],
};

const DESCRIPTION =
	"Ask the person and wait for the answer. Use it only when a missing fact cannot be found with your tools and changes the result, or before something that cannot be undone or that reaches other people. Look for the fact first; with a reasonable option, choose it and say so.";

const failure = (code, message) => Object.assign(new Error(message), { code });

async function answer(item, ui, opts) {
	const given = (value) => {
		if (!value) throw failure("dismissed", "The question was not answered. Do not assume an answer.");
		return value;
	};
	const options = item.options ?? [];
	if (options.length === 0) return [given(await ui.input(item.question, undefined, opts))];
	const labels = new Map(options.map((o) => [o.description ? `${o.label}: ${o.description}` : o.label, o.label]));
	const chosen = [];
	for (;;) {
		const rows = [...labels].filter(([, label]) => !chosen.includes(label)).map(([row]) => row);
		const picked = given(await ui.select(item.question, [...rows, TYPED, ...(chosen.length > 0 ? [DONE] : [])], opts));
		if (picked === DONE) return chosen;
		chosen.push(picked === TYPED ? given(await ui.input(item.question, undefined, opts)) : labels.get(picked));
		if (!item.multiple) return chosen;
	}
}

export default function question(pi, { timeoutMs = TIMEOUT_MS } = {}) {
	pi.registerTool({
		name: "question",
		label: "Question",
		description: DESCRIPTION,
		parameters: PARAMETERS,
		executionMode: "sequential",
		annotations: { readOnlyHint: true },
		async execute(_toolCallId, { questions }, signal, _onUpdate, ctx) {
			if (!ctx.hasUI) throw failure("no_ui", "Nobody can answer in this run. Say what is missing in your reply instead.");
			const answers = [];
			for (const item of questions) answers.push(await answer(item, ctx.ui, { signal, timeout: timeoutMs }));
			const text = questions.map((item, i) => `"${item.question}"="${answers[i].join(", ")}"`).join(", ");
			return { content: [{ type: "text", text: `The person answered: ${text}.` }], details: { answers } };
		},
	});
}
