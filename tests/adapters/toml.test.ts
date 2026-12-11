import { describe, expect, it } from 'vitest'
import {
  applyMcpServers,
  parseToml,
  quoteTomlKey,
  serializeTomlValue,
} from '$/src/adapters/toml'

// Canonical derived keys exercised by the editor.
const entry = (name: string, values: Record<string, unknown>) => ({
  name,
  values: values as Record<
    string,
    string | readonly string[] | Readonly<Record<string, string>>
  >,
})

describe('serializeTomlValue', () => {
  it('escapes backslashes and Windows paths', () => {
    expect(serializeTomlValue('C:\\Program Files\\node.exe')).toBe(
      '"C:\\\\Program Files\\\\node.exe"',
    )
  })

  it('escapes double quotes', () => {
    expect(serializeTomlValue('say "hi"')).toBe('"say \\"hi\\""')
  })

  it('escapes newline and tab control chars', () => {
    expect(serializeTomlValue('a\nb\tc')).toBe('"a\\nb\\tc"')
  })

  it('escapes other control chars as \\uXXXX', () => {
    expect(serializeTomlValue('a\x01b')).toBe('"a\\u0001b"')
  })

  it('serializes a string array inline', () => {
    expect(serializeTomlValue(['-y', 'pkg'])).toBe('["-y", "pkg"]')
  })

  it('serializes an inline table with ordered keys', () => {
    expect(serializeTomlValue({ API_KEY: 'x', OTHER: 'y' })).toBe(
      '{ API_KEY = "x", OTHER = "y" }',
    )
  })

  it('quotes keys that are not bare-safe (dots, hyphens and accents)', () => {
    expect(serializeTomlValue({ 'my.key': '1', café: '2', 'x-y': '3' })).toBe(
      '{ "my.key" = "1", "café" = "2", x-y = "3" }',
    )
  })
})

describe('quoteTomlKey', () => {
  it('keeps bare-safe keys unquoted', () => {
    expect(quoteTomlKey('command')).toBe('command')
    expect(quoteTomlKey('my_key-1')).toBe('my_key-1')
  })

  it('quotes keys with dots, spaces, hyphens and accents', () => {
    expect(quoteTomlKey('my.server')).toBe('"my.server"')
    expect(quoteTomlKey('my server')).toBe('"my server"')
    expect(quoteTomlKey('naïve')).toBe('"naïve"')
  })
})

describe('parseToml', () => {
  it('returns {} for empty and whitespace-only content', () => {
    expect(parseToml('')).toEqual({})
    expect(parseToml('   \n  ')).toEqual({})
  })

  it('parses a simple table document', () => {
    expect(parseToml('[mcp_servers.git]\ncommand = "git"\n')).toEqual({
      mcp_servers: { git: { command: 'git' } },
    })
  })

  it('propagates parse errors', () => {
    expect(() => parseToml('command = ')).toThrow()
  })
})

