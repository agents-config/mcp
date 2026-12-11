/**
 * Pure TOML text editor for the Codex adapter (`[mcp_servers.*]` blocks).
 *
 * Implements SPEC §4 R5 / ADR-0016: `smol-toml` is used **only** for parse
 * validation (syntax check + fail-closed reparse of the produced string). The
 * actual write is a byte-level block editor over the raw text so that comments,
 * unrelated sections, manual servers and Codex-native fields are preserved
 * exactly as-is.
 *
 * This module is pure: no `process.*`, `os.*`, `fs`, or `console.*`.
 */

import { parse as smolParse } from 'smol-toml'

/** Keys derived from the canonical server that the compiler owns. */
export const DERIVED_KEYS = [
  'command',
  'args',
  'cwd',
  'env',
  'env_vars',
  'url',
  'bearer_token_env_var',
  'http_headers',
  'env_http_headers',
] as const

type DerivedKey = (typeof DERIVED_KEYS)[number]

/** An entry already compiled into its native TOML values. */
export interface McpServerEntry {
  readonly name: string
  readonly values: Readonly<
    Record<
      string,
      string | readonly string[] | Readonly<Record<string, string>>
    >
  >
}

/** Parse TOML, returning `{}` for empty/whitespace-only content. */
export function parseToml(content: string): Record<string, unknown> {
  if (content.trim() === '') {
    return {}
  }
  return smolParse(content) as Record<string, unknown>
}

/** Escape a value for a TOML basic string (`"..."`). */
function escapeBasicString(value: string): string {
  let out = '"'
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i)
    switch (value[i]) {
      case '\\':
        out += '\\\\'
        break
      case '"':
        out += '\\"'
        break
      case '\b':
        out += '\\b'
        break
      case '\t':
        out += '\\t'
        break
      case '\n':
        out += '\\n'
        break
      case '\f':
        out += '\\f'
        break
      case '\r':
        out += '\\r'
        break
      default:
        if (ch < 0x20) {
          out += `\\u${ch.toString(16).padStart(4, '0')}`
        } else {
          out += value[i]
        }
        break
    }
  }
  out += '"'
  return out
}

/** Serialize a single derived TOML value. */
export function serializeTomlValue(
  value: string | readonly string[] | Readonly<Record<string, string>>,
): string {
  if (Array.isArray(value)) {
    const items = value.map((v) => escapeBasicString(v))
    return `[${items.join(', ')}]`
  }
  if (value !== null && typeof value === 'object') {
    const pairs: string[] = []
    for (const [key, val] of Object.entries(value)) {
      pairs.push(`${quoteTomlKey(key)} = ${escapeBasicString(val)}`)
    }
    return `{ ${pairs.join(', ')} }`
  }
  return escapeBasicString(value)
}

/** Quote a TOML key: bare when safe, otherwise a basic string. */
export function quoteTomlKey(key: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(key)) {
    return key
  }
  return escapeBasicString(key)
}

/** Detects whether the document (original content) uses CRLF line endings. */
function detectEol(content: string): string {
  return /\r\n/.test(content) ? '\r\n' : '\n'
}

/**-------------------------------------------------------------------------*
 * Statement scanner
 *-------------------------------------------------------------------------*/

/** A single indexed statement in the document. */
interface Statement {
  /** Start index (inclusive) in the original content. */
  readonly start: number
  /** End index (exclusive) in the original content. */
  readonly end: number
  /** The full raw text of the statement including its line ending. */
  readonly raw: string
  /** The text without its trailing line ending. */
  readonly body: string
  /** `'header'` | `'kv'` | `'blank'` | `'comment'` */
  readonly kind: 'header' | 'kv' | 'blank' | 'comment'
  /** For headers: the dotted key path segments (e.g. `['mcp_servers', 'x']`). */
  readonly path: readonly string[]
  /** For headers: whether it is an array-of-tables header (`[[...]]`). */
  readonly array: boolean
  /** For kv: the left-hand key (raw, may include quotes). */
  readonly key: string
  /** For kv: the first dotted segment of the key. */
  readonly firstSegment: string
}

interface ScanOptions {
  /** When true, headers whose path starts with `mcp_servers` are tracked. */
  readonly trackMcpServers: boolean
}

/**
 * Scan a TOML document into statements. Respects basic/literal strings,
 * multi-line strings, and multi-line array/inline-table values so that a `]`
 * or `#` inside those spans never terminates a statement early.
 */
