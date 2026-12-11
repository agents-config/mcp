# ADR-0016: TOML adapter for Codex — `smol-toml` for validation, pure block editor for writes

- **Status**: Accepted
- **Date**: 2026-12-11
- **Related Workflow**: [`workflow/mcp-16-codex-agent/`](../../workflow/mcp-16-codex-agent/)
- **Related Docs**: [`ADR-0012`](./0012-adapter-storage-layout.md), [`ADR-0004`](./0004-runtime-context-and-pure-compilers.md), [`ADR-0006`](./0006-non-destructive-compilation.md), [`spec/SPEC.md`](../../spec/SPEC.md), [`spec/MATRIX.md`](../../spec/MATRIX.md), [`spec/BLUEPRINT.md`](../../spec/BLUEPRINT.md)

## Context

OpenAI Codex stores MCP servers in a TOML file (`[mcp_servers.<name>]` tables) at
`.codex/config.toml` (project) or `~/.codex/config.toml` (global). Unlike the
JSON/JSONC agents, Codex's config mixes MCP servers with other personal/project
settings (model, profiles, approvals, timeouts, OAuth, comments). The compiler
must therefore write TOML **non-destructively**: preserve every comment,
unrelated section, manual server and Codex-native field byte-for-byte, touching
only `[mcp_servers.*]` derived statements.

`smol-toml` is a mature, dependency-free TOML 1.0/1.1 parser with positional
errors, but a generic `stringify`/`patch` would lose comments and reposition
keys unpredictably.

## Decision

1. **Add `smol-toml@1.9.1` as a dependency**, used **only** for parse/validation
   (syntax check and fail-closed reparse of the produced string). It is never
   used to serialize or re-emit the document.
2. **Create `src/adapters/toml.ts`**, a pure module (no `process.*`, `os.*`,
   `fs`, `console.*`) exposing `parseToml`, `serializeTomlValue`,
   `quoteTomlKey` and `applyMcpServers`. It implements a byte-level block editor
   over the raw text:
   - scans the document into statements (table headers and key/value pairs)
     while respecting basic/literal strings, multi-line strings and multi-line
     array/inline-table values, so a `]` or `#` inside those spans never ends a
     statement early;
   - preserves LF/CRLF line endings;
   - edits only `[mcp_servers.*]` derived statements
     (`command`, `args`, `cwd`, `env`, `env_vars`, `url`,
     `bearer_token_env_var`, `http_headers`, `env_http_headers`), reinserting
     them immediately after each table header in a fixed order;
   - appends new servers as `[mcp_servers."<name>"]` blocks;
   - removes previous managed servers (and their sub-tables) no longer produced;
   - aborts with a clear, non-secret error on non-editable layouts (root
     `mcp_servers` scalar/inline table, dotted-key form,
     `[[mcp_servers...]]`);
   - ends the result with exactly one trailing newline in the document's EOL
     style;
   - re-parses the produced string with `smol-toml` before returning and
     rethrows a clear error on failure (fail closed — the user's file is never
     corrupted).
3. **Extend `AdapterCapabilities.format`** to `'json' | 'jsonc' | 'toml'`
   (ADR-0012 contract), add `'env-vars'` to `EnvSyntax`, and add the warning
   codes `TRANSPORT_UNSUPPORTED` and `PLACEHOLDER_UNSUPPORTED`.

## Alternatives Considered

- **`@decimalturn/toml-patch` `patch()`:** probed and rejected. It re-emits new
  servers as dotted inline tables and repositions new keys underneath another
  entry's comment, which violates non-destructiveness and comment ownership.
- **A fully custom TOML parser/serializer:** rejected as unnecessary;
  `smol-toml` already provides robust parsing and positional errors, so only
  the write strategy needed to be custom.
- **Generic `smol-toml.stringify` of the whole document:** rejected; it loses
  all comments and unrelated keys/sections.

## Consequences

- **Positive:** Comments, manual servers, unrelated sections and Codex-native
  fields are preserved byte-for-byte; the edit is limited to derived
  statements; fail-closed reparse guarantees the compiler never writes invalid
  TOML; output is byte-idempotent on re-apply; no secrets are echoed.
- **Negative / Trade-offs:** Non-editable TOML layouts abort the write with an
  error (the file is left untouched); the block editor is text-level, so exotic
  TOML edge-cases outside `[mcp_servers.*]` are preserved verbatim rather than
  normalized; `smol-toml` is bundled into the single `dist/index.js` executable
  (`noExternal`), increasing bundle size slightly.
