// Scheduled tasks on disk, and the locks that keep one scheduler and one writer
// at a time. A lock is a Linux abstract socket: the kernel drops it when its
// process dies, so a crash never leaves a stale lock behind.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const failure = (code, message) => Object.assign(new Error(message), { code });

export const scheduleDir = (home) => join(home, "schedule");
const file = (home) => join(scheduleDir(home), "tasks.json");

// Resolves to a release function, or undefined when another process holds it.
export function lock(home, name) {
	if (process.platform !== "linux") throw failure("unsupported", "Scheduled tasks need Linux.");
	// The real path: two spellings of one home must meet at one lock.
	mkdirSync(home, { recursive: true });
	const key = createHash("sha256").update(realpathSync(home)).digest("hex").slice(0, 32);
	return new Promise((done, reject) => {
		const server = createServer();
		server.once("error", (error) => (error.code === "EADDRINUSE" ? done(undefined) : reject(error)));
		server.listen(`\0iria-${key}-${name}`, () => {
			server.unref();
			done(() => new Promise((closed) => server.close(closed)));
		});
	});
}

export function read(home) {
	let text;
	try {
		text = readFileSync(file(home), "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return { tasks: [] };
		throw error;
	}
	try {
		const data = JSON.parse(text);
		if (Array.isArray(data?.tasks)) return data;
	} catch {}
	throw failure("store", `${file(home)} is not readable; fix or move it.`);
}

// Changes the stored data under the lock; a throwing `change` writes nothing.
export async function update(home, change) {
	mkdirSync(scheduleDir(home), { recursive: true, mode: 0o700 });
	let release;
	for (let attempt = 0; !(release = await lock(home, "store")); attempt++) {
		if (attempt === 200) throw failure("busy", "The task store is in use.");
		await sleep(25);
	}
	try {
		const data = read(home);
		const result = change(data);
		const temporary = `${file(home)}.${process.pid}.tmp`;
		writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
		renameSync(temporary, file(home));
		return result;
	} finally {
		await release();
	}
}
