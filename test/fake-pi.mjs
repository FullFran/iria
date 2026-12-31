// The part of Pi's extension API these tests drive: handlers run in registration
// order and see the same event object, as Pi does.
export function fakePi({ tools = [], active = [] } = {}) {
	const handlers = new Map();
	const registered = [];
	const entries = [];
	return {
		entries,
		registered,
		on(name, handler) {
			handlers.set(name, [...(handlers.get(name) ?? []), handler]);
		},
		registerTool: (tool) => registered.push(tool),
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		getAllTools: () => tools,
		getActiveTools: () => active,
		async emit(name, event, ctx) {
			let result;
			for (const handler of handlers.get(name) ?? []) result = (await handler(event, ctx)) ?? result;
			return result;
		},
	};
}
