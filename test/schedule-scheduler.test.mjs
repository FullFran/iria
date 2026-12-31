import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import * as scheduler from "../lib/schedule/scheduler.mjs";
import { read } from "../lib/schedule/store.mjs";

const at = (day, hour, minute = 0) => new Date(2027, 2, day, hour, minute).getTime();
let home;
let clock;
const now = () => clock;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "iria-sched-"));
	clock = at(1, 8);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const fields = (name, time = "09:00") => ({ name, prompt: `do ${name}`, schedule: { kind: "daily", time } });
const add = (name, time) => scheduler.add(home, fields(name, time), now);
const only = () => read(home).tasks[0];
const code = (expected) => (error) => error.code === expected;
const ran = (log) => async (task) => {
	log.push(task.name);
	return { state: "done", result: `${task.name}.md` };
};

test("tick runs what is due once and records the result", async () => {
	await add("digest");
	const log = [];
	clock = at(1, 9);
	await scheduler.tick(home, { now, execute: ran(log) });
	clock = at(1, 9, 1);
	await scheduler.tick(home, { now, execute: ran(log) });
	assert.deepEqual(log, ["digest"]);
	assert.deepEqual(only().runs.map((r) => [r.state, r.result]), [["done", "digest.md"]]);
	assert.equal(read(home).lastTick, at(1, 9, 1));
});

test("runs due tasks one after the other and survives a failing one", async () => {
	await add("first");
	await add("second");
	clock = at(1, 9);
	const log = [];
	await scheduler.tick(home, {
		now,
		execute: async (task) => {
			log.push(task.name);
			if (task.name === "first") throw new Error("boom");
			return { state: "done" };
		},
	});
	assert.deepEqual(log, ["first", "second"]);
	assert.deepEqual(read(home).tasks.map((t) => t.runs[0].state), ["failed", "done"]);
});

test("a second scheduler does nothing while one is running", async () => {
	await add("slow");
	clock = at(1, 9);
	let finish;
	let began;
	const started = new Promise((resolve) => {
		began = resolve;
	});
	const first = scheduler.tick(home, { now, execute: () => new Promise((resolve) => ((finish = resolve), began())) });
	await started;
	assert.deepEqual(await scheduler.tick(home, { now, execute: ran([]) }), { busy: true });
	await assert.rejects(scheduler.runNow(home, only().id, { now, execute: ran([]) }), code("busy"));
	assert.equal(only().runs[0].state, "running");
	finish({ state: "done" });
	await first;
});

test("a run left behind by a dead process counts as failed", async () => {
	await add("cut");
	const data = read(home);
	data.tasks[0].runs.push({ at: at(1, 7), state: "running" });
	mkdirSync(join(home, "schedule"), { recursive: true });
	writeFileSync(join(home, "schedule", "tasks.json"), JSON.stringify(data));
	await scheduler.tick(home, { now, execute: ran([]) });
	assert.equal(only().runs[0].state, "failed");
});

test("run now does not use up the next scheduled time", async () => {
	const task = await add("manual");
	const log = [];
	await scheduler.runNow(home, task.name, { now, execute: ran(log) });
	clock = at(1, 9);
	await scheduler.tick(home, { now, execute: ran(log) });
	assert.equal(log.length, 2);
});

test("manages tasks and refuses with stable codes", async () => {
	const task = await add("digest");
	await assert.rejects(add("digest"), code("name"));
	await assert.rejects(scheduler.pause(home, "nope"), code("not_found"));
	await scheduler.pause(home, task.id);
	clock = at(2, 12);
	await scheduler.resume(home, "digest", now);
	assert.deepEqual([only().paused, only().checkedAt], [false, at(2, 12)]);
	clock = at(2, 13);
	await scheduler.edit(home, "digest", { schedule: { kind: "daily", time: "12:30" } }, now);
	assert.equal(only().checkedAt, at(2, 13));
	for (let i = 1; i < 10; i++) await add(`task ${i}`);
	await assert.rejects(add("eleventh"), code("too_many"));
	await scheduler.remove(home, "digest");
	assert.equal(read(home).tasks.length, 9);
});

test("does not overwrite a store it cannot read", async () => {
	mkdirSync(join(home, "schedule"), { recursive: true });
	writeFileSync(join(home, "schedule", "tasks.json"), "{broken");
	await assert.rejects(add("digest"), code("store"));
});

test("a task reference never lands on another task", async () => {
	const first = await add("first");
	const other = await add("other");
	for (const name of [other.id, "0123abcd"]) {
		await assert.rejects(scheduler.edit(home, "first", { name }, now), code("name"));
		await assert.rejects(add(name), code("name"));
	}
	// A store that already holds such a name: the id wins.
	const data = read(home);
	data.tasks[0].name = other.id;
	writeFileSync(join(home, "schedule", "tasks.json"), JSON.stringify(data));
	await scheduler.remove(home, other.id);
	assert.deepEqual(read(home).tasks.map((t) => t.id), [first.id]);
});

test("moving the minute does not give a second run within the hour", async () => {
	await scheduler.add(home, { name: "h", prompt: "p", schedule: { kind: "hourly", minute: 10 } }, now);
	const log = [];
	clock = at(1, 9, 10);
	await scheduler.tick(home, { now, execute: ran(log) });
	await scheduler.edit(home, "h", { schedule: { kind: "hourly", minute: 40 } }, now);
	clock = at(1, 9, 40);
	await scheduler.tick(home, { now, execute: ran(log) });
	assert.equal(log.length, 1);
	clock = at(1, 10, 40);
	await scheduler.tick(home, { now, execute: ran(log) });
	assert.equal(log.length, 2);
});
