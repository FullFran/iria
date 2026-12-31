// The rules of scheduled tasks, with no clock and no disk of their own: when a
// task is due, what happens to times that passed while nothing was running, what
// is skipped, and when a task nobody reads pauses itself. Times are the local
// time of the machine.
export const MAX_ACTIVE_TASKS = 10;
export const UNSEEN_PAUSE = 5;
export const RUNS_KEPT = 20;
export const LATE_AFTER_MS = 5 * 60_000;
const NAME_MAX = 60;
const PROMPT_MAX = 4000;
// A line break or an escape in a name would forge lines in listings and units.
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const HOUR = 3_600_000;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

const onDay = (schedule, date) => {
	if (schedule.kind === "weekdays") return date.getDay() >= 1 && date.getDay() <= 5;
	return schedule.kind !== "weekly" || date.getDay() === schedule.day;
};

// The nearest time going back (step -1, `from` included) or forward (step 1).
function due(schedule, from, step) {
	const date = new Date(from);
	const past = () => (step === -1 ? date.getTime() <= from : date.getTime() > from);
	if (schedule.kind === "hourly") {
		// Elapsed time, not setMinutes: in the hour a clock change repeats, that
		// lands on the first of the two.
		const offset = (date.getMinutes() - schedule.minute) * 60_000 + date.getSeconds() * 1000 + date.getMilliseconds();
		date.setTime(from - offset);
		if (!past()) date.setTime(date.getTime() + step * HOUR);
		return date.getTime();
	}
	const [, hours, minutes] = TIME.exec(schedule.time).map(Number);
	date.setHours(hours, minutes, 0, 0);
	// Calendar days, not 24 hour steps, so the wall time survives a clock change.
	for (let i = 0; i < 8 && !(past() && onDay(schedule, date)); i++) {
		date.setDate(date.getDate() + step);
		date.setHours(hours, minutes, 0, 0);
	}
	return date.getTime();
}

export const lastDue = (schedule, now) => due(schedule, now, -1);
export const nextDue = (schedule, after) => due(schedule, after, 1);

// A missed time is recovered within the schedule's period, a day at most.
const graceOf = (schedule) => (schedule.kind === "hourly" ? HOUR : 24 * HOUR);

export const newTask = (id, fields, now) => ({ id, ...fields, paused: false, checkedAt: now, runs: [] });

const withRuns = (task, runs) => ({ ...task, runs: runs.slice(-RUNS_KEPT) });

// Of the times that passed since the task was last looked at only the latest
// counts. A paused task owes nothing for the time it was paused.
export function settle(task, now) {
	if (task.paused) return { task: { ...task, checkedAt: now } };
	const at = lastDue(task.schedule, now);
	if (at <= task.checkedAt) return { task };
	const earlier = lastDue(task.schedule, at - 1);
	const runs = [...task.runs, ...(earlier > task.checkedAt ? [{ at: earlier, state: "missed" }] : [])];
	const record = (run) => withRuns({ ...task, checkedAt: now }, [...runs, run]);
	if (now - at > graceOf(task.schedule)) return { task: record({ at, state: "missed" }) };
	// One run an hour at most, which editing the time could otherwise break. A
	// run asked for by hand does not count.
	const recent = task.runs.some((run) => !run.manual && ["done", "failed"].includes(run.state) && at - run.at < HOUR);
	if (recent || task.runs.some((run) => run.state === "running")) return { task: record({ at, state: "skipped" }) };
	const late = now - at > LATE_AFTER_MS;
	return { task: record({ at, state: "running", ...(late ? { late } : {}) }), start: { at, late } };
}

const finished = (run) => run.state === "done" || run.state === "failed";

function unseenInARow(runs) {
	let count = 0;
	for (const run of runs.toReversed().filter(finished)) {
		if (run.seen) break;
		count++;
	}
	return count;
}

// A run ended: times that came while it was going are skipped, never queued.
export function ended(task, at, state, now) {
	if (!task.runs.some((run) => run.at === at && run.state === "running")) return task;
	let runs = task.runs.map((run) => (run.at === at && run.state === "running" ? { ...run, state } : run));
	let { checkedAt } = task;
	const passed = lastDue(task.schedule, now);
	if (!task.paused && passed > checkedAt && passed > at) {
		runs = [...runs, { at: passed, state: "skipped" }];
		checkedAt = now;
	}
	const next = withRuns({ ...task, checkedAt }, runs);
	return unseenInARow(next.runs) >= UNSEEN_PAUSE ? { ...next, paused: true, pausedBy: "unseen" } : next;
}

// The person read the task's results.
export const seen = (task) => ({ ...task, runs: task.runs.map((run) => (finished(run) ? { ...run, seen: true } : run)) });

// Only one scheduler runs at a time, so a run still marked running has no process.
export const recovered = (task) => ({ ...task, runs: task.runs.map((run) => (run.state === "running" ? { ...run, state: "failed" } : run)) });

function scheduleOk(schedule) {
	const time = () => typeof schedule.time === "string" && TIME.test(schedule.time);
	const within = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
	if (schedule?.kind === "hourly") return within(schedule.minute, 59);
	if (schedule?.kind === "daily" || schedule?.kind === "weekdays") return time();
	return schedule?.kind === "weekly" && within(schedule.day, 6) && time();
}

// Why a task cannot be saved or resumed. `editing` is not counted twice.
export function taskError(fields, tasks, editing) {
	const name = fields.name?.trim();
	if (!name || name.length > NAME_MAX || CONTROL.test(fields.name)) return "name";
	if (!fields.prompt?.trim() || fields.prompt.length > PROMPT_MAX) return "prompt";
	if (!scheduleOk(fields.schedule)) return "schedule";
	if (tasks.filter((task) => !task.paused && task.id !== editing).length >= MAX_ACTIVE_TASKS) return "too_many";
	return undefined;
}
