// The night the clocks go back, in a zone that has one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { lastDue, newTask, nextDue, settle, ended } from "../lib/schedule/rules.mjs";

process.env.TZ = "Europe/Madrid";

test("an hourly task runs on time through the repeated hour", () => {
	const hourly = { kind: "hourly", minute: 30 };
	// 2027-10-31: 02:00 to 03:00 happens twice, first at UTC+2.
	const first = Date.UTC(2027, 9, 31, 0, 30);
	const second = Date.UTC(2027, 9, 31, 1, 30);
	assert.equal(lastDue(hourly, second), second);
	assert.equal(nextDue(hourly, first), second);
	let task = newTask("t", { name: "h", prompt: "p", schedule: hourly }, first - 60_000);
	for (const due of [first, second, second + 3_600_000]) {
		const next = settle(task, due);
		assert.deepEqual(next.start, { at: due, late: false }, new Date(due).toString());
		task = ended(next.task, due, "done", due);
	}
});