function scanStatements(content: string): Statement[] {
  const statements: Statement[] = []
  const n = content.length
  let i = 0

  while (i < n) {
    const lineStart = i

    // Skip to end of line (respecting CRLF).
    let lineEnd = i
    if (content[i] === '\r' && i + 1 < n && content[i + 1] === '\n') {
      lineEnd = i + 2
    } else if (content[i] === '\n') {
      lineEnd = i + 1
    } else {
      let j = i
      while (j < n && content[j] !== '\n' && content[j] !== '\r') {
        j++
      }
      lineEnd = j
      // Include the line terminator so `line` carries its ending and the next
      // line starts at its first character (not at a stray `\n`).
      if (content[j] === '\r' && j + 1 < n && content[j + 1] === '\n') {
        lineEnd = j + 2
      } else if (content[j] === '\n' || content[j] === '\r') {
        lineEnd = j + 1
      }
    }

    const line = content.slice(i, lineEnd)
    const trimmed = line.trimStart()

    // Blank line.
    if (trimmed === '') {
      statements.push({
        start: lineStart,
        end: lineEnd,
        raw: line,
        body: line,
        kind: 'blank',
        path: [],
        array: false,
        key: '',
        firstSegment: '',
      })
      i = lineEnd
      continue
    }

    // Full-line comment.
    if (trimmed[0] === '#') {
      statements.push({
        start: lineStart,
        end: lineEnd,
        raw: line,
        body: line,
        kind: 'comment',
        path: [],
        array: false,
        key: '',
        firstSegment: '',
      })
      i = lineEnd
      continue
    }

    // Table header: [a.b] or [[a.b]]
    if (trimmed[0] === '[') {
      // Index of the real `[`, skipping leading whitespace/indentation.
      const bracketIndex = i + (line.length - line.trimStart().length)
      const closeBracket = findUnescapedBracket(content, bracketIndex, lineEnd)
      if (closeBracket === -1) {
        // Malformed header; treat the rest of the line as a comment-like chunk.
        statements.push({
          start: lineStart,
          end: lineEnd,
          raw: line,
          body: line,
          kind: 'comment',
          path: [],
          array: false,
          key: '',
          firstSegment: '',
        })
        i = lineEnd
        continue
      }
      const headerBody = content.slice(bracketIndex + 1, closeBracket).trim()
      const array = headerBody.startsWith('[')
      const inner = array ? headerBody.slice(1).trim() : headerBody
      const path = splitDottedKey(inner)
      statements.push({
        start: lineStart,
        end: lineEnd,
        raw: line,
        body: line,
        kind: 'header',
        path,
        array,
        key: '',
        firstSegment: path[0] ?? '',
      })
      i = lineEnd
      continue
    }

    // Key/value statement: key = value (value may span multiple lines).
    const eqIndex = findUnescapedEquals(content, i, lineEnd)
    if (eqIndex === -1) {
      // Not a KV; treat rest of line as a comment-ish chunk.
      statements.push({
        start: lineStart,
        end: lineEnd,
        raw: line,
        body: line,
        kind: 'comment',
        path: [],
        array: false,
        key: '',
        firstSegment: '',
      })
      i = lineEnd
      continue
    }

    const keyRaw = content.slice(i, eqIndex).trimEnd()
    const firstSegment = splitDottedKey(keyRaw.trim())[0] ?? ''
    let valueEnd = findValueEnd(content, eqIndex + 1, n)

    statements.push({
      start: lineStart,
      end: valueEnd,
      raw: content.slice(lineStart, valueEnd),
      body: content.slice(lineStart, valueEnd).replace(/\r?\n$/, ''),
      kind: 'kv',
      path: [],
      array: false,
      key: keyRaw.trim(),
      firstSegment,
    })
    i = valueEnd
  }

  return statements
}

/** Find the index of the closing `]` of a table header, respecting strings. */
function findUnescapedBracket(
  content: string,
  start: number,
  limit: number,
): number {
  let i = start
  while (i < limit) {
    const ch = content[i]
    if (ch === '"') {
      i = skipBasicString(content, i + 1, limit)
      if (i === -1) return -1
      continue
    }
    if (ch === "'") {
      i = skipLiteralString(content, i + 1, limit)
      if (i === -1) return -1
      continue
    }
    if (ch === ']') {
      return i
    }
    i++
  }
  return -1
}

