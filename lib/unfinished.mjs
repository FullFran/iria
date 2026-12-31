// A tool call cut by a crash or a closed terminal has no result, and Pi tells the
// model "No result provided" as an error: a message that had gone out then reads
// as a failure and is sent again. One session entry is written before a call that
// may change something runs (ids and tool name only, never shown to the model);
// each request to the model completes the calls left without a result from those
// entries. The stored conversation is not changed.
import { isReadOnlyTool } from "./read-only.mjs";

export const ENTRY = "iria-call";

const STARTED =
	"Interrupted: this call had started and its result was lost. This is not a failure: it may have done its work (sent, saved or changed something). Do not repeat it before checking with a tool that only reads, and do not say that it did or did not happen without that check. If it cannot be checked, say so and let the person decide.";
const UNKNOWN =
	"Interrupted: this call returned no result. If it only reads, call it again. If it changes something it may have done its work: check first with a tool that only reads.";
const NO_ANSWER =
	"This is not a failure either way: the call was sent and no answer came back, so it may have done its work, or still be doing it. Check with a tool that only reads before repeating it.";

// Pi's MCP client errors (pi-mcp protocol/jsonrpc.js).
const LOST_ANSWER = /MCP request (timed out|aborted)|MCP connection closed/;

const textOf = (content) => (Array.isArray(content) ? content : []).map((part) => part?.text ?? "").join("\n");

function complete(messages, entries) {
	const answered = new Set(messages.filter((m) => m.role === "toolResult").map((m) => m.toolCallId));
	const openCalls = (m) =>
		m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted" && Array.isArray(m.content)
			? m.content.filter((part) => part.type === "toolCall" && !answered.has(part.id))
			: [];
	if (!messages.some((m) => openCalls(m).length > 0)) return undefined;

	// A call another tool made (a codemode script's) counts for the outer call.
	const started = new Map();
	for (const entry of entries()) {
		if (entry.type !== "custom" || entry.customType !== ENTRY) continue;
		const { id, parent, tool } = entry.data ?? {};
		const inner = started.get(parent ?? id) ?? new Set();
		if (parent) inner.add(tool);
		started.set(parent ?? id, inner);
	}

	const out = [];
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i];
		out.push(message);
		const open = openCalls(message);
		if (open.length === 0) continue;
		while (messages[i + 1]?.role === "toolResult") out.push(messages[++i]);
		for (const call of open) {
			const inner = [...(started.get(call.id) ?? [])];
			const state = started.has(call.id) ? "started" : "unknown";
			let text = state === "started" ? STARTED : UNKNOWN;
			if (inner.length > 0) text += ` It had called: ${inner.join(", ")}.`;
			out.push({
				role: "toolResult",
				toolCallId: call.id,
				toolName: call.name,
				content: [{ type: "text", text }],
				details: { state, inner },
				isError: true,
				timestamp: message.timestamp,
			});
		}
	}
	return out;
}

export default function unfinished(pi) {
	const running = new Set();
	pi.on("tool_call", (event) => {
		if (isReadOnlyTool(pi, event.toolName)) return;
		running.add(event.toolCallId);
		const parent = event.parentToolCallId ? { parent: event.parentToolCallId } : {};
		pi.appendEntry(ENTRY, { id: event.toolCallId, ...parent, tool: event.toolName });
	});
	pi.on("context", (event, ctx) => {
		const messages = complete(event.messages, () => ctx.sessionManager.getBranch());
		return messages ? { messages } : undefined;
	});
	pi.on("tool_result", (event) => {
		const changes = running.delete(event.toolCallId);
		if (!changes || !event.isError || !LOST_ANSWER.test(textOf(event.content))) return undefined;
		return { content: [...event.content, { type: "text", text: NO_ANSWER }] };
	});
}
