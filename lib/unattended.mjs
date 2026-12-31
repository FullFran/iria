// The rule for a scheduled run: with nobody there nothing is approved and
// nothing waits. Reads are limited to the run's work folder and the skill and
// prompt folders iria loads; a new file can be prepared in the work folder; the
// rest is refused at once and the model reports it as pending. There is no
// shell (a command line cannot be checked reliably) and no codemode (its model
// calls do not pass through this check). Only active when the scheduler sets
// IRIA_UNATTENDED=1.
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));

const ALWAYS = new Set(["tool_search", "web_search", "get_search_content"]);
const PATH_TOOLS = new Set(["read", "grep", "find", "ls"]);
// Arguments by which a tool other than Pi's own would name a local file.
const PATH_ARGUMENT = /^(paths?|files?|file_?path|dir|directory|cwd|root)$/i;
// A second check inside the folders a run may read.
const SECRET_NAMES = new Set([
	...["auth.json", "mcp-auth.json", "mcp.json", "models.json", "web-search.json", "schedule.env"],
	...[".netrc", ".npmrc", ".git-credentials", "hosts.yml"],
]);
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

// Skills and prompts can be links (a dotfiles manager makes them), so each
// linked entry counts as part of its folder.
function folder(path) {
	if (!existsSync(path)) return [];
	const linked = readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isSymbolicLink());
	return [path, ...linked.map((entry) => join(path, entry.name))].filter(existsSync).map((entry) => realpathSync(entry));
}

const holdsSecret = (path) =>
	statSync(path, { throwIfNoEntry: false })?.isDirectory() === true &&
	readdirSync(path, { recursive: true }).some((entry) => isSecret(join(path, entry)));

export default function unattended(pi, { env = process.env, userHome = homedir(), packageRoot = PACKAGE_ROOT } = {}) {
	if (env.IRIA_UNATTENDED !== "1") return;
	const agentDir = resolve(env.PI_CODING_AGENT_DIR ?? join(userHome, ".iria", "agent"));
	const workDir = join(agentDir, "schedule", "work");
	const roots = () => [
		real(workDir),
		...[agentDir, packageRoot].flatMap((base) => [...folder(join(base, "skills")), ...folder(join(base, "prompts"))]),
	];

	function readable(tool, input, cwd) {
		const asked = target(input.path, cwd, userHome);
		const path = real(asked);
		if (isSecret(asked) || isSecret(path) || !roots().some((root) => within(root, path))) return false;
		// grep prints what it finds, hidden files included.
		return tool !== "grep" || !holdsSecret(path);
	}

	// A new file inside the work folder, never a hidden one, through no link: a
	// link, even to something that does not exist yet, would write elsewhere.
	function creatable(input, cwd) {
		if (typeof input.path !== "string") return false;
		const path = target(input.path, cwd, userHome);
		const base = [workDir, real(workDir)].find((folderPath) => within(folderPath, path));
		if (!base || CONTEXT_FILES.has(basename(path).toLowerCase())) return false;
		const parts = relative(base, path).split(sep);
		if (parts.some((part) => part.startsWith("."))) return false;
		let current = base;
		for (const part of parts) {
			current = join(current, part);
			const found = lstatSync(current, { throwIfNoEntry: false });
			if (!found) return true;
			if (found.isSymbolicLink()) return false;
		}
		return false;
	}

	function allowed(event, ctx) {
		const { toolName, input = {} } = event;
		if (ALWAYS.has(toolName)) return true;
		if (PATH_TOOLS.has(toolName)) return readable(toolName, input, ctx.cwd);
		if (toolName === "write") return creatable(input, ctx.cwd);
		const local = Object.entries(input).some(([key, value]) => PATH_ARGUMENT.test(key) || String(value).startsWith("file:"));
		if (local) return false;
		return pi.getAllTools().find((tool) => tool.name === toolName)?.annotations?.readOnlyHint === true;
	}

	pi.on("tool_call", (event, ctx) => (allowed(event, ctx) ? undefined : { block: true, reason: BLOCKED }));
	pi.on("before_agent_start", (event) => {
		event.systemPromptOptions.sections.unattended_run = PROMPT;
	});
}