/** Find the index of an unescaped `=` on the first logical line of a KV. */
function findUnescapedEquals(
  content: string,
  start: number,
  limit: number,
): number {
  let i = start
  while (i < limit) {
    const ch = content[i]
    if (ch === '"') {
      i = skipBasicString(content, i + 1, limit)
      if (i === -1) return -1
      continue
    }
    if (ch === "'") {
      i = skipLiteralString(content, i + 1, limit)
      if (i === -1) return -1
      continue
    }
    if (ch === '=') {
      return i
    }
    i++
  }
  return -1
}

/** Skip a basic string starting at the opening quote index; return index after closing quote. */
function skipBasicString(
  content: string,
  start: number,
  limit: number,
): number {
  let i = start
  while (i < limit) {
    const ch = content[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '"') {
      return i + 1
    }
    i++
  }
  return -1
}

/** Skip a literal string starting at the opening quote index; return index after closing quote. */
function skipLiteralString(
  content: string,
  start: number,
  limit: number,
): number {
  let i = start
  while (i < limit) {
    if (content[i] === "'") {
      return i + 1
    }
    i++
  }
  return -1
}

/**
 * Find the end index (exclusive) of a multi-line KV value, scanning forward
 * from `start` (the index right after the first line's newline) through
 * nested `[`/`{` arrays and inline tables and multi-line strings.
 */
function findValueEnd(content: string, start: number, limit: number): number {
  let i = start
  // bracket depth for multi-line array/inline-table values.
  let depth = 0
  // track whether we are inside a multi-line string started on this value.
  let mlBasic = false
  let mlLiteral = false

  while (i < limit) {
    const ch = content[i]
    // Handle newline: end of value when depth is 0 and not in a multi-line string.
    if (ch === '\n') {
      if (depth === 0 && !mlBasic && !mlLiteral) {
        return i + 1
      }
      i++
      continue
    }
    if (ch === '\r') {
      if (
        depth === 0 &&
        !mlBasic &&
        !mlLiteral &&
        i + 1 < limit &&
        content[i + 1] === '\n'
      ) {
        return i + 2
      }
      i++
      continue
    }

    if (mlBasic) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '"') {
        // Could be closing quote or start of `"""`.
        if (i + 2 < limit && content[i + 1] === '"' && content[i + 2] === '"') {
          return i + 3
        }
        mlBasic = false
      }
      i++
      continue
    }
    if (mlLiteral) {
      if (ch === "'") {
        if (i + 2 < limit && content[i + 1] === "'" && content[i + 2] === "'") {
          return i + 3
        }
        mlLiteral = false
      }
      i++
      continue
    }

    if (ch === '"') {
      // Could be multi-line basic string `"""`.
      if (i + 2 < limit && content[i + 1] === '"' && content[i + 2] === '"') {
        mlBasic = true
        i += 3
        continue
      }
      i = skipBasicString(content, i + 1, limit)
      if (i === -1) return limit
      continue
    }
    if (ch === "'") {
      if (i + 2 < limit && content[i + 1] === "'" && content[i + 2] === "'") {
        mlLiteral = true
        i += 3
        continue
      }
      i = skipLiteralString(content, i + 1, limit)
      if (i === -1) return limit
      continue
    }
    if (ch === '[') {
      depth++
      i++
      continue
    }
    if (ch === ']') {
      depth = Math.max(0, depth - 1)
      i++
      continue
    }
    if (ch === '{') {
      depth++
      i++
      continue
    }
    if (ch === '}') {
      depth = Math.max(0, depth - 1)
      i++
      continue
    }
    i++
  }
  return limit
}

/**
 * Split a dotted key into unquoted segments. Handles bare segments,
 * basic quoted segments (`"..."` with `\"` and `\\` escapes), and
 * literal quoted segments (`'...'`). Whitespace around dots is allowed.
 */
function splitDottedKey(key: string): string[] {
  const trimmed = key.trim()
  const segments: string[] = []
  let i = 0
  const n = trimmed.length

  while (i < n) {
    while (i < n && trimmed[i] === ' ') i++
    if (i >= n) break

    let segment: string
    if (trimmed[i] === '"') {
      // basic quoted segment
      i++ // skip opening quote
      const chars: string[] = []
      while (i < n && trimmed[i] !== '"') {
        if (trimmed[i] === '\\') {
          i++
          if (i < n) {
            const esc = trimmed[i]!
            chars.push(esc === '"' ? '"' : esc === '\\' ? '\\' : esc)
          }
          i++
          continue
        }
        chars.push(trimmed[i]!)
        i++
      }
      i++ // skip closing quote
      segment = chars.join('')
    } else if (trimmed[i] === "'") {
      // literal quoted segment
      i++ // skip opening quote
      const chars: string[] = []
      while (i < n && trimmed[i] !== "'") {
        chars.push(trimmed[i]!)
        i++
      }
      i++ // skip closing quote
      segment = chars.join('')
    } else {
      // bare segment
      const start = i
      while (
        i < n &&
        trimmed[i] !== '.' &&
        trimmed[i] !== ' ' &&
        trimmed[i] !== '"' &&
        trimmed[i] !== "'"
      ) {
        i++
      }
      segment = trimmed.slice(start, i)
    }
    segments.push(segment)

    while (i < n && trimmed[i] === ' ') i++
    if (i < n && trimmed[i] === '.') i++
  }

  return segments
}

