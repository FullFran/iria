import assert from "node:assert/strict";
import { test } from "node:test";
import toolHint from "../lib/tool-hint.mjs";
import { fakePi } from "./fake-pi.mjs";

const active = ["read", "mcp__notion__fetch_page", "mcp__bank__get_balances"];
const search = (query, extra = {}) => ({
	toolName: "tool_search",
	input: { query },
	content: [{ type: "text", text: "No matching tools found." }],
	details: { loaded: [] },
	...extra,
});
const hint = async (event) => {
	const pi = fakePi({ active });
	toolHint(pi);
	return pi.emit("tool_result", event);
};
const textOf = (result) => result.content.map((part) => part.text).join("\n");

test("names the already declared tools that match the search", async () => {
	const result = await hint(search("fetch a Notion page"));
	assert.ok(result, "a hint is added");
	assert.equal(result.content.length, 2);
	assert.match(textOf(result), /mcp__notion__fetch_page/);
	assert.doesNotMatch(textOf(result), /mcp__bank__get_balances/);
});

test("adds nothing without a match, for other tools, errors, or tools just loaded", async () => {
	assert.equal(await hint(search("weather")), undefined);
	assert.equal(await hint(search("notion", { toolName: "grep" })), undefined);
	assert.equal(await hint(search("notion", { isError: true })), undefined);
	assert.equal(await hint(search("notion", { details: { loaded: ["mcp__notion__fetch_page"] } })), undefined);
});
