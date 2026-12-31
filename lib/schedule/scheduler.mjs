// What can be done with scheduled tasks: manage them, run what is due (`tick`)
// and run one now. `execute` does the actual run and `now` is the clock.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { ended, newTask, recovered, seen, settle, taskError } from "./rules.mjs";
import { failure, lock, update } from "./store.mjs";

const ID_SHAPE = /^[0-9a-f]{8}$/i;

const MESSAGES = {
	name: "The name must have 1 to 60 printable characters, not be taken and not look like a task id.",
	prompt: "The prompt must have 1 to 4000 characters.",
	schedule: "The schedule is not valid.",
	too_many: "There are already 10 active tasks; pause or remove one.",
};

export function find(data, ref) {
	const task = data.tasks.find((t) => t.id === ref) ?? data.tasks.find((t) => t.name === ref);
	if (!task) throw failure("not_found", `No task "${ref}".`);
	return task;
}

const replace = (data, next) => {
	data.tasks = data.tasks.map((task) => (task.id === next.id ? next : task));
};

function check(fields, tasks, editing) {
	const name = fields.name?.trim();
	// A name shaped like an id could be taken for one by `show` or `remove`.
	const taken = ID_SHAPE.test(name) || tasks.some((task) => task.id === name || (task.id !== editing && task.name === name));
	const code = taken ? "name" : taskError(fields, tasks, editing);
	if (code) throw failure(code, MESSAGES[code]);
}

export const add = (home, fields, now) =>
	update(home, (data) => {
		check(fields, data.tasks);
		const task = newTask(randomBytes(4).toString("hex"), { ...fields, name: fields.name.trim() }, now());
		data.tasks.push(task);
		return task;
	});

export const edit = (home, ref, changes, now) =>
	update(home, (data) => {
		const task = find(data, ref);
		const next = { ...task, ...changes };
		// Editing a paused task does not count it against the cap.
		check(next, task.paused ? data.tasks.map((t) => ({ ...t, paused: true })) : data.tasks, task.id);
		if (changes.schedule) next.checkedAt = now();
		replace(data, { ...next, name: next.name.trim() });
	});

export const pause = (home, ref) =>
	update(home, (data) => {
		replace(data, { ...find(data, ref), paused: true });
	});

export const resume = (home, ref, now) =>
	update(home, (data) => {
		const { pausedBy, ...task } = find(data, ref);
		if (!task.paused) return;
		check(task, data.tasks, task.id);
		// Resuming starts the unread count again and owes nothing for the pause.
		replace(data, { ...seen(task), paused: false, checkedAt: now() });
	});

export const remove = (home, ref) =>
	update(home, (data) => {
		const task = find(data, ref);
		data.tasks = data.tasks.filter((t) => t.id !== task.id);
	});

export const markSeen = (home, ref) =>
	update(home, (data) => {
		const next = seen(find(data, ref));
		replace(data, next);
		return next;
	});

// A run's process outlives a scheduler that is killed outright. The record of it
// says which process it is: its start time tells it from a reused pid.
const RUN_LIMIT_MS = 35 * 60_000;

function processStart(pid) {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		const [state, ...rest] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
		return state === "Z" ? undefined : rest[18];
	} catch {
		return undefined;
	}
}

// Whether a left over run is still going; one past its time limit is killed.
function stillRunning(child, now) {
	if (!child || processStart(child.pid) !== child.started) return false;
	if (now - child.since < RUN_LIMIT_MS) return true;
	try {
		process.kill(child.pid, "SIGKILL");
	} catch {}
	return false;
}

// With the run lock held and no run left alive, any still "running" was cut.
async function alone(home, now, work) {
	const release = await lock(home, "run");
	if (!release) return { busy: true };
	try {
		const busy = await update(home, (data) => {
			if (stillRunning(data.child, now())) {
				data.lastTick = now();
				return true;
			}
			delete data.child;
			data.tasks = data.tasks.map(recovered);
			return false;
		});
		return busy ? { busy: true } : await work();
	} finally {
		await release();
	}
}

async function runOne(home, task, at, { now, execute }) {
	let outcome;
	const onSpawn = (pid) =>
		update(home, (data) => {
			data.child = { pid, started: processStart(pid), since: now() };
		});
	try {
		outcome = await execute(task, at, { onSpawn });
	} catch (error) {
		outcome = { state: "failed", error: error.message };
	}
	await update(home, (data) => {
		delete data.child;
		const current = data.tasks.find((t) => t.id === task.id);
		if (!current) return;
		const next = ended(current, at, outcome.state, now());
		next.runs = next.runs.map((run) => (run.at === at && outcome.result ? { ...run, result: outcome.result } : run));
		replace(data, next);
	});
	return outcome;
}

export function tick(home, options) {
	const { now } = options;
	return alone(home, now, async () => {
		const ran = new Set();
		for (;;) {
			const job = await update(home, (data) => {
				data.lastTick = now();
				for (const task of data.tasks) {
					if (ran.has(task.id)) continue;
					const { task: next, start } = settle(task, now());
					replace(data, next);
					if (start) return { task: next, at: start.at };
				}
				return undefined;
			});
			if (!job) return { ran: ran.size };
			ran.add(job.task.id);
			const outcome = await runOne(home, job.task, job.at, options);
			// The scheduler was told to stop: start nothing else.
			if (outcome.interrupted) return { ran: ran.size };
		}
	});
}

export async function runNow(home, ref, options) {
	const result = await alone(home, options.now, async () => {
		const at = options.now();
		const task = await update(home, (data) => {
			const current = find(data, ref);
			const next = { ...current, runs: [...current.runs, { at, state: "running", manual: true }] };
			replace(data, next);
			return next;
		});
		return runOne(home, task, at, options);
	});
	if (result.busy) throw failure("busy", "Another scheduled task is running.");
	return result;
}
