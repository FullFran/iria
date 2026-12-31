// Tells a person opening a session that scheduled results are waiting. Saying so
// does not mark them read; `iria schedule show` does.
import { read } from "./store.mjs";

export default function notice(pi, { env = process.env } = {}) {
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI || env.IRIA_UNATTENDED === "1" || !env.PI_CODING_AGENT_DIR) return;
		let tasks;
		try {
			({ tasks } = read(env.PI_CODING_AGENT_DIR));
		} catch (error) {
			return ctx.ui.notify(`Scheduled tasks: ${error.message}`, "warning");
		}
		const unread = tasks
			.map((task) => ({ name: task.name, count: task.runs.filter((r) => !r.seen && (r.state === "done" || r.state === "failed")).length }))
			.filter((task) => task.count > 0);
		if (unread.length === 0) return;
		const total = unread.reduce((sum, task) => sum + task.count, 0);
		ctx.ui.notify(`Unread scheduled results: ${total} (${unread.map((t) => t.name).join(", ")}). Read with: iria schedule show <name>`, "info");
	});
}
