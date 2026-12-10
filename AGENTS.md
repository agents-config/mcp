# AGENTS.md

Architectural and engineering governance guide for AI agents working in the **`@agents-config/mcp`** (`agents-mcp`) repository.

---

## 1. Engineering Governance & Agent Orchestration

### 1.1 Developer Model Policy (Mandatory)

Whenever the user instructs an agent to dispatch or coordinate **developers** (implementation subagents/workers) to execute tasks in this project:

| Coordinator Agent | Mandatory Model for Developers |
| :---------------- | :----------------------------- |
| **Antigravity**   | `Gemini 4 Hydrogen`            |
| **OpenCode**      | `NVIDIA Nemotron 3.5 Super VL` |

### 1.2 Workflow & Traceability

- **Backlog & Demand:** [`workflow/BACKLOG.md`](./workflow/BACKLOG.md) is the source of truth for prioritization and acceptance criteria. Every status or column change must stay synchronized with the `agents-mcp` Trello board (when operating via the Trello MCP server: `.agents/plugins/trello`).
- **Trello Checklists (Mandatory):** Whenever creating or updating a Trello card, agents must always create native **Trello checklists** on the card for acceptance criteria and any other actionable list whose items are verified as steps to fulfill or complete a deliverable (instead of leaving them only as Markdown checkboxes inside the card description). Keep checklist item states synchronized with [`workflow/BACKLOG.md`](./workflow/BACKLOG.md).
- **Spec-Driven Workflow:** Non-trivial changes follow `workflow/<slug>/` (`SPEC.md`, `PLAN.md`, `TASKS.md`) and the local skills in [`.agents/skills/`](./.agents/skills/).
- **Immutable ADRs:** Significant architectural decisions must be recorded in [`docs/decisions/`](./docs/decisions/README.md) (`NNNN-<slug>.md`). Never edit the intent of an accepted ADR; create a new ADR to supersede it.
- **Code Navigation:** This repository uses dual local indexing: CodeGraph (`.codegraph/`) and Repomix (`.codegraph/repomix-output.md`, configured via [`repomix.config.json`](./repomix.config.json) and auto-ignored by `.codegraph/.gitignore`). Prefer `codegraph_explore` / `codegraph explore` before broad manual searches. The [`index-update.sh`](./index-update.sh) script runs `codegraph sync` first and then runs `repomix`.
- **Language:** The CLI interface (`stdout`/`stderr`, error messages, prompts), repository instructions (`AGENTS.md`), and public documentation (`README.md`, `spec/`) use **`en-US`**. Internal workflow artifacts (`workflow/`) may be kept in `pt-BR`.

---

## 2. Product Overview

**`@agents-config/mcp`** (binary `agents-mcp`) is an open specification and CLI compiler for managing **Model Context Protocol (MCP)** servers from a single source of truth — `.agents/mcp.json` (project scope) or `~/.agents/mcp.json` (global scope) — compiling native configurations **non-destructively** for multiple AI agents:

- **Supported agents (7):** `claude-code`, `cursor`, `vscode`, `opencode`, `windsurf`, `zed`, `antigravity`.
- **Normative basis:** **Agent Plugins MCP 1.0.0** (`https://agent-plugins.org/schemas/1.0.0/mcp.schema.json`), with canonical transports `stdio`, `streamable-http`, and `sse` ([ADR-0010](./docs/decisions/0010-adopt-agent-plugins-mcp-schema.md)).
- **Standard plugins:** `add` and `sync` materialize `.agents/plugins/<name>/` (`plugin.json`, `mcp.json`, and — when `antigravity` is among the targets — `mcp_config.json`).

---

## 3. Tech Stack & Essential Commands

- **Runtime:** Node.js `>= 22` (`"type": "module"`, ESM).
- **Language:** TypeScript 7 (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `verbatimModuleSyntax`, `moduleResolution: "bundler"`). Uses the `$/` path alias relative to `tsconfig.json` without `baseUrl` ([ADR-0009](./docs/decisions/0009-typescript-7-removes-baseurl.md)).
- **Bundler:** `tsup` (esbuild) outputs a single ESM executable at `dist/index.js` with `#!/usr/bin/env node` shebang and no `.d.ts` declarations ([ADR-0003](./docs/decisions/0003-bundler-tsup.md)). Runtime dependencies are inlined into the single bundle (`noExternal`); the published manifest has zero `dependencies` ([ADR-0008](./docs/decisions/0008-packaging-and-runtime-floor.md)).
- **Core libraries:** `citty` (CLI), `@clack/prompts` (interactive UI), `zod` v4 (canonical schema), `jsonc-parser` (comment-preserving AST edits), `string-argv`.
- **Testing & formatting:** Vitest + `@vitest/coverage-v8` (thresholds on `src/core/**` and `src/adapters/**`: 80% lines, 80% functions, 75% branches) and Prettier (`semi: false`, `singleQuote: true`, `trailingComma: "all"`, `tabWidth: 2`).

