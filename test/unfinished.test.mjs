import assert from "node:assert/strict";
import { test } from "node:test";
import unfinished, { ENTRY } from "../lib/unfinished.mjs";
import { fakePi } from "./fake-pi.mjs";

const tools = [
	{ name: "mcp__mail__search", annotations: { readOnlyHint: true } },
	{ name: "mcp__mail__send", annotations: {} },
];
const setup = () => {
	const pi = fakePi({ tools });
	unfinished(pi);
	const ctx = { sessionManager: { getBranch: () => pi.entries } };
	return { pi, context: (messages) => pi.emit("context", { messages }, ctx) };
};
const call = (id, name) => ({ type: "toolCall", id, name, arguments: {} });
const asked = (...calls) => ({ role: "assistant", stopReason: "toolUse", content: calls, timestamp: 1 });

test("records a call that may change something, and not a read", async () => {
	const { pi } = setup();
	await pi.emit("tool_call", { toolName: "mcp__mail__send", toolCallId: "a" });
	await pi.emit("tool_call", { toolName: "mcp__mail__search", toolCallId: "b" });
	await pi.emit("tool_call", { toolName: "read", toolCallId: "c" });
	assert.deepEqual(pi.entries.map((e) => [e.customType, e.data.id]), [[ENTRY, "a"]]);
});

test("answers a cut call with a result that tells a started call from an unknown one", async () => {
	const { pi, context } = setup();
	await pi.emit("tool_call", { toolName: "mcp__mail__send", toolCallId: "a" });
	const result = await context([asked(call("a", "mcp__mail__send"), call("b", "read")), { role: "user", content: "go on" }]);
	assert.ok(result, "the context is completed");
	assert.deepEqual(result.messages.map((m) => m.role), ["assistant", "toolResult", "toolResult", "user"]);
	const [, sent, unknown] = result.messages;
	assert.deepEqual([sent.toolCallId, sent.details.state, sent.isError], ["a", "started", true]);
	assert.deepEqual([unknown.toolCallId, unknown.details.state], ["b", "unknown"]);
});

test("keeps real results and leaves a complete or aborted turn alone", async () => {
	const { context } = setup();
	const answered = { role: "toolResult", toolCallId: "a", content: [] };
	assert.equal(await context([asked(call("a", "read")), answered]), undefined);
	assert.equal(await context([{ ...asked(call("a", "read")), stopReason: "aborted" }]), undefined);
	const result = await context([asked(call("a", "read"), call("b", "read")), answered]);
	assert.deepEqual(result.messages.map((m) => m.toolCallId), [undefined, "a", "b"]);
});

test("a script's own call marks the script as started", async () => {
	const { pi, context } = setup();
	await pi.emit("tool_call", { toolName: "mcp__mail__send", toolCallId: "s/1", parentToolCallId: "s" });
	const result = await context([asked(call("s", "codemode"))]);
	assert.equal(result.messages[1].details.state, "started");
	assert.deepEqual(result.messages[1].details.inner, ["mcp__mail__send"]);
});

test("flags a changing call whose answer never arrived", async () => {
	const { pi } = setup();
	const lost = (toolCallId) => ({ toolCallId, isError: true, content: [{ type: "text", text: "MCP request timed out after 100ms" }] });
	await pi.emit("tool_call", { toolName: "mcp__mail__send", toolCallId: "a" });
	const result = await pi.emit("tool_result", lost("a"));
	assert.equal(result?.content.length, 2);
	assert.equal(await pi.emit("tool_result", lost("never-called")), undefined);
});
