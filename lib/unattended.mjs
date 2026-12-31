// The rule for a scheduled run: with nobody there nothing is approved and
// nothing waits. Reading, searching and preparing a new file go through; the
// rest is refused at once and the model reports it as pending. Credential files
// cannot be read, and there is no shell: a command line cannot be checked
// reliably. Only active when the scheduler sets IRIA_UNATTENDED=1.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ALWAYS = new Set(["tool_search", "codemode", "web_search", "get_search_content"]);
const PATH_TOOLS = new Set(["read", "grep", "find", "ls"]);
const SECRET_NAMES = new Set(["auth.json", "mcp-auth.json", "mcp.json", ".netrc", ".npmrc"]);
const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg"]);
// Pi reads these as instructions, so writing one would steer later runs.
const CONTEXT_FILES = new Set(["agents.md", "agents.override.md", "claude.md"]);

const BLOCKED =
	"Not done: this is a scheduled run and nobody is here to approve it. Do not try another way. Prepare what you can and end your answer with what is left, ready for the person to approve.";

const PROMPT =
	"This is a scheduled run: nobody is watching and nobody can answer. Do what only reads, searches or prepares. Anything that sends, deletes or changes something will be refused; prepare it and list it at the end of your answer as ready and waiting for approval. Your final answer is what the person will read.";

const within = (parent, child) => {
	const path = relative(parent, child);
	return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
};

// Follows links as far as the path exists, so a link cannot hide where it goes.
function real(path) {
	if (existsSync(path)) return realpathSync(path);
	const parent = dirname(path);
	return parent === path ? path : join(real(parent), basename(path));
}

// The same spellings Pi accepts for a path.
function target(input, cwd, userHome) {
	let path = String(input ?? ".").replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ").replace(/^@/, "");
	if (path === "~" || path.startsWith("~/")) path = join(userHome, path.slice(2));
	else if (path.startsWith("file://")) path = fileURLToPath(path);
	return resolve(cwd, path);
}

const isSecret = (path) => {
	const parts = path.split(sep);
	const name = parts.at(-1);
	return SECRET_NAMES.has(name) || name === ".env" || name.startsWith(".env.") || parts.some((part) => SECRET_DIRS.has(part));
};

export default function unattended(pi, { env = process.env, userHome = homedir() } = {}) {
	if (env.IRIA_UNATTENDED !== "1") return;
	const protectedPlaces = [env.PI_CODING_AGENT_DIR, join(userHome, ".ssh")].filter(Boolean);

	function readable(tool, input, cwd) {
		const asked = target(input.path, cwd, userHome);
		return [asked, real(asked)].every((path) => {
			if (isSecret(path)) return false;
			// A search of a folder above the credentials would read them.
			return tool !== "grep" || !protectedPlaces.some((place) => within(path, real(place)));
		});
	}

	// A new file inside the run's own folder, never a hidden one.
	function creatable(input, cwd) {
		if (typeof input.path !== "string") return false;
		const path = real(target(input.path, cwd, userHome));
		const inside = relative(real(cwd), path);
		if (CONTEXT_FILES.has(basename(path).toLowerCase())) return false;
		return within(real(cwd), path) && !existsSync(path) && !inside.split(sep).some((part) => part.startsWith("."));
	}

	function allowed(event, ctx) {
		const { toolName, input = {} } = event;
		if (ALWAYS.has(toolName)) return true;
		if (PATH_TOOLS.has(toolName)) return readable(toolName, input, ctx.cwd);
		if (toolName === "write") return creatable(input, ctx.cwd);
		return pi.getAllTools().find((tool) => tool.name === toolName)?.annotations?.readOnlyHint === true;
	}

	pi.on("tool_call", (event, ctx) => (allowed(event, ctx) ? undefined : { block: true, reason: BLOCKED }));
	pi.on("before_agent_start", (event) => {
		event.systemPromptOptions.sections.unattended_run = PROMPT;
	});
}
