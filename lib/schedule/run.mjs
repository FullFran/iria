// One scheduled run: Pi in print mode with nobody there. The prompt goes in on
// stdin, so it is never read as options or files and never shows in `ps`.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildArgs } from "../args.mjs";
import { scheduleDir } from "./store.mjs";

const TIMEOUT_MS = 30 * 60_000;
const ERROR_TAIL = 4000;

export function runPi(home, task, at, { cli, root, env = process.env, timeoutMs = TIMEOUT_MS, killAfterMs = 10_000 }) {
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
		child.stdin.end(prompt);
		const timer = setTimeout(() => {
			stopped = true;
			child.kill("SIGTERM");
			killer = setTimeout(() => child.kill("SIGKILL"), killAfterMs);
		}, timeoutMs);

		const finish = (code, problem) => {
			clearTimeout(timer);
			clearTimeout(killer);
			const state = code === 0 && !stopped ? "done" : "failed";
			const why = stopped ? "Stopped: it passed its time limit." : (problem ?? err);
			writeFileSync(result, state === "done" ? out : `${out}\n---\nThe run failed.\n${why}\n`, { mode: 0o600 });
			done({ state, result });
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
