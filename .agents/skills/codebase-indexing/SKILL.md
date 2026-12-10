---
name: codebase-indexing
description: >-
  Index, synchronize, and query a project's codebase using pre-installed
  CodeGraph and Repomix binaries. Checks tool availability in the user's
  environment without installing packages or mutating host/MCP configuration,
  and guides the user with setup steps when required tools are missing.
---

# Codebase Indexing (CodeGraph + Repomix)

Maintain a dual indexing setup and **use these indexed artifacts as your primary context** to understand the project's full structure, architecture, and engineering before scanning individual files or running brute-force searches:
- **CodeGraph** (`.codegraph/`) as the primary source for structural symbol lookup, call paths, and dependency graphs.
- **Repomix** (`.codegraph/repomix-output.md` by default, or `repomix-output.md` at the repo root when `.codegraph/` does not exist) as the primary single-file Markdown snapshot of the repository's layout and implementation.

> **Execution order**: Always run **CodeGraph first** (when supported source files exist and `codegraph` is installed) and **Repomix second**. CodeGraph creates `.codegraph/.gitignore` (`*` / `!.gitignore`), so writing the Repomix snapshot to `.codegraph/repomix-output.md` keeps both local indexes inside `.codegraph/` and automatically ignored by Git without modifying the project's root `.gitignore`.

> **No-Install Guardrail**: This skill **never installs packages** (no `npm install` or auto-downloading via `npx`) and **never modifies host/MCP configuration** (such as `codegraph install`). It only checks whether `codegraph` and `repomix` are already available in the user's environment; if either tool is missing, the agent informs the user and provides step-by-step instructions for the user to install it themselves.

> **Local index rule**: both indexes are **local, persistent working artifacts**. Keep them on disk (never delete them during cleanup), but **do not version them**. CodeGraph's `.codegraph/.gitignore` automatically ignores everything inside `.codegraph/` (including `.codegraph/repomix-output.md`). Whenever Repomix writes outside `.codegraph/` (e.g., fallback root `repomix-output.md` or a custom `repomix.config.json` path), verify whether Git ignores it and advise the user to add it to `.gitignore` if untracked — never silently edit `.gitignore`.

Always check whether each tool is available and whether each index already exists before running indexing commands: **initialize** when missing, and **sync/update** when present.

## 0. Docs-Only / No-Supported-Source Mode

Before running any CodeGraph command, run a lightweight pre-check: glob for known source extensions (e.g. `*.ts, *.js, *.py, *.go, *.rs, *.java, *.cs, *.php, *.rb`) and common manifest files (`package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml`, `pom.xml`) at the repository root, excluding `node_modules/`, `.git/`, `dist/`, `build/`, `vendor/`, `.codegraph/`.

- **No candidate source files found** → the repo is docs-only. Skip CodeGraph entirely (do **not** create `.codegraph/`), mark CodeGraph `N/A`, and proceed to `## 2. Repomix`. Repomix is the primary index in docs-only mode.
- **Candidates exist** → proceed to `## 1. CodeGraph` Availability Check. If `codegraph init` later reports "No supported source files found" (or equivalent), mark CodeGraph `N/A`, skip `codegraph index`, and proceed to `## 2. Repomix`.

**Persistent index policy (always)**: an existing `.codegraph/` is never deleted. If `.codegraph/` exists from a prior run (e.g., the repo later gains source files), it is preserved and `codegraph sync` is attempted when the `codegraph` binary is available.

## 1. CodeGraph

### Availability Check (Read-Only)

Before running any CodeGraph command, check whether a `codegraph` binary is already available in the user's environment (on `PATH` via `command -v codegraph`, or project-local at `./node_modules/.bin/codegraph`):

- **If `codegraph` is NOT available**:
  - **Do NOT install it** and **do NOT auto-download packages via `npx` or run `codegraph install`**.
  - **Alert the user immediately** that CodeGraph indexing requires `codegraph` to be installed in their environment and that this part of the skill cannot run without it.
  - Guide the user to install and set up CodeGraph following its **official documentation** (verifying provenance before installing and running any optional MCP/IDE integration themselves):
    - Docs: https://colbymchenry.github.io/codegraph/
    - GitHub: https://github.com/colbymchenry/codegraph
    - npm: https://www.npmjs.com/package/@colbymchenry/codegraph
  - Let the user know they can re-invoke the agent once `codegraph` is available on `PATH` (or project-locally at `./node_modules/.bin/codegraph`).
  - Continue with Repomix (if installed) or plain reads, and clearly note that CodeGraph remains unindexed until the user installs it.

### Check & Initialize vs. Sync (Only When `codegraph` Is Available)

Perform a **two-part check** at the repository root: verify both that the `.codegraph/` directory exists **and** that the SQLite graph database inside it (`.codegraph/codegraph.db`) exists (`[ -d .codegraph ] && [ -s .codegraph/codegraph.db ]`):

- **If `.codegraph/` does NOT exist** — initialize and build the graph database:
  ```bash
  codegraph init
  codegraph index
  ```
