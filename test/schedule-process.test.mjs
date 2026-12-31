// One run at a time, across real processes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as scheduler from "../lib/schedule/scheduler.mjs";
import { read } from "../lib/schedule/store.mjs";

const lib = (name) => new URL(`../lib/schedule/${name}.mjs`, import.meta.url).href;
let root;
let home;
let pids;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "iria-proc-"));
	home = join(root, "home");
	pids = [];
});
afterEach(() => {
	for (const pid of pids) alive(pid) && process.kill(pid, "SIGKILL");
	rmSync(root, { recursive: true, force: true });
});

const alive = (pid) => {
	try {
		return !/\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch {
		return false;
	}
};
const until = async (check) => {
	for (let i = 0; i < 200; i++) {
		if (check()) return;
		await sleep(25);
	}
	assert.fail("timed out waiting");
};
const now = () => Date.now();
const add = () => scheduler.add(home, { name: "slow", prompt: "go", schedule: { kind: "daily", time: "09:00" } }, now);
const quick = async () => ({ state: "done" });

// A scheduler process running a task whose stand-in for Pi never ends by itself.
async function schedulerProcess() {
	const marker = join(root, "pi.pid");
	const pi = join(root, "pi.mjs");
	writeFileSync(
		pi,
		`import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(join(root, "terminated"))}, ""); process.exit(1); });
writeFileSync(${JSON.stringify(marker)}, String(process.pid));
setInterval(() => {}, 1000);`,
	);
	const host = join(root, "host.mjs");
	writeFileSync(
		host,
		`import { runNow } from ${JSON.stringify(lib("scheduler"))};
import { runPi } from ${JSON.stringify(lib("run"))};
await runNow(${JSON.stringify(home)}, "slow", {
	now: Date.now,
	execute: (task, at, hooks) => runPi(${JSON.stringify(home)}, task, at, { cli: ${JSON.stringify(pi)}, root: "/pkg", env: {}, ...hooks }),
});`,
	);
	const child = spawn(process.execPath, [host], { stdio: "inherit" });
	pids.push(child.pid);
	await until(() => existsSync(marker) && readFileSync(marker, "utf8"));
	const piPid = Number(readFileSync(marker, "utf8"));
	pids.push(piPid);
	return { child, piPid, exited: new Promise((resolve) => child.on("exit", resolve)) };
}

test("a symlink to the home shares its lock", async () => {
	await add();
	const link = join(root, "link");
	symlinkSync(home, link);
	let finish;
	let began;
	const started = new Promise((resolve) => (began = resolve));
	const first = scheduler.runNow(home, "slow", { now, execute: () => new Promise((resolve) => ((finish = resolve), began())) });
	await started;
	assert.deepEqual(await scheduler.tick(link, { now, execute: quick }), { busy: true });
	assert.equal(read(home).tasks[0].runs[0].state, "running");
	finish({ state: "done" });
	await first;
});

test("a killed scheduler leaves its run holding the turn", async () => {
	await add();
	const { child, piPid, exited } = await schedulerProcess();
	child.kill("SIGKILL");
	await exited;
	assert.ok(alive(piPid), "the run outlives its scheduler");
	await assert.rejects(scheduler.runNow(home, "slow", { now, execute: quick }), (error) => error.code === "busy");
	assert.equal(read(home).tasks[0].runs[0].state, "running");
	process.kill(piPid, "SIGKILL");
	await until(() => !alive(piPid));
	await scheduler.runNow(home, "slow", { now, execute: quick });
	assert.deepEqual(read(home).tasks[0].runs.map((r) => r.state), ["failed", "done"]);
});

test("a run left behind past its time limit is stopped", async () => {
	await add();
	const { child, piPid, exited } = await schedulerProcess();
	child.kill("SIGKILL");
	await exited;
	await scheduler.runNow(home, "slow", { now: () => Date.now() + 2 * 3_600_000, execute: quick });
	await until(() => !alive(piPid));
});

test("a terminated scheduler stops its run", async () => {
	await add();
	const { child, piPid, exited } = await schedulerProcess();
	child.kill("SIGTERM");
	await exited;
	await until(() => !alive(piPid));
	assert.ok(existsSync(join(root, "terminated")), "the signal reached the run");
	assert.equal(read(home).tasks[0].runs[0].state, "failed");
});