### Essential Commands

```bash
npm run verify        # Full gate: typecheck + format:check + test + build
npm run typecheck     # tsc --noEmit
npm run test          # vitest run
npm run format        # prettier --write .
npm run format:check  # prettier --check .
npm run build         # tsup -> dist/index.js
```

> **CI (`.github/workflows/ci.yml`):** Runs `npm run verify` on Linux (Node 22, 24, 26) and `typecheck` + `npx vitest run tests/core tests/adapters` on Windows (Node 22). All code and tests must pass from a **clean checkout** (without a pre-existing `dist/`) and remain compatible with both **Linux and Windows**.

---

## 4. Code Architecture (`src/`)

- **`src/index.ts`**: `citty` entrypoint, global flag normalization (`-g`/`--global`, `-y`/`--yes`, `--agents`, `--dry-run`) before or after the subcommand, and UI selection (`Clack` on TTY vs `Auto` on `--yes`/`CI`).
- **`src/config.ts`**: Canonical constants (`DEFAULT_SCHEMA_URL`, `STATE_VERSION = 2`, `AGENT_ORDER`, `SERVER_NAME_PATTERN`).
- **`src/core/schema.ts`**: Zod 4 schemas (`CanonicalMcpConfigSchema`, `StdioServerSchema`, `StreamableHttpServerSchema`, `SseServerSchema`, `AgentIdSchema`).
- **`src/core/context.ts`**: `RuntimeContext` (`cwd`, `homeDir`, `platform`, `env`, `isTTY`) — the single place where process environment globals are read.
- **`src/core/store.ts`**: Reading and writing the canonical `.agents/mcp.json` file.
- **`src/core/state.ts` & `src/core/portable-path.ts`**: Deterministic lockfile `.agents/mcp-lock.json` (`version: 2`) and portable path utilities.
- **`src/core/plugins.ts`**: Generation, adoption, and safe cleanup of `.agents/plugins/<name>/`.
- **`src/core/env.ts`**: `.env` / `.env.example` precedence, secret detection/extraction, and `0600` permissions.
- **`src/core/placeholder.ts`**: Environment variable syntax translation across agents (`${VAR}`, `${env:VAR}`, `{env:VAR}`).
- **`src/core/fs-atomic.ts` & `src/core/gitignore.ts`**: Atomic file writes and automatic `.env` protection in `.gitignore`.
- **`src/adapters/`**: Implementation of the 7 adapters (`claude-code`, `cursor`, `vscode`, `opencode`, `windsurf`, `zed`, `antigravity`), plus `types.ts`, `shared.ts`, and `index.ts`.
- **`src/commands/`**: Subcommands (`init`, `import`, `add`, `sync`, `remove`, `list`, `doctor`) and I/O orchestration layer.
- **`src/sources/`**: Source resolvers for `add` (`direct`, `github`, `http`, `registry`).
- **`src/ui/`**: `PromptUi` interface with interactive (`prompts.ts`) and non-interactive (`auto.ts`) implementations.

---

## 5. Architectural Invariants (Non-Negotiable Rules)

1. **Pure Adapters & Injected `RuntimeContext` ([ADR-0004](./docs/decisions/0004-runtime-context-and-pure-compilers.md)):**
   - Adapters in `src/adapters/` never access `process.cwd()`, `os.homedir()`, `process.platform`, `process.env`, filesystem writes, or `console.*`.
   - All environment data enters via `RuntimeContext` / `AdapterContext`; all file I/O stays in the command layer (`src/commands/`).
   - Purity and round-trip contracts for all adapters are enforced in [`tests/adapters/contract.test.ts`](./tests/adapters/contract.test.ts).

2. **Non-Destructive In-Place Compilation ([ADR-0006](./docs/decisions/0006-non-destructive-compilation.md), [ADR-0013](./docs/decisions/0013-non-destructive-antigravity-and-additive-sync-targets.md)):**
   - Native agent files are updated in place using `jsonc-parser` (AST), preserving JSONC comments, unrelated keys (e.g. VS Code `inputs`), and manual user entries.
   - The CLI never deletes or moves native agent files and never adds them to `.gitignore` automatically.

