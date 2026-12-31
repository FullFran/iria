// `iria schedule install`: a systemd user timer is what calls `tick`, so iria
// itself stays a program that runs and exits.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SERVICE = "iria-schedule.service";
const TIMER = "iria-schedule.timer";

// systemd reads `%` as a specifier and, in ExecStart, `$` as a variable.
const quote = (value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
const argument = (value) => quote(value).replace(/\$/g, "$$$$");

export function install({ home, env, userHome, node, bin, out }) {
	const dir = join(env.XDG_CONFIG_HOME || join(userHome, ".config"), "systemd", "user");
	// The service does not get the shell's environment; keep what a run needs.
	const variables = { IRIA_HOME: resolve(home), PATH: env.PATH, TZ: env.TZ };
	const environment = Object.entries(variables)
		.filter(([, value]) => value)
		.map(([name, value]) => `Environment=${quote(`${name}=${value}`)}`);
	const service = [
		"[Unit]",
		"Description=Run due iria scheduled tasks",
		"",
		"[Service]",
		"Type=oneshot",
		...environment,
		// For variables a run needs, tokens included. Optional, and the person's.
		`EnvironmentFile=-${join(resolve(home), "schedule.env").replace(/%/g, "%%")}`,
		`ExecStart=${[node, bin, "schedule", "tick"].map(argument).join(" ")}`,
		"",
	];
	const timer = [
		"[Unit]",
		"Description=Check for due iria scheduled tasks",
		"",
		"[Timer]",
		"OnCalendar=*-*-* *:*:00",
		"AccuracySec=10s",
		"",
		"[Install]",
		"WantedBy=timers.target",
		"",
	];
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, SERVICE), service.join("\n"));
	writeFileSync(join(dir, TIMER), timer.join("\n"));
	out(`Wrote ${join(dir, SERVICE)} and ${join(dir, TIMER)}. To start it:
  systemctl --user daemon-reload
  systemctl --user enable --now ${TIMER}
On a server nobody logs into, also run once: loginctl enable-linger
A run does not get your shell's variables. Put the ones it needs, tokens included, as NAME=value lines in
${join(resolve(home), "schedule.env")}, a file of yours with mode 600.
Times use the service's time zone (TZ, else the machine's). Run install again after moving iria or Node.`);
}
