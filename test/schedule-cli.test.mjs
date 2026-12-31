import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../lib/schedule/cli.mjs";
import { read } from "../lib/schedule/store.mjs";

const at = (day, hour, minute = 0) => new Date(2027, 2, day, hour, minute).getTime();
let home;
let clock;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "iria-cli-"));
	clock = at(1, 8);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const cli = async (...args) => {
	const out = [];
	const err = [];
	const result = join(home, "answer.md");
	writeFileSync(result, "three new messages\n");
	const exit = await runCli(args, {
		home,
		now: () => clock,
		execute: async () => ({ state: "done", result }),
		out: (line) => out.push(line),
		err: (line) => err.push(line),
	});
	return { exit, out: out.join("\n"), err: err.join("\n") };
};
const add = (...schedule) => cli("add", "--name", "digest", "--prompt", "Summarize my mail.", ...schedule);
const only = () => read(home).tasks[0];

test("adds each kind of schedule", async () => {
	const kinds = [
		[["--hourly", "15"], { kind: "hourly", minute: 15 }],
		[["--daily", "09:00"], { kind: "daily", time: "09:00" }],
		[["--weekdays", "08:30"], { kind: "weekdays", time: "08:30" }],
		[["--weekly", "mon@07:00"], { kind: "weekly", day: 1, time: "07:00" }],
	];
	for (const [flags, schedule] of kinds) {
		const added = await add(...flags);
		assert.equal(added.exit, 0, added.err);
		assert.deepEqual(only().schedule, schedule);
		await cli("remove", "digest");
	}
});

test("refuses bad input with a code and exit 1", async () => {
	for (const [args, code] of [
		[["--daily", "9"], "schedule"],
		[[], "usage"],
		[["--daily", "09:00", "--hourly", "1"], "usage"],
		[["--daily", "09:00", "--nope"], "usage"],
	]) {
		const result = await add(...args);
		assert.equal(result.exit, 1);
		assert.match(result.err, new RegExp(`\\b${code}\\b`));
	}
	assert.match((await cli("show", "missing")).err, /\bnot_found\b/);
});

test("refuses an unreadable prompt file, a trailing day and control characters in names", async () => {
	for (const [args, code] of [
		[["add", "--name", "a", "--prompt-file", join(home, "absent"), "--daily", "09:00"], "prompt_file"],
		[["add", "--name", "a", "--prompt", "x", "--weekly", "mon@09:00@junk"], "schedule"],
		[["add", "--name", "a\nforged | line", "--prompt", "x", "--daily", "09:00"], "name"],
		[["add", "--name", "a\u2028b", "--prompt", "x", "--daily", "09:00"], "name"],
		[["add", "--name", "a\u001b[2K", "--prompt", "x", "--daily", "09:00"], "name"],
	]) {
		const result = await cli(...args);
		assert.equal(result.exit, 1, args.join(" "));
		assert.match(result.err, new RegExp(`^iria schedule: ${code}:`));
	}
	assert.equal(read(home).tasks.length, 0);
});

test("tick runs, list counts the unread result and show reads it", async () => {
	await add("--daily", "09:00");
	assert.match((await cli("list")).out, /scheduler_idle/);
	clock = at(1, 9);
	assert.equal((await cli("tick")).exit, 0);
	const listed = (await cli("list")).out;
	assert.doesNotMatch(listed, /scheduler_idle/);
	assert.match(listed, /1 unread/);
	const shown = await cli("show", "digest");
	assert.match(shown.out, /three new messages/);
	assert.equal(only().runs[0].seen, true);
});

test("edits, pauses, resumes and runs a task now", async () => {
	await add("--daily", "09:00");
	await cli("edit", "digest", "--name", "mail", "--weekly", "fri@10:00");
	assert.deepEqual([only().name, only().schedule.day, only().prompt], ["mail", 5, "Summarize my mail."]);
	await cli("pause", "mail");
	assert.equal(only().paused, true);
	await cli("resume", "mail");
	assert.equal(only().paused, false);
	assert.equal((await cli("run", "mail")).exit, 0);
	assert.equal(only().runs.at(-1).state, "done");
});

test("the launcher handles schedule itself", () => {
	const bin = fileURLToPath(new URL("../bin/iria.mjs", import.meta.url));
	const out = execFileSync(process.execPath, [bin, "schedule", "list"], { env: { ...process.env, IRIA_HOME: home }, encoding: "utf8", timeout: 30_000 });
	assert.match(out, /No scheduled tasks/);
});