3. **Explicit Storage Layout ([ADR-0012](./docs/decisions/0012-adapter-storage-layout.md)):**
   - Each adapter declares `capabilities.layout` as `'single-file'` or `'per-plugin'` (`antigravity`).

4. **Secret Hygiene ([ADR-0007](./docs/decisions/0007-env-and-secrets.md)):**
   - Literal secret values must never be written to `.agents/mcp.json` or native files, nor printed in logs, error messages, or `--dry-run` output.
   - Automatic secret extraction in `add` is strictly opt-in (`--extract-secrets`).
   - `.env` must be written with `0600` permissions and protected in `.gitignore`, without overwriting existing keys.

5. **Authoritative Source, Additive Targets & Portable Lockfile ([ADR-0013](./docs/decisions/0013-non-destructive-antigravity-and-additive-sync-targets.md), [ADR-0014](./docs/decisions/0014-mcp-lock-and-authoritative-sync.md), [ADR-0015](./docs/decisions/0015-portable-mcp-lock.md)):**
   - `.agents/mcp.json` is always authoritative; `.agents/mcp-lock.json` (`version: 2`) records managed state but never blocks what is declared in the canonical config.
   - `sync --agents <list>` is additive over `state.targets`.
   - `mcp-lock.json` must be deterministic and portable: paths in `agents[].path` are metadata only (never used for I/O), with no absolute paths, drive letters, backslashes, or `..` segments.

6. **Safe Plugin Lifecycle ([ADR-0011](./docs/decisions/0011-plugin-lifecycle-and-safe-cleanup.md)):**
   - `remove` deletes only `plugin.json`, `mcp.json`, and `mcp_config.json` from managed plugins and removes the directory only if empty afterward. Manual files and directories not declared in `.agents/mcp.json` are never modified or deleted.
   - `--dry-run` must produce zero side effects on disk (canonical config, plugins, lockfile, `.env`, or agent files).

7. **Test Isolation & Cross-Platform Portability:**
   - Tests that touch the filesystem must operate exclusively inside `os.tmpdir()` using [`tests/helpers/sandbox.ts`](./tests/helpers/sandbox.ts) and [`tests/helpers/sandboxGuard.ts`](./tests/helpers/sandboxGuard.ts).
   - Avoid assuming POSIX (`/`) separators when asserting OS-native paths so the Windows CI job stays green.

---

## 6. Versioning, Packaging & Release

- **Manual npm publishing only (Mandatory):** Publishing `@agents-config/mcp` to npm **must always be performed manually by the human maintainer in their local terminal**, because npm requires a hardware security key / 2FA confirmation that AI agents cannot complete. Agents **must never** execute `npm publish`, `npm run dist:publish`, or `npm run dist` (which invokes `dist:publish`). When preparing a release, agents should stop after local verification and packaging (`npm run dist:build` → `npm run dist:package` → `npm pack --dry-run ./dist`) and hand off the manual publication step to the maintainer.
- **Publish from `dist/` only ([ADR-0008](./docs/decisions/0008-packaging-and-runtime-floor.md)):** Never run `npm publish` from the repository root (`prepublishOnly` intentionally blocks it). The maintainer uses the official flow: `npm run dist` (`dist:build` → `dist:package` via [`scripts/dist-package.ts`](./scripts/dist-package.ts) → `dist:publish`).
- **Disciplined versioning:** Never edit `"version"` manually in `package.json`. Use `npm version <patch|minor|major>` (which triggers `postversion` with `git push --follow-tags`) and keep [`CHANGELOG.md`](./CHANGELOG.md) aligned with Keep a Changelog / SemVer.

---

## 7. Repository References

- User documentation: [`README.md`](./README.md)
- Formal specification: [`spec/SPEC.md`](./spec/SPEC.md)
- Agent translation matrix: [`spec/MATRIX.md`](./spec/MATRIX.md)
- Technical blueprint: [`spec/BLUEPRINT.md`](./spec/BLUEPRINT.md)
- ADR index: [`docs/decisions/README.md`](./docs/decisions/README.md)
- Product backlog: [`workflow/BACKLOG.md`](./workflow/BACKLOG.md)
- Release history: [`CHANGELOG.md`](./CHANGELOG.md)
