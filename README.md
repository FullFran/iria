# iria

Iria, Fran's personal [Pi](https://pi.dev) agent (formerly pifran). It is the same idea as Gentle Shell, but small and personal:

- **Engine:** a pinned `@earendil-works/pi-coding-agent`, installed as a dependency.
- **Package:** this repository is a Pi package (`package.json` → `pi`), so `extensions/`, `themes/`, `prompts/` and `skills/` load on every run.
- **Launcher:** `bin/iria.mjs` sets `PI_CODING_AGENT_DIR` to an isolated home (`~/.iria/agent`), so credentials, sessions and settings never mix with Gentle Shell or another Pi.

## Install

Install into a dedicated prefix. A plain `npm i -g` would also work, but a separate prefix keeps the bundled `pi` out of your `PATH`.

```sh
npm i -g --prefix ~/.local/share/iria github:FullFran/iria
ln -s ~/.local/share/iria/bin/iria ~/.local/bin/iria
```

From a local checkout, add `--install-links` and pass the path instead of `github:…`.

### Orca

Orca launches each agent by its command name. `iria` uses the OMP row:

```sh
ln -s ~/.local/share/iria/bin/iria ~/.local/bin/omp
```

When Orca provides `ORCA_OMP_STATUS_EXTENSION`, iria loads it so the Orca sidebar shows the agent state.

## Usage

```sh
iria                      # interactive session
iria -p "summarize this"  # print mode
iria install npm:pkg      # Pi subcommands run inside the iria home
```

| Variable | Effect |
|---|---|
| `IRIA_HOME` | Overrides the home directory (default `~/.iria/agent`). |
| `PIFRAN_HOME` | Old name of `IRIA_HOME`, still honoured when `IRIA_HOME` is unset. |

## Migrating from pifran

The package also installs a `pifran` command that runs the same launcher. While `~/.iria/agent` does not exist, iria keeps using an existing `~/.pifran/agent` and prints a warning. Move it once to finish:

```sh
mv ~/.pifran ~/.iria
```

## Behaviour

- **Date:** the model is told today's date (the machine's time zone, so set `TZ` on a server that runs in UTC).
- **Loaded tools:** when `tool_search` misses a tool the model already has, the result names it.
- **Interrupted calls:** if a session is cut in the middle of a tool call that may change something, the model is told it may have happened and to check before repeating it.
- **Questions:** the `question` tool lets the model ask with choices or a typed answer. Without a terminal, or after 5 minutes, it fails with no answer.

## Scheduled tasks

A task is a prompt and a time. There is no iria daemon: a systemd user timer runs `iria schedule tick` once a minute, which runs what is due and exits. Linux only.

```sh
iria schedule add --name digest --prompt "Summarize today's unread mail." --weekdays 08:00
iria schedule install                         # writes the units, then prints:
systemctl --user daemon-reload
systemctl --user enable --now iria-schedule.timer
loginctl enable-linger                        # only on a server nobody logs into
```

| Command | What it does |
| --- | --- |
| `add --name N --prompt P <when>` | `--prompt-file path` also works. `<when>`: `--hourly <minute>`, `--daily HH:MM`, `--weekdays HH:MM` or `--weekly mon@HH:MM` |
| `list` | Next run, last state and unread results; warns with `scheduler_idle` when the timer is not running |
| `show <task>` | The task, its last runs and its latest result; marks them read |
| `edit`, `pause`, `resume`, `remove` | Change a task (by name or id) |
| `run <task>` | Run it now, unattended |

**Nobody is there during a run.** It can search the web, use MCP tools that declare themselves read-only, read the run's work folder (`<home>/schedule/work`) and the `skills/` and `prompts/` folders of iria and its home, and write new files in the work folder. Everything else is refused at once: any other file, the shell, editing, `codemode`, `fetch_content`, and MCP tools that change something (memory writes too) or take a file path. The answer lists what is left for you to do.

**Rules:** at most one run per task per hour and 10 active tasks. One run at a time; a time that comes while its task is still running is skipped. After downtime only the latest missed time runs, marked `late`, if it is less than the period old (24 hours at most). A task pauses itself after 5 results in a row nobody read. A run is stopped after 30 minutes.

Results are in `<home>/schedule/results`, their sessions in `<home>/schedule/sessions`. A new session tells you how many results are unread. The timer does not get your shell's variables: it gets `IRIA_HOME`, `PATH` and `TZ` as they were at `install`. An MCP server that reads a token from the environment works with `run` and fails under the timer until you add the variable, as a `NAME=value` line, to `<home>/schedule.env`:

```sh
install -m 600 /dev/null ~/.iria/agent/schedule.env   # then edit it
```

The unit only points at that file, so no secret is written into it. Run `install` again if you installed the units before this file existed.

## Notion

`extensions/notion.ts` connects the official Notion MCP server (`https://mcp.notion.com/mcp`) with `deferred` exposure. Sign in once from a session with `/mcp login notion`.

## Customize

Add files and reinstall:

- `extensions/*.ts`: Pi extensions (see Pi's `docs/extensions.md`).
- `themes/*.json`: themes; select one with `/settings` or `--use-theme`.
- `prompts/*.md`: prompt templates.
- `skills/<name>/SKILL.md`: skills.

Pi itself is pinned in `package.json`. Bump the version there to upgrade it.