describe('applyMcpServers - existing header', () => {
  const existing = `# root comment
[other]
enabled = true

[mcp_servers.git]
command = "git"
args = ["--version"]
enabled = true
startup_timeout_sec = 30

[mcp_servers.git.tools.search]
enabled = true
`

  it('inserts derived lines after the header and preserves other keys', () => {
    const result = applyMcpServers(
      existing,
      [
        entry('git', {
          command: 'npx',
          args: ['-y', 'pkg'],
          cwd: '.',
          env: { GITHUB_TOKEN: 'x' },
          env_vars: ['GITHUB_TOKEN'],
        }),
      ],
      new Set(),
    )

    expect(result).toContain('[mcp_servers.git]')
    expect(result).toContain('command = "npx"')
    expect(result).toContain('args = ["-y", "pkg"]')
    expect(result).toContain('cwd = "."')
    expect(result).toContain('env = { GITHUB_TOKEN = "x" }')
    expect(result).toContain('env_vars = ["GITHUB_TOKEN"]')
    // Non-derived keys preserved.
    expect(result).toContain('enabled = true')
    expect(result).toContain('startup_timeout_sec = 30')
    // Sub-table preserved with its comment.
    expect(result).toContain('[mcp_servers.git.tools.search]')
    expect(result).toContain('# root comment')
    expect(result).toContain('[other]')
  })

  it('removes only derived keys, keeping comments and sub-tables', () => {
    const result = applyMcpServers(
      existing,
      [entry('git', { command: 'npx' })],
      new Set(),
    )

    // Old derived `args` removed, new `command` present.
    expect(result).toContain('command = "npx"')
    expect(result).not.toContain('args = ["--version"]')
    expect(result).toContain('enabled = true')
    expect(result).toContain('[mcp_servers.git.tools.search]')
  })

  it('is byte-idempotent (r3 === r2)', () => {
    const ctx = {
      name: 'git',
      values: {
        command: 'npx',
        args: ['-y', 'pkg'],
        env: { GITHUB_TOKEN: 'x' },
      },
    }
    const r1 = applyMcpServers(
      existing,
      [entry(ctx.name, ctx.values)],
      new Set(),
    )
    const r2 = applyMcpServers(
      r1,
      [entry(ctx.name, ctx.values)],
      new Set([ctx.name]),
    )
    const r3 = applyMcpServers(
      r2,
      [entry(ctx.name, ctx.values)],
      new Set([ctx.name]),
    )
    expect(r3).toBe(r2)
  })

  it('edits existing [mcp_servers."my.server"] with exactly one header', () => {
    const existing = '[mcp_servers."my.server"]\ncommand = "old"\n'
    const result = applyMcpServers(
      existing,
      [entry('my.server', { command: 'new' })],
      new Set(),
    )
    expect(result.match(/^\[mcp_servers/gm)).toHaveLength(1)
    expect(result).toContain('command = "new"')
    expect(result).not.toContain('command = "old"')
  })

  it('edits existing [mcp_servers."my server"] (space in name)', () => {
    const existing = '[mcp_servers."my server"]\ncommand = "old"\n'
    const result = applyMcpServers(
      existing,
      [entry('my server', { command: 'new' })],
      new Set(),
    )
    expect(result.match(/^\[mcp_servers/gm)).toHaveLength(1)
    expect(result).toContain('command = "new"')
    expect(result).not.toContain('command = "old"')
  })

  it('edits existing [mcp_servers."a]b"] (bracket in quoted name)', () => {
    const existing = '[mcp_servers."a]b"]\ncommand = "old"\n'
    const result = applyMcpServers(
      existing,
      [entry('a]b', { command: 'new' })],
      new Set(),
    )
    expect(result.match(/^\[mcp_servers/gm)).toHaveLength(1)
    expect(result).toContain('command = "new"')
    expect(result).not.toContain('command = "old"')
  })

  it('is byte-idempotent for quoted dotted name (r3 === r2)', () => {
    const existing = '[mcp_servers."my.server"]\ncommand = "old"\n'
    const e = entry('my.server', {
      command: 'new',
      args: ['-y', 'pkg'],
    })
    const r1 = applyMcpServers(existing, [e], new Set())
    const r2 = applyMcpServers(r1, [e], new Set(['my.server']))
    const r3 = applyMcpServers(r2, [e], new Set(['my.server']))
    expect(r3).toBe(r2)
  })

  it('preserves indented sub-table header and its comment', () => {
    const existing =
      '[mcp_servers.x]\ncommand = "old"\n\n  # tools comment\n  [mcp_servers.x.tools.t]\n  approval_mode = "auto"\n'
    const result = applyMcpServers(
      existing,
      [{ name: 'x', values: { command: 'new' } }],
      new Set(['x']),
    )
    // No throw; sub-table header and comment preserved.
    expect(result).toContain('  # tools comment')
    expect(result).toContain('  [mcp_servers.x.tools.t]')
    expect(result).toContain('  approval_mode = "auto"')
    // Derived value updated.
    expect(result).toContain('command = "new"')
    expect(result).not.toContain('command = "old"')
    // Parses to the expected structure.
    const parsed = parseToml(result)
    expect(parsed).toEqual({
      mcp_servers: {
        x: { command: 'new', tools: { t: { approval_mode: 'auto' } } },
      },
    })
  })

  it('edits a tab-indented sub-table header', () => {
    const existing =
      '[mcp_servers.x]\ncommand = "old"\n\n\t[mcp_servers.x.tools.t]\n\tapproval_mode = "auto"\n'
    const result = applyMcpServers(
      existing,
      [{ name: 'x', values: { command: 'new' } }],
      new Set(['x']),
    )
    expect(result).toContain('\t[mcp_servers.x.tools.t]')
    expect(result).toContain('command = "new"')
    expect(result).not.toContain('command = "old"')
    const parsed = parseToml(result)
    expect(parsed).toEqual({
      mcp_servers: {
        x: { command: 'new', tools: { t: { approval_mode: 'auto' } } },
      },
    })
  })
})

describe('applyMcpServers - new server', () => {
  it('appends a new server block at end of non-empty document', () => {
    const existing = '[other]\nkey = "v"\n'
    const result = applyMcpServers(
      existing,
      [entry('my.server', { command: 'npx', args: ['-y', 'pkg'] })],
      new Set(),
    )

    expect(result).toContain('[mcp_servers."my.server"]')
    expect(result).toContain('command = "npx"')
    expect(result).toContain('args = ["-y", "pkg"]')
    // Unrelated section preserved.
    expect(result).toContain('[other]')
    expect(result).toContain('key = "v"')
  })

  it('handles empty document', () => {
    const result = applyMcpServers(
      '',
      [entry('x', { url: 'https://example.com/mcp' })],
      new Set(),
    )
    expect(result).toBe('[mcp_servers.x]\nurl = "https://example.com/mcp"\n')
  })

  it('preserves whitespace-only document as empty', () => {
    const result = applyMcpServers(
      '   \n',
      [entry('x', { command: 'npx' })],
      new Set(),
    )
    expect(result).toBe('[mcp_servers.x]\ncommand = "npx"\n')
  })

  it('quotes names with spaces/hyphens', () => {
    const result = applyMcpServers(
      '',
      [entry('my-server name', { command: 'npx' })],
      new Set(),
    )
    expect(result).toContain('[mcp_servers."my-server name"]')
  })
})

describe('applyMcpServers - removal of previousManagedNames', () => {
  const existing = `[unrelated]
key = "keep"

[mcp_servers.old]
command = "old-cmd"
enabled = true

[mcp_servers.old.tools.search]
enabled = true

[mcp_servers.kept]
command = "kept-cmd"
`

  it('removes a managed server and its sub-tables, preserving others', () => {
    const result = applyMcpServers(
      existing,
      [entry('kept', { command: 'kept-cmd' })],
      new Set(['old', 'kept']),
    )

    expect(result).toContain('[mcp_servers.kept]')
    expect(result).toContain('command = "kept-cmd"')
    expect(result).not.toContain('[mcp_servers.old]')
    expect(result).not.toContain('[mcp_servers.old.tools.search]')
    expect(result).toContain('[unrelated]')
    expect(result).toContain('key = "keep"')
  })
})

describe('applyMcpServers - CRLF preservation', () => {
  it('preserves CRLF line endings and ends with one CRLF', () => {
    const existing = `[mcp_servers.git]\r\ncommand = "git"\r\n`
    const result = applyMcpServers(
      existing,
      [entry('git', { command: 'npx', args: ['-y', 'pkg'] })],
      new Set(),
    )

    expect(result).toContain('\r\n')
    expect(result.endsWith('\r\n')).toBe(true)
    expect(result.endsWith('\r\n\r\n')).toBe(false)
    expect(result).toContain('command = "npx"\r\n')
  })
})

describe('applyMcpServers - unsupported layouts throw', () => {
  it('throws for root inline-table mcp_servers', () => {
    expect(() =>
      applyMcpServers(
        'mcp_servers = { git = { command = "x" } }\n',
        [],
        new Set(),
      ),
    ).toThrow()
  })

  it('throws for root scalar mcp_servers', () => {
    expect(() =>
      applyMcpServers('mcp_servers = "notatable"\n', [], new Set()),
    ).toThrow()
  })

  it('throws for dotted-key form mcp_servers.x.command', () => {
    expect(() =>
      applyMcpServers('mcp_servers.git.command = "x"\n', [], new Set()),
    ).toThrow()
  })

  it('throws for [[mcp_servers.x]] array-of-tables', () => {
    expect(() =>
      applyMcpServers('[[mcp_servers.git]]\ncommand = "x"\n', [], new Set()),
    ).toThrow()
  })

  it('does not throw for [[other.mcp_servers]] (unrelated array-of-tables)', () => {
    expect(() =>
      applyMcpServers('[[other.mcp_servers]]\nx = 1\n', [], new Set()),
    ).not.toThrow()
  })

  it('throws for quoted root dotted-key "mcp_servers".git.command', () => {
    expect(() =>
      applyMcpServers('"mcp_servers".git.command = "x"\n', [], new Set()),
    ).toThrow()
  })
})

describe('applyMcpServers - invalid TOML throws', () => {
  it('throws on invalid TOML input', () => {
    expect(() =>
      applyMcpServers('[mcp_servers.git]\ncommand = \n', [], new Set()),
    ).toThrow()
  })
})