/**-------------------------------------------------------------------------*
 * Layout validation
 *-------------------------------------------------------------------------*/

/** The set of derived keys for fast membership + dotted-prefix checks. */
const DERIVED_KEY_SET = new Set(DERIVED_KEYS)

/**
 * Validate that the scanned layout is editable. Throws a clear,
 * non-secret Error when:
 *  - a root kv statement `mcp_servers = ...` (scalar or inline table),
 *  - a root dotted-key statement `mcp_servers.<name>.<key> = ...`,
 *  - an `[[mcp_servers...]]` array-of-tables header exists.
 */
function validateLayout(statements: Statement[]): void {
  for (const stmt of statements) {
    if (stmt.kind === 'kv') {
      const segments = splitDottedKey(stmt.key)
      const first = segments[0] ?? ''
      if (first === 'mcp_servers') {
        if (segments.length === 1) {
          throw new Error(
            'Unsupported TOML layout: root `mcp_servers` is a scalar or inline table; expected a table of tables `[mcp_servers.<name>]`.',
          )
        }
        throw new Error(
          'Unsupported TOML layout: dotted-key form `mcp_servers.<name>.<key> = ...` is not editable; use `[mcp_servers.<name>]` tables instead.',
        )
      }
    }
    if (stmt.kind === 'header' && stmt.array) {
      if (stmt.path[0] === 'mcp_servers') {
        throw new Error(
          'Unsupported TOML layout: `[[mcp_servers...]]` array-of-tables is not editable.',
        )
      }
    }
  }
}

/**-------------------------------------------------------------------------*
 * Value text helpers
 *-------------------------------------------------------------------------*/

/** Build the derived `key = serialized` lines for an entry, in fixed order. */
function buildDerivedLines(entry: McpServerEntry): string[] {
  const lines: string[] = []
  for (const key of DERIVED_KEYS) {
    const value = entry.values[key]
    if (value === undefined) continue
    lines.push(`${key} = ${serializeTomlValue(value)}`)
  }
  return lines
}

/** Check whether a key's first segment is a derived key (incl. dotted forms). */
function isDerivedKey(key: string): boolean {
  const first = (splitDottedKey(key)[0] ?? '') as DerivedKey
  return DERIVED_KEY_SET.has(first)
}

/**-------------------------------------------------------------------------*
 * Public editor
 *-------------------------------------------------------------------------*/

/**
 * Apply compiled MCP server entries to a TOML document, editing only
 * `[mcp_servers.*]` derived statements.
 *
 * - Existing tables `[mcp_servers.<name>]`: remove derived statements in their
 *   own body, then insert the entry's derived lines right after the header.
 *   Other keys and sub-tables are preserved.
 * - New servers: appended as `[mcp_servers."<name>"]` blocks at end of doc.
 * - `previousManagedNames` not in `entries`: header + sub-tables removed.
 *
 * Returns a string ending with exactly one trailing newline (preserving the
 * document's EOL style). Re-parses the result with smol-toml before returning;
 * rethrows a clear Error on failure (fail closed).
 */
