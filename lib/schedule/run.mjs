// One scheduled run: Pi in print mode with nobody there. The prompt goes in on
// stdin, so it is never read as options or files and never shows in `ps`.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildArgs } from "../args.mjs";
import { scheduleDir } from "./store.mjs";

const TIMEOUT_MS = 30 * 60_000;
const ERROR_TAIL = 4000;
const STOP_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];

export function runPi(givenHome, task, at, { cli, root, env = process.env, timeoutMs = TIMEOUT_MS, killAfterMs = 10_000, onSpawn }) {
	// The run works in another folder, where a relative home would point elsewhere.
	const home = resolve(givenHome);
	const dir = scheduleDir(home);
	const work = join(dir, "work");
	const results = join(dir, "results");
	for (const path of [work, results]) mkdirSync(path, { recursive: true, mode: 0o700 });
	const result = join(results, `${task.id}-${new Date(at).toISOString().replaceAll(":", "-")}.md`);
	const late = task.runs?.some((run) => run.at === at && run.late);
	const name = `scheduled: ${task.name}${late ? " (late)" : ""}`;
	const args = buildArgs(["-p", "--session-dir", join(dir, "sessions"), "--name", name], { root });
	const prompt = late ? `${task.prompt}\n\n(This run is late: it was due ${new Date(at).toString()}. Say so in your answer.)` : task.prompt;

	return new Promise((done) => {
		const child = spawn(process.execPath, [cli, ...args], {
			cwd: work,
			env: { ...env, PI_CODING_AGENT_DIR: home, IRIA_UNATTENDED: "1" },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let out = "";
		let err = "";
		let stopped = false;
		let killer;
		child.stdout.setEncoding("utf8").on("data", (chunk) => (out += chunk));
		child.stderr.setEncoding("utf8").on("data", (chunk) => (err = (err + chunk).slice(-ERROR_TAIL)));
		child.stdin.on("error", () => {});
		let interrupted;
		const stop = (signal) => {
			child.kill(signal);
			killer ??= setTimeout(() => child.kill("SIGKILL"), killAfterMs);
		};
		const forward = (signal) => {
			interrupted = signal;
			stop(signal);
		};
		for (const signal of STOP_SIGNALS) process.on(signal, forward);
		const timer = setTimeout(() => {
			stopped = true;
			stop("SIGTERM");
		}, timeoutMs);
		// Pi starts working only with a prompt, so the run is on record first.
		Promise.resolve(onSpawn?.(child.pid)).then(
			() => child.stdin.end(prompt),
			() => stop("SIGKILL"),
		);

		const finish = (code, problem) => {
			clearTimeout(timer);
			clearTimeout(killer);
			for (const signal of STOP_SIGNALS) process.off(signal, forward);
			const state = code === 0 && !stopped && !interrupted ? "done" : "failed";
			let why = problem ?? err;
			if (stopped) why = "Stopped: it passed its time limit.";
			if (interrupted) why = `Stopped: the scheduler received ${interrupted}.`;
			writeFileSync(result, state === "done" ? out : `${out}\n---\nThe run failed.\n${why}\n`, { mode: 0o600 });
			done({ state, result, ...(interrupted ? { interrupted } : {}) });
		};
		child.on("error", (error) => finish(1, error.message));
		// A process Pi left behind can hold the pipes open, so do not wait for them for long.
		child.on("exit", (code) => {
			const drain = setTimeout(() => {
				child.stdout.destroy();
				child.stderr.destroy();
			}, 2000);
			child.once("close", () => {
				clearTimeout(drain);
				finish(code);
			});
		});
	});
}
