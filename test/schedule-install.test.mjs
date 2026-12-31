import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import notice from "../lib/schedule/notice.mjs";
import { add, runNow } from "../lib/schedule/scheduler.mjs";
import { fakePi } from "./fake-pi.mjs";

let root;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "iria-install-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("install writes a user service and timer that call tick", () => {
	const bin = fileURLToPath(new URL("../bin/iria.mjs", import.meta.url));
	const home = join(root, "a home 100%");
	const env = { ...process.env, MAIL_TOKEN: "s3cret", IRIA_HOME: home, XDG_CONFIG_HOME: join(root, "config"), TZ: "Europe/Madrid" };
	const out = execFileSync(process.execPath, [bin, "schedule", "install"], { env, encoding: "utf8", timeout: 30_000 });
	const unit = (name) => readFileSync(join(root, "config", "systemd", "user", name), "utf8");
	const service = unit("iria-schedule.service");
	assert.match(service, /^Type=oneshot$/m);
	assert.ok(service.includes(`ExecStart="${process.execPath}" "${bin}" "schedule" "tick"`), service);
	assert.ok(service.includes(`"IRIA_HOME=${join(root, "a home 100%%")}"`), service);
	assert.ok(service.includes(`"TZ=Europe/Madrid"`), service);
	// Secrets stay out of the unit: it only points at a file the person owns.
	assert.ok(service.includes(`EnvironmentFile=-${join(root, "a home 100%%", "schedule.env")}\n`), service);
	assert.match(unit("iria-schedule.timer"), /^OnCalendar=/m);
	assert.doesNotMatch(service, /s3cret/);
	assert.match(out, /systemctl --user enable --now iria-schedule\.timer/);
});

const startSession = async (ctx = {}, env = { PI_CODING_AGENT_DIR: join(root, "home") }) => {
	const pi = fakePi();
	notice(pi, { env });
	const notes = [];
	await pi.emit("session_start", {}, { hasUI: true, ui: { notify: (text) => notes.push(text) }, ...ctx });
	return notes;
};

test("an attended session says how many scheduled results are unread", async () => {
	const home = join(root, "home");
	assert.deepEqual(await startSession(), []);
	await add(home, { name: "digest", prompt: "go", schedule: { kind: "daily", time: "09:00" } }, Date.now);
	await runNow(home, "digest", { now: Date.now, execute: async () => ({ state: "done" }) });
	const notes = await startSession();
	assert.equal(notes.length, 1);
	assert.match(notes[0], /1 .*digest/);
	assert.deepEqual(await startSession({ hasUI: false }), []);
	assert.deepEqual(await startSession({}, { PI_CODING_AGENT_DIR: home, IRIA_UNATTENDED: "1" }), []);
});