export function applyMcpServers(
  content: string,
  entries: ReadonlyArray<McpServerEntry>,
  previousManagedNames: ReadonlySet<string>,
): string {
  const eol = content.trim() === '' ? '\n' : detectEol(content)
  let original = content
  // Empty/whitespace-only content starts from an empty document.
  if (original.trim() === '') {
    original = ''
  }

  let statements: Statement[]
  if (original !== '') {
    statements = scanStatements(original)
    // Validate syntax before editing.
    try {
      smolParse(original)
    } catch (err) {
      throw new Error(
        `Invalid TOML document: unable to edit safely (${messageOf(err)})`,
      )
    }
    validateLayout(statements)
  } else {
    statements = []
  }

  const entryByName = new Map<string, McpServerEntry>()
  for (const entry of entries) {
    entryByName.set(entry.name, entry)
  }

  // ---- Remove previousManagedNames not in entries (header + sub-tables) ----
  const toRemove = new Set<string>()
  for (const name of previousManagedNames) {
    if (!entryByName.has(name)) {
      toRemove.add(name)
    }
  }

  // ---- Build result by walking statements ----
  const out: string[] = []
  let pos = 0

  /** Emit any unchanged gap, then the statement's raw text, advancing pos past it. */
  const emit = (stmt: Statement) => {
    out.push(original.slice(pos, stmt.start))
    out.push(stmt.raw)
    pos = stmt.end
  }
  /** Emit any unchanged gap, then skip (remove) the statement, advancing pos past it. */
  const drop = (stmt: Statement) => {
    out.push(original.slice(pos, stmt.start))
    pos = stmt.end
  }

  for (let s = 0; s < statements.length; s++) {
    const stmt = statements[s]!

    if (stmt.kind === 'header') {
      const first = stmt.path[0] ?? ''
      const isMcpServerHeader =
        first === 'mcp_servers' && stmt.path.length === 2

      // Sub-table header under a removed server: skip entirely (body consumed below).
      if (stmt.path.length >= 3 && first === 'mcp_servers') {
        const parentName = stmt.path[1]!
        if (toRemove.has(parentName)) {
          // Drop this header and its body until the next header or EOF.
          const next = findNextHeaderOrEnd(statements, s + 1)
          out.push(original.slice(pos, stmt.start))
          pos = statements[next]?.start ?? original.length
          s = next - 1 // loop will ++ to next
          continue
        }
        // Not removed: keep as-is.
        emit(stmt)
        continue
      }

      if (isMcpServerHeader) {
        const name = stmt.path[1]!
        const entry = entryByName.get(name)

        if (toRemove.has(name)) {
          // Remove header + its body until next header/EOF.
          const next = findNextHeaderOrEnd(statements, s + 1)
          out.push(original.slice(pos, stmt.start))
          pos = statements[next]?.start ?? original.length
          s = next - 1
          continue
        }

        if (entry) {
          // Keep header, then insert derived lines immediately after it.
          emit(stmt)
          const lines = buildDerivedLines(entry)
          if (lines.length > 0) {
            out.push(lines.join(eol) + eol)
          }
          // Remove derived statements in this table's own body, keep others.
          const tableEnd = findNextHeaderOrEnd(statements, s + 1)
          let t = s + 1
          while (t < tableEnd) {
            const child = statements[t]!
            if (child.kind === 'kv' && isDerivedKey(child.key)) {
              drop(child)
            } else {
              emit(child)
            }
            t++
          }
          s = tableEnd - 1
          continue
        }

        // Header exists but no entry this run: keep as-is (untouched).
        emit(stmt)
        continue
      }

      // Unrelated header: keep.
      emit(stmt)
      continue
    }

    // Non-header statements at root level or inside kept tables: keep as-is.
    emit(stmt)
  }

  // Append any trailing content after the last statement.
  out.push(original.slice(pos))

  // ---- Append new servers (no existing header) as blocks at end of doc ----
  const existingNames = new Set<string>()
  for (const stmt of statements) {
    if (
      stmt.kind === 'header' &&
      stmt.path.length === 2 &&
      stmt.path[0] === 'mcp_servers'
    ) {
      existingNames.add(stmt.path[1]!)
    }
  }

  let result = out.join('')

  for (const entry of entries) {
    if (existingNames.has(entry.name)) continue
    const separator = result.trim() === '' ? '' : `${eol}${eol}`
    const header = `[mcp_servers.${quoteTomlKey(entry.name)}]`
    result += `${separator}${header}${eol}`
    const lines = buildDerivedLines(entry)
    if (lines.length > 0) {
      result += lines.join(eol) + eol
    }
  }

  // ---- Ensure exactly one trailing newline (preserve EOL style) ----
  result = result.replace(/(\r\n|\r|\n)+\s*$/, '') + eol

  // ---- Fail-closed reparse ----
  try {
    smolParse(result)
  } catch (err) {
    throw new Error(
      `Produced invalid TOML: unable to edit safely (${messageOf(err)})`,
    )
  }

  return result
}

/** Find the index of the next header statement, or statements.length (EOF). */
function findNextHeaderOrEnd(statements: Statement[], from: number): number {
  for (let i = from; i < statements.length; i++) {
    if (statements[i]!.kind === 'header') {
      return i
    }
  }
  return statements.length
}

function messageOf(err: unknown): string {
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}
