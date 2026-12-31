// Whether a tool call cannot change anything: Pi's reading tools, or a tool that
// declares `readOnlyHint` (MCP annotations included). Anything else may change
// something.
const READING = new Set(["read", "grep", "find", "ls", "tool_search"]);

export function isReadOnlyTool(pi, name) {
	if (READING.has(name)) return true;
	return pi.getAllTools().find((tool) => tool.name === name)?.annotations?.readOnlyHint === true;
}
