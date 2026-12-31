// What can be done with scheduled tasks: manage them, run what is due (`tick`)
// and run one now. `execute` does the actual run and `now` is the clock.
import { randomBytes } from "node:crypto";
import { ended, newTask, recovered, seen, settle, taskError } from "./rules.mjs";
import { failure, lock, update } from "./store.mjs";

const MESSAGES = {
	name: "The name must have 1 to 60 characters and not be taken.",
	prompt: "The prompt must have 1 to 4000 characters.",
	schedule: "The schedule is not valid.",
	too_many: "There are already 10 active tasks; pause or remove one.",
};

export function find(data, ref) {
	const task = data.tasks.find((t) => t.id === ref || t.name === ref);
	if (!task) throw failure("not_found", `No task "${ref}".`);
	return task;
}

const replace = (data, next) => {
	data.tasks = data.tasks.map((task) => (task.id === next.id ? next : task));
};

function check(fields, tasks, editing) {
	const taken = tasks.some((task) => task.id !== editing && task.name === fields.name?.trim());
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

// Holding the run lock means no run is alive, so any still "running" was cut.
async function alone(home, work) {
	const release = await lock(home, "run");
	if (!release) return { busy: true };
	try {
		await update(home, (data) => {
			data.tasks = data.tasks.map(recovered);
		});
		return await work();
	} finally {
		await release();
	}
}

async function runOne(home, task, at, { now, execute }) {
	let outcome;
	try {
		outcome = await execute(task, at);
	} catch (error) {
		outcome = { state: "failed", error: error.message };
	}
	await update(home, (data) => {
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
	return alone(home, async () => {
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
			await runOne(home, job.task, job.at, options);
		}
	});
}

export async function runNow(home, ref, options) {
	const result = await alone(home, async () => {
		const at = options.now();
		const task = await update(home, (data) => {
			const current = find(data, ref);
			const next = { ...current, runs: [...current.runs, { at, state: "running" }] };
			replace(data, next);
			return next;
		});
		return runOne(home, task, at, options);
	});
	if (result.busy) throw failure("busy", "Another scheduled task is running.");
	return result;
}
