import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runPi } from "../lib/schedule/run.mjs";

let home;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "iria-run-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

// Stands in for Pi: reports how it was launched.
const fakeCli = (body) => {
	const path = join(home, "fake-pi.mjs");
	writeFileSync(path, body);
	return path;
};
const REPORT = `let input = "";
for await (const chunk of process.stdin) input += chunk;
console.log(JSON.stringify({ argv: process.argv.slice(2), input, cwd: process.cwd(), env: [process.env.IRIA_UNATTENDED, process.env.PI_CODING_AGENT_DIR] }));`;
const task = { id: "ab12", name: "digest", prompt: "-read @my mail" };
const run = (body, extra = {}) => runPi(home, task, Date.UTC(2027, 2, 1, 9), { cli: fakeCli(body), root: "/pkg", env: {}, ...extra });

test("runs Pi unattended with the prompt on stdin and keeps the answer", async () => {
	const outcome = await run(REPORT);
	assert.equal(outcome.state, "done");
	const seen = JSON.parse(readFileSync(outcome.result, "utf8"));
	assert.equal(seen.input, task.prompt);
	assert.deepEqual(seen.argv.slice(0, 3), ["-e", "/pkg", "-p"]);
	assert.ok(!seen.argv.join(" ").includes(task.prompt), "the prompt stays out of the process list");
	assert.deepEqual(seen.env, ["1", home]);
	assert.equal(seen.cwd, join(home, "schedule", "work"));
});

test("a failing run is failed and keeps what it said", async () => {
	const outcome = await run(`console.error("no model"); process.exit(1);`);
	assert.equal(outcome.state, "failed");
	assert.match(readFileSync(outcome.result, "utf8"), /no model/);
});

test("a run past its time limit is stopped and failed", async () => {
	const outcome = await run(`process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`, { timeoutMs: 200, killAfterMs: 200 });
	assert.equal(outcome.state, "failed");
});

test("a late run tells the model when it was due", async () => {
	const at = Date.UTC(2027, 2, 1, 9);
	const outcome = await run(REPORT, {});
	assert.equal(JSON.parse(readFileSync(outcome.result, "utf8")).input, task.prompt);
	const late = await runPi(home, { ...task, runs: [{ at, state: "running", late: true }] }, at, { cli: fakeCli(REPORT), root: "/pkg", env: {} });
	const sent = JSON.parse(readFileSync(late.result, "utf8"));
	assert.ok(sent.input.startsWith(task.prompt));
	assert.match(sent.input, /2027/);
	assert.ok(sent.argv.includes("scheduled: digest (late)"));
});

test("a relative home does not move under the run's folder", async () => {
	const outcome = await runPi(relative(process.cwd(), home), task, Date.UTC(2027, 2, 1, 9), { cli: fakeCli(REPORT), root: "/pkg", env: {} });
	const sent = JSON.parse(readFileSync(outcome.result, "utf8"));
	assert.deepEqual(sent.env, ["1", home]);
	assert.equal(sent.argv[sent.argv.indexOf("--session-dir") + 1], join(home, "schedule", "sessions"));
});
