// The extensions inside the real Pi, with a scripted model and no network: an
// unattended run through the launcher.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/iria.mjs", import.meta.url));
const faux = import.meta.resolve("@earendil-works/pi-ai/providers/faux");
const root = mkdtempSync(join(tmpdir(), "iria-smoke-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("a scheduled run prepares a file and is refused the rest", () => {
	const home = join(root, "agent");
	const user = join(root, "user");
	for (const dir of [home, user]) mkdirSync(dir);
	const model = join(root, "scripted-model.mjs");
	// The model tries four things, then answers with everything it was sent.
	writeFileSync(
		model,
		`import { fauxAssistantMessage, fauxProvider, fauxToolCall } from ${JSON.stringify(faux)};
export default function (pi) {
	const faux = fauxProvider({ provider: "scripted", models: [{ id: "scripted-1" }] });
	faux.setResponses([
		fauxAssistantMessage([
			fauxToolCall("bash", { command: "touch shell-ran" }),
			fauxToolCall("write", { path: "draft.md", content: "ready" }),
			fauxToolCall("read", { path: ${JSON.stringify(join(home, "auth.json"))} }),
			fauxToolCall("read", { path: "/proc/self/environ" }),
		], { stopReason: "toolUse" }),
		(context) => fauxAssistantMessage(JSON.stringify(context)),
	]);
	pi.registerProvider(faux.provider);
}`,
	);
	writeFileSync(join(home, "auth.json"), "{}");
	writeFileSync(join(home, "settings.json"), JSON.stringify({ extensions: [model], defaultProvider: "scripted", defaultModel: "scripted-1", packages: [] }));
	// Only Node on PATH, so no desktop helper hears about this run.
	const env = { PATH: dirname(process.execPath), HOME: user, IRIA_HOME: home, PI_OFFLINE: "1" };
	const iria = (...args) => execFileSync(process.execPath, [bin, "schedule", ...args], { env, encoding: "utf8", timeout: 60_000 });

	iria("add", "--name", "smoke", "--prompt", "Prepare the draft.", "--daily", "09:00");
	iria("run", "smoke");

	const results = join(home, "schedule", "results");
	const sent = readFileSync(join(results, readdirSync(results)[0]), "utf8");
	const work = join(home, "schedule", "work");
	assert.ok(existsSync(join(work, "draft.md")), sent.slice(0, 2000));
	assert.ok(!existsSync(join(work, "shell-ran")), "the shell did not run");
	const { messages } = JSON.parse(sent);
	const outcomes = messages.filter((m) => m.role === "toolResult").map((m) => [m.toolName, m.isError]);
	assert.deepEqual(outcomes, [["bash", true], ["write", false], ["read", true], ["read", true]]);
	const system = JSON.stringify(messages.filter((m) => m.role === "system"));
	assert.match(system, /current_date/);
	assert.match(system, /unattended_run/);
});
