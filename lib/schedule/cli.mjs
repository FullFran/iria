// `iria schedule`: the commands around scheduled tasks.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { nextDue } from "./rules.mjs";
import * as scheduler from "./scheduler.mjs";
import { failure, lock, read } from "./store.mjs";

const USAGE = `Usage: iria schedule <command>
  add --name <name> (--prompt <text> | --prompt-file <path>) <when>
  edit <task> [--name <name>] [--prompt <text> | --prompt-file <path>] [<when>]
  list | show <task> | pause <task> | resume <task> | remove <task> | run <task>
  tick      run what is due (the timer calls this)
  install   write the systemd user timer that calls tick
<when> is one of: --hourly <minute> | --daily HH:MM | --weekdays HH:MM | --weekly <sun..sat>@HH:MM
<task> is a name or an id.`;

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WHEN = ["hourly", "daily", "weekdays", "weekly"];
const IDLE_AFTER_MS = 5 * 60_000;

const OPTIONS = {
	name: { type: "string" },
	prompt: { type: "string" },
	"prompt-file": { type: "string" },
	...Object.fromEntries(WHEN.map((kind) => [kind, { type: "string" }])),
};

function scheduleFrom(values) {
	const given = WHEN.filter((kind) => values[kind] !== undefined);
	if (given.length > 1) throw failure("usage", "Give only one schedule.");
	const [kind] = given;
	if (!kind) return undefined;
	const value = values[kind];
	// The rules validate what comes out of here.
	if (kind === "hourly") return { kind, minute: /^\d{1,2}$/.test(value) ? Number(value) : -1 };
	if (kind !== "weekly") return { kind, time: value };
	const [day, ...time] = value.split("@");
	// Anything after the time stays in it, so the rules refuse it.
	return { kind, day: DAYS.indexOf(day.toLowerCase()), time: time.join("@") };
}

function promptFile(path) {
	try {
		return readFileSync(path, "utf8").trim();
	} catch (error) {
		throw failure("prompt_file", `Cannot read ${path} (${error.code}).`);
	}
}

function fieldsFrom(values) {
	const fields = {};
	if (values.name !== undefined) fields.name = values.name;
	if (values.prompt !== undefined) fields.prompt = values.prompt;
	if (values["prompt-file"] !== undefined) fields.prompt = promptFile(values["prompt-file"]);
	const schedule = scheduleFrom(values);
	if (schedule) fields.schedule = schedule;
	return fields;
}

const stamp = (ms) => {
	const d = new Date(ms);
	const pad = (n) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const describe = (s) => {
	if (s.kind === "hourly") return `hourly at minute ${s.minute}`;
	return s.kind === "weekly" ? `weekly ${DAYS[s.day]} ${s.time}` : `${s.kind} ${s.time}`;
};

const unread = (task) => task.runs.filter((run) => !run.seen && (run.state === "done" || run.state === "failed")).length;

const runLine = (run) =>
	[stamp(run.at), run.state, run.late ? "late" : "", run.result ?? ""].filter(Boolean).join("  ");

function summary(task, now) {
	const when = task.paused
		? `paused${task.pausedBy === "unseen" ? " (nobody read its last results)" : ""}`
		: `next ${stamp(nextDue(task.schedule, now))}`;
	const last = task.runs.at(-1);
	const count = unread(task);
	return [task.id, task.name, describe(task.schedule), when, last ? `last ${last.state}` : "never ran", count ? `${count} unread` : ""]
		.filter(Boolean)
		.join(" | ");
}

async function list({ home, now, out }) {
	const { tasks, lastTick } = read(home);
	if (tasks.length === 0) return out("No scheduled tasks.");
	for (const task of tasks) out(summary(task, now()));
	const free = await lock(home, "run");
	await free?.();
	if (free && !(now() - lastTick < IDLE_AFTER_MS)) {
		out("warning: scheduler_idle: nothing is running due tasks. Run `iria schedule install` and enable the timer.");
	}
}

async function show(ref, { home, now, out }) {
	const task = await scheduler.markSeen(home, ref);
	out(summary(task, now()));
	out(`prompt: ${task.prompt}`);
	for (const run of task.runs) out(runLine(run));
	const latest = task.runs.findLast((run) => run.result);
	if (!latest) return;
	out("--- latest result ---");
	try {
		out(readFileSync(latest.result, "utf8").trimEnd());
	} catch {
		out(`${latest.result} is gone.`);
	}
}

async function dispatch(argv, context) {
	const { home, now, out, execute, install } = context;
	const [command, ...rest] = argv;
	const { values, positionals } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
	const ref = () => {
		if (positionals.length !== 1) throw failure("usage", `${command} needs one task name or id.`);
		return positionals[0];
	};
	const options = { now, execute };
	switch (command) {
		case "add": {
			const fields = fieldsFrom(values);
			if (!fields.name || !fields.prompt || !fields.schedule) throw failure("usage", "add needs a name, a prompt and a schedule.");
			const task = await scheduler.add(home, fields, now);
			return out(`Added ${task.id}: next ${stamp(nextDue(task.schedule, now()))}.`);
		}
		case "edit":
			return scheduler.edit(home, ref(), fieldsFrom(values), now);
		case "list":
			return list(context);
		case "show":
			return show(ref(), context);
		case "pause":
			return scheduler.pause(home, ref());
		case "resume":
			return scheduler.resume(home, ref(), now);
		case "remove":
			return scheduler.remove(home, ref());
		case "run": {
			const outcome = await scheduler.runNow(home, ref(), options);
			out(`${outcome.state}${outcome.result ? `: ${outcome.result}` : ""}`);
			return outcome.state === "done" ? 0 : 1;
		}
		case "tick":
			await scheduler.tick(home, options);
			return;
		case "install":
			return install(context);
		case undefined:
		case "help":
			return out(USAGE);
		default:
			throw failure("usage", USAGE);
	}
}

export async function runCli(argv, context) {
	try {
		// Only `run` reports an exit code of its own.
		const code = await dispatch(argv, context);
		return argv[0] === "run" ? code : 0;
	} catch (error) {
		const code = error.code?.startsWith?.("ERR_PARSE_ARGS") ? "usage" : (error.code ?? "error");
		context.err(`iria schedule: ${code}: ${error.message}`);
		return 1;
	}
}
