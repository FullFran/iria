import assert from "node:assert/strict";
import { test } from "node:test";
import today from "../lib/today.mjs";
import { fakePi } from "./fake-pi.mjs";

const run = async (date) => {
	const pi = fakePi();
	today(pi, { now: () => date });
	const event = { systemPromptOptions: { sections: { other: "kept" } } };
	await pi.emit("before_agent_start", event);
	return event.systemPromptOptions.sections;
};

test("adds the local date as its own prompt section", async () => {
	const sections = await run(new Date(2027, 0, 5, 23, 59));
	assert.match(sections.current_date ?? "", /2027-01-05/);
	assert.match(sections.current_date, /Tuesday/);
	assert.equal(sections.other, "kept");
});

test("holds the same text all day, so the provider cache holds", async () => {
	const morning = await run(new Date(2027, 0, 5, 0, 1));
	const night = await run(new Date(2027, 0, 5, 23, 59));
	assert.equal(morning.current_date, night.current_date);
	assert.ok(morning.current_date);
});
