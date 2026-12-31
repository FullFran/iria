import assert from "node:assert/strict";
import { test } from "node:test";
import question from "../lib/question.mjs";
import { fakePi } from "./fake-pi.mjs";

const tool = (options) => {
	const pi = fakePi();
	question(pi, options);
	return pi.registered[0];
};
const ui = (answers) => {
	const shown = [];
	const next = async (...args) => {
		shown.push(args);
		return answers.shift();
	};
	return { hasUI: true, shown, ui: { select: next, input: next } };
};
const ask = (ctx, params, signal) => tool().execute("q1", params, signal, undefined, ctx);
const code = (expected) => (error) => error.code === expected;
const q = (extra = {}) => ({ question: "Which day?", options: [{ label: "Monday" }, { label: "Friday", description: "end of week" }], ...extra });

test("registers one read-only tool", () => {
	const registered = tool();
	assert.equal(registered?.name, "question");
	assert.equal(registered.annotations.readOnlyHint, true);
});

test("returns the chosen label, without its description", async () => {
	const ctx = ui(["Friday: end of week"]);
	const result = await ask(ctx, { questions: [q()] });
	assert.deepEqual(result.details.answers, [["Friday"]]);
});

test("takes a typed answer, with options or without them", async () => {
	const withOptions = await ask(ui(["Type another answer", "Sunday"]), { questions: [q()] });
	assert.deepEqual(withOptions.details.answers, [["Sunday"]]);
	const free = await ask(ui(["12 units"]), { questions: [{ question: "How many?" }] });
	assert.deepEqual(free.details.answers, [["12 units"]]);
});

test("collects several choices until the person is done", async () => {
	const result = await ask(ui(["Monday", "Friday: end of week", "Done"]), { questions: [q({ multiple: true })] });
	assert.deepEqual(result.details.answers, [["Monday", "Friday"]]);
});

test("fails without answers when nobody can answer", async () => {
	await assert.rejects(ask({ hasUI: false }, { questions: [q()] }), code("no_ui"));
	await assert.rejects(ask(ui([undefined]), { questions: [q()] }), code("dismissed"));
	await assert.rejects(ask(ui(["Type another answer", ""]), { questions: [q()] }), code("dismissed"));
});