- **If `.codegraph/` exists, but `.codegraph/codegraph.db` is missing or empty** — the directory alone is not a usable index; build the database (run `codegraph init` first if `.codegraph/` is empty or lacks configuration):
  ```bash
  codegraph index
  ```
- **If BOTH `.codegraph/` and `.codegraph/codegraph.db` exist** — always run incremental synchronization:
  ```bash
  codegraph sync
  ```
  Do not re-run `codegraph init` or a full `codegraph index` when both `.codegraph/` and `.codegraph/codegraph.db` are already present, unless the database is corrupted or major structural resets require a rebuild.

*(Use `./node_modules/.bin/codegraph` when installed project-locally instead of globally.)*

### Querying CodeGraph

Reach for CodeGraph before running brute-force `grep`/`find` across the codebase.

**CLI (preferred, always portable when the binary is installed):**

```bash
codegraph explore "<symbol names, file paths, or architectural question>"
```

**MCP tool (when the agent already exposes it):** the exposed name depends on the agent/harness, so **discover it instead of hardcoding one name**.

| Agent / Harness | Typical exposed name |
| :--- | :--- |
| **OpenCode** | `codegraph_codegraph_explore` — server key + tool name (`<server>_<tool>`) |
| **Claude Code** | `mcp__codegraph__codegraph_explore` — `mcp__<server>__<tool>` (may be `mcp__codegraph__explore` if the server registers the tool as `explore`) |
| **Other MCP clients** | Any tool whose name contains `codegraph` and `explore` (e.g., `*codegraph*explore*`) |

**Discovery rule**: list the tools available in the current agent and pick the match for CodeGraph exploration. If none is exposed, or you are unsure, **fall back to the CLI** (`codegraph explore`) rather than concluding that CodeGraph is unavailable. Never call a hardcoded MCP tool name that the current agent does not expose.

## 2. Repomix (Markdown Priority — Run After CodeGraph)

Always run Repomix **after Step 1 (CodeGraph)** finishes (or is skipped as `N/A`/unavailable), and prioritize **Markdown** (`--style markdown`) so the snapshot is readable by both humans and LLMs.

### Availability Check (Read-Only)

Before running Repomix, check whether a `repomix` binary is already available in the user's environment (`command -v repomix` or `./node_modules/.bin/repomix`):

- **If `repomix` is NOT available**:
  - **Do NOT install it** and **do NOT auto-download `repomix` via `npx`**.
  - **Alert the user immediately** that Repomix snapshot generation requires `repomix` to be installed in their environment and cannot run without it.
  - Guide the user to install Repomix following its **official documentation**, then re-invoke the agent once `repomix` is available on `PATH` (or project-locally at `./node_modules/.bin/repomix`):
    - Docs: https://repomix.com/
    - GitHub: https://github.com/yamadashy/repomix
    - npm: https://www.npmjs.com/package/repomix
  - Fall back to plain repository reads and note that Repomix is unavailable.

### Check & Create vs. Update (Only When `repomix` Is Available)

Determine the output path using this priority order, then run the installed `repomix` binary (or `./node_modules/.bin/repomix`) to create or refresh the snapshot:

1. **Existing `repomix.config.json`**: if `repomix.config.json` already configures an output path with `"style": "markdown"`, run `repomix` to update that configured file directly.
2. **Default (when `.codegraph/` and `.codegraph/.gitignore` exist)**: write inside `.codegraph/` so the snapshot is automatically ignored by Git:
   ```bash
   repomix --style markdown -o .codegraph/repomix-output.md
   ```
3. **Fallback (when `.codegraph/` does NOT exist — e.g., docs-only mode or `codegraph` unavailable)**: do **not** create `.codegraph/` artificially (an empty `.codegraph/` lacks `.codegraph/.gitignore` and misleads tools checking whether CodeGraph is initialized). Write to the repository root instead:
   ```bash
   repomix --style markdown -o repomix-output.md
   ```

**Git ignore check (advisory, read-only)**: whenever Repomix outputs outside `.codegraph/` (fallback root path or custom `repomix.config.json` path), check `git check-ignore -q <output-path>` inside Git repositories. If the output file is **not** ignored, explicitly advise the user to add `<output-path>` to `.gitignore` so generated snapshots stay out of version control (never silently modify `.gitignore`).

## 3. Maintenance & Verification

1. **Keep indexes fresh (CodeGraph → Repomix)**: Run `codegraph sync` first (when applicable/installed), then re-run the Repomix update command (`.codegraph/repomix-output.md`, or the configured/fallback path) after significant code changes, branch switches, or merges.
2. **Keep indexes local but persistent**: `.codegraph/` and the Repomix output are local code-intelligence artifacts. Never delete them during cleanup, and never version them. Rely on `.codegraph/.gitignore` when writing `.codegraph/repomix-output.md`; for any output outside `.codegraph/`, check `git check-ignore -q <path>` and advise the user to add it to `.gitignore` if missing (do not silently modify `.gitignore`).
3. **Verify**: Confirm `.codegraph/` responds to `codegraph explore` (when applicable) and the active Repomix Markdown file (`.codegraph/repomix-output.md`, fallback `repomix-output.md`, or configured `.md`) reflects the latest file tree.
