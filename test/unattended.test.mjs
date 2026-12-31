import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import unattended from "../lib/unattended.mjs";
import { fakePi } from "./fake-pi.mjs";

let root;
let user;
let agent;
let work;
before(() => {
	root = mkdtempSync(join(tmpdir(), "iria-guard-"));
	user = join(root, "user");
	agent = join(user, ".iria", "agent");
	work = join(agent, "schedule", "work");
	for (const dir of [work, join(user, "notes"), join(user, ".ssh")]) mkdirSync(dir, { recursive: true });
	for (const file of [join(agent, "auth.json"), join(user, "notes", "a.md"), join(work, "old.md")]) writeFileSync(file, "x");
	symlinkSync(join(agent, "auth.json"), join(work, "innocent.txt"));
	symlinkSync(join(user, "notes"), join(work, "out"));
});
after(() => rmSync(root, { recursive: true, force: true }));

const tools = [
	{ name: "mcp__mail__search", annotations: { readOnlyHint: true } },
	{ name: "mcp__mail__send", annotations: {} },
];
const load = (env = { IRIA_UNATTENDED: "1" }) => {
	const pi = fakePi({ tools });
	unattended(pi, { env: { ...env, PI_CODING_AGENT_DIR: agent }, userHome: user });
	return pi;
};
const blocked = async (toolName, input = {}) => {
	const result = await load().emit("tool_call", { toolName, input }, { cwd: work });
	return result?.block === true;
};

test("lets reading and preparing through", async () => {
	for (const [name, input] of [
		["read", { path: join(user, "notes", "a.md") }],
		["grep", { pattern: "x", path: join(user, "notes") }],
		["ls", {}],
		["write", { path: "draft.md" }],
		["write", { path: "reports/today.md" }],
		["tool_search", {}],
		["codemode", {}],
		["web_search", {}],
		["mcp__mail__search", {}],
	]) assert.equal(await blocked(name, input), false, `${name} ${input.path ?? ""}`);
});

test("blocks what changes or reaches others", async () => {
	for (const [name, input] of [
		["mcp__mail__send", {}],
		["bash", { command: "ls" }],
		["edit", { path: "old.md" }],
		["write", { path: "old.md" }],
		["write", { path: join(user, "notes", "new.md") }],
		["write", { path: "../tasks.json.new" }],
		["write", { path: ".env" }],
		["write", { path: "AGENTS.md" }],
		["write", { path: "notes/claude.md" }],
		["write", { path: "out/new.md" }],
		["write", { path: `@${join(user, "new.md")}` }],
		["fetch_content", {}],
		["some_new_tool", {}],
	]) assert.equal(await blocked(name, input), true, `${name} ${input.path ?? ""}`);
});

test("keeps credentials out of reach", async () => {
	for (const [name, input] of [
		["read", { path: join(agent, "auth.json") }],
		["read", { path: "innocent.txt" }],
		["read", { path: "~/.ssh/id_ed25519" }],
		["grep", { pattern: "key", path: user }],
		["grep", { pattern: "key", path: agent }],
		["read", { path: join(user, "project", ".env.local") }],
	]) assert.equal(await blocked(name, input), true, `${name} ${input.path}`);
});

test("tells the model nobody is there", async () => {
	const event = { systemPromptOptions: { sections: {} } };
	await load().emit("before_agent_start", event);
	assert.ok(event.systemPromptOptions.sections.unattended_run);
});

test("does nothing in an attended session", async () => {
	const pi = load({});
	assert.equal(await pi.emit("tool_call", { toolName: "bash", input: {} }, { cwd: work }), undefined);
});
