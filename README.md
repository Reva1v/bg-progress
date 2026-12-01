<div align="center">

<img src="assets/icon.png" width="96" height="96" alt="bg-progress">

# bg-progress

**A live side pane for Claude Code that shows every background command and subagent as a card with a real progress bar, rate and ETA.**

It reads the output files of your background jobs on the local machine, so it costs zero model tokens.

**English** · [Українська](README.uk.md) · [Русский](README.ru.md)

![License](https://img.shields.io/badge/license-MIT-blue)
![Claude Code](https://img.shields.io/badge/Claude%20Code-mod-D97757)
![Tokens](https://img.shields.io/badge/model%20tokens-0-brightgreen)
![Tests](https://img.shields.io/badge/tests-48%20passing-brightgreen)

</div>

---

<p align="center">
  <img src="docs/pane.png" width="420" alt="The bg-progress pane: cards for a build, a test run, a deploy and a script, grouped by project, each with a progress bar, rate and ETA">
</p>

> The interface is currently in Russian only (pane title «Фоновые задачи», buttons «■ Остановить» and «Весь лог», «идёт», «готово», «нет вывода»). The code, commands and docs are language-neutral.

## Features

| | |
|---|---|
| 📊 **Real progress bars** | Parses the latest `[N/M]`, `NN%` and tool-specific lines from a job's output: cargo, nextest, vitest, Playwright, Gradle, git, tqdm, pytest, ffmpeg, npm/pnpm, docker, winget, deploy steps and more. |
| ⏱ **Rate and ETA** | Items per minute over the last 10 minutes and the time left, once the total is known. |
| 🕓 **Typical duration** | For commands that print no progress, the bar is an estimate from the median of the last 5 successful runs of the same command in the same working directory (`обычно ~1м 6с`, or `дольше обычного` once it overruns). |
| 🎨 **Colour by command type** | Tests, build, git, dev server, deploy, network, plain script and agent each get their own colour and tag. |
| ⏸ **Stalled detection** | No output change for 5 minutes turns the card amber and shows `нет вывода 5м`. |
| 🔎 **Expandable cards** | Click a card to see the current phase (`тест: core::tests::case_72`), error count, the dev-server URL and the last output lines, or the latest actions of a subagent. |
| ■ **Stop and full log** | `■ Остановить` calls `TaskStop` for the job; `Весь лог` opens a second pane with the log tail and ▲ ▼ ✕ buttons. |
| ✅ **Finished list** | Completed jobs fold into one line (`✓ 4 готово · ✗ 1 упала`) that expands to durations and exit codes. |
| 📌 **Band above the prompt** | When the pane is closed, a line per job appears above the prompt; with more than two running jobs it collapses to one summary line (`▶ 3 задачи · 62% · ~5м`). |
| 🗂 **Project grouping** | Cards are grouped under the project taken from `cd <dir> &&` or the session's working directory, with headers once there is more than one project. |

<p align="center">
  <img src="docs/states.png" width="400" alt="Two cards: a stalled job with an amber frame and a job without progress output showing an estimated bar from past runs">
</p>

## Usage

The pane opens by itself when the session starts and whenever a background `Bash` or `PowerShell` command begins. Run something in the background and it appears on the right.

| Command | Action |
|---|---|
| `/bg-pane` | Open the «Фоновые задачи» pane on the right |
| `/bg-progress` | Show or hide the progress band above the prompt (toggle) |
| `/bg-watch <path> [label]` | Follow any log file in the pane, even one Claude Code did not start |

Click a card header to expand it. The expanded card has `■ Остановить` and `Весь лог`.

`/bg-watch` stores the list in `~/.claude/bg-progress-watch.json`, an array of `{ "path": "...", "label": "..." }`; the file is re-read every 10 seconds, so you can also edit it by hand:

```json
[
  { "path": "D:/logs/backfill.log", "label": "backfill" }
]
```

A watched log counts as finished when it contains `[exited with code N]` or a line starting with `=== Сводка`, `=== Итог` or `=== Summary`; it then leaves the watch list. Watched jobs have no stop button because Claude Code does not own the process.

## Installation

In a terminal Claude Code session:

```
/plugin install bg-progress --marketplace Reva1v/bg-progress
```

Answer `y` to `Add marketplace?`, then choose a scope. From a shell:

```
claude plugin install bg-progress --marketplace Reva1v/bg-progress
```

`Reva1v/bg-progress` is the GitHub repository that holds this mod. The hooks start working in that session right away.

To try it from a local folder without installing:

```
claude --plugin-dir /path/to/bg-progress
```

## How the parsing works

Every 2 seconds the mod checks each running job. The output file is `<TEMP>/claude/<project>/<session>/tasks/<id>.output`; if the command redirected stdout (`> file`, `>> file`, `&> file`, in PowerShell also `*> file`, `| Out-File`, `| Tee-Object`), that log is read instead. Only the last 64 KB are read, and a file that did not grow since the previous check is skipped.

| Source | What it recognises |
|---|---|
| Counters | `[12/45]` (our scripts, docker `#5 [3/7]`, Playwright), a single `NN%` or `(n/m) NN%` per line |
| Rust | `cargo nextest` (`Starting N tests`, `PASS [..] ( n/m)`), `cargo test` (`running N tests`), `Building [===>] n/m`, `Compiling`, `Finished`, tauri bundles |
| JS | vitest files and totals, Playwright `Running N tests`, vite, Next.js `Generating static pages (n/m)`, pnpm and npm |
| Other | Gradle tasks, git `Receiving objects: 42% (n/m)` and `Rebasing (n/m)`, tqdm, pytest `[ 42%]`, ffmpeg frames, winget, docker steps, deploy steps marked `==> step` |
| Status | exit code from `[exited with code N]`, `[killed]`, `error:` / `npm ERR!` / `FAIL` lines counted as errors, a dev-server `http://localhost:…` URL |

When several matches exist the last one in the output wins. A job with no recognisable progress still shows its phase and elapsed time, plus the typical-duration estimate when the same command has finished successfully before. Durations are kept in the mod's own storage (`$.store`).

## Performance

No model is called: the mod only reads local files and draws the pane, so it consumes zero tokens. The author measured the load with 3 to 4 jobs running, including ones with heavy output: it stays within noise of Claude Code itself, about 4% of one core for the whole Claude Code process, which is 0.28% of a 16-core CPU. These are the author's measurements on one machine, not a guarantee.

## Architecture

Hooks on `tool.call` register new background jobs, a 2-second poll reads their output, `analyze()` turns text into progress, and two `ui.render` hooks draw the pane and the band.

```mermaid
flowchart LR
  A["tool.call hooks<br/>Bash / PowerShell"] --> S[("plugin state<br/>jobs, history")]
  B["agent.list +<br/>agent tool calls"] --> S
  P["poll every 2 s"] --> F["output file<br/>or redirected log"]
  F --> N["analyze()<br/>progress.ts"]
  N --> S
  S --> R1["Pane<br/>Фоновые задачи"]
  S --> R2["AbovePrompt<br/>band"]
  R1 --> L["Pane: full log"]
```

| Layer | Technologies |
|---|---|
| Mod runtime | Claude Code mod hooks (`hooks/hooks.json` loads `register.tsx`), TypeScript, JSX through `$.ui.resolve` |
| Parsing | Plain regular expressions in `hooks/analyze.ts` and `hooks/progress.ts` |
| State | `atom`, `read`, `update` from `claude-code`; durations in `$.store` |
| Tests | `claude plugin test` (48 tests in 4 files) |

## Project layout

```
.claude-plugin/
  plugin.json          manifest: name, version, license
  marketplace.json     makes this repository an installable marketplace
hooks/
  hooks.json           names the hooks module
  register.tsx         hooks, pane, band, commands, polling
  analyze.ts           output parser: tools, phases, errors, URL
  progress.ts          bar, rate/ETA, categories, stall, grouping helpers
  *.test.ts            unit tests for the parser and helpers
types/index.d.ts       Job and plugin state types
assets/icon.png        icon
docs/                  screenshots used in this README
```

## Development

```bash
claude plugin validate .   # manifest, marketplace and hooks module
claude plugin test .       # runs hooks/*.test.ts against the engine
```

Edit files and the running session reloads the hooks module (launch it with `claude --plugin-dir .` to develop in place).

## License

[MIT](LICENSE) © bg-progress contributors
