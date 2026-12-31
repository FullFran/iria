import assert from "node:assert/strict";
import { test } from "node:test";
import * as rules from "../lib/schedule/rules.mjs";

// Local time, so the tests read like a wall clock. 2027-03-01 is a Monday.
const at = (day, hour, minute = 0) => new Date(2027, 2, day, hour, minute).getTime();
const daily = { kind: "daily", time: "09:00" };
const task = (schedule, checkedAt, patch = {}) => ({ ...rules.newTask("t1", { name: "Digest", prompt: "Summarize.", schedule }, checkedAt), ...patch });
const states = (t) => t.runs.map((r) => r.state);

test("computes the last and next time of each schedule", () => {
	const hourly = { kind: "hourly", minute: 20 };
	assert.equal(rules.lastDue(hourly, at(1, 10, 19)), at(1, 9, 20));
	assert.equal(rules.nextDue(hourly, at(1, 10, 20)), at(1, 11, 20));
	assert.equal(rules.lastDue(daily, at(2, 8, 59)), at(1, 9));
	assert.equal(rules.nextDue(daily, at(2, 9)), at(3, 9));
	assert.equal(rules.nextDue({ kind: "weekdays", time: "09:00" }, at(5, 9)), at(8, 9));
	assert.equal(rules.nextDue({ kind: "weekly", day: 3, time: "17:30" }, at(1, 9)), at(3, 17, 30));
});

test("starts once when its time comes, never for a time before it existed", () => {
	assert.equal(rules.settle(task(daily, at(1, 10)), at(1, 10, 1)).start, undefined);
	const due = rules.settle(task(daily, at(1, 8)), at(1, 9));
	assert.deepEqual(due.start, { at: at(1, 9), late: false });
	assert.equal(rules.settle(due.task, at(1, 9, 1)).start, undefined);
});

test("recovers only the latest missed time, and says it ran late", () => {
	const back = rules.settle(task(daily, at(1, 8)), at(4, 11));
	assert.deepEqual(back.start, { at: at(4, 9), late: true });
	assert.deepEqual(states(back.task), ["missed", "running"]);
});

test("does not recover a time older than its period, a day at most", () => {
	const weekly = task({ kind: "weekly", day: 1, time: "09:00" }, at(1, 8));
	const back = rules.settle(weekly, at(2, 9, 1));
	assert.equal(back.start, undefined);
	assert.deepEqual(states(back.task), ["missed"]);
	const hourly = task({ kind: "hourly", minute: 0 }, at(1, 8, 30));
	assert.deepEqual(rules.settle(hourly, at(1, 12, 30)).start, { at: at(1, 12), late: true });
});

test("skips a time that comes while the earlier run is still going", () => {
	const first = rules.settle(task({ kind: "hourly", minute: 0 }, at(1, 8, 30)), at(1, 9));
	const second = rules.settle(first.task, at(1, 10));
	assert.equal(second.start, undefined);
	assert.deepEqual(states(second.task), ["running", "skipped"]);
	const overran = rules.ended(first.task, at(1, 9), "done", at(1, 10, 5));
	assert.deepEqual(states(overran), ["done", "skipped"]);
	assert.equal(rules.settle(overran, at(1, 10, 6)).start, undefined);
});

test("a paused task runs nothing", () => {
	const later = rules.settle(task(daily, at(1, 8), { paused: true }), at(3, 10));
	assert.equal(later.start, undefined);
	assert.equal(later.task.checkedAt, at(3, 10));
});

test("pauses itself after five results in a row nobody opened", () => {
	let t = task({ kind: "hourly", minute: 0 }, at(1, 0, 30));
	const run = (hour) => {
		const { task: next, start } = rules.settle(t, at(1, hour));
		assert.ok(start, `hour ${hour} starts`);
		t = rules.ended(next, start.at, hour % 2 ? "done" : "failed", start.at);
	};
	for (let h = 1; h < rules.UNSEEN_PAUSE; h++) run(h);
	assert.equal(t.paused, false);
	t = rules.seen(t);
	for (let h = 5; h < 5 + rules.UNSEEN_PAUSE; h++) run(h);
	assert.deepEqual([t.paused, t.pausedBy], [true, "unseen"]);
	assert.ok(t.runs.length <= rules.RUNS_KEPT);
});

test("refuses a task with a stable code", () => {
	const ok = { name: "Digest", prompt: "Summarize.", schedule: daily };
	assert.equal(rules.taskError(ok, []), undefined);
	assert.equal(rules.taskError({ ...ok, name: " " }, []), "name");
	assert.equal(rules.taskError({ ...ok, prompt: "" }, []), "prompt");
	for (const schedule of [{ kind: "daily", time: "9:00" }, { kind: "hourly", minute: 60 }, { kind: "weekly", day: 7, time: "09:00" }, { kind: "minutely" }]) {
		assert.equal(rules.taskError({ ...ok, schedule }, []), "schedule");
	}
	const ten = Array.from({ length: rules.MAX_ACTIVE_TASKS }, (_, i) => task(daily, 0, { id: `t${i}` }));
	assert.equal(rules.taskError(ok, ten), "too_many");
	assert.equal(rules.taskError(ok, ten, "t3"), undefined);
	assert.equal(rules.taskError(ok, [...ten.slice(1), { ...ten[0], paused: true }]), undefined);
});
