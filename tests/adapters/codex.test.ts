import { describe, expect, it } from 'vitest'
import type { CanonicalServer } from '$/src/core/schema'
import { isHttpServer, isStdioServer } from '$/src/core/schema'
import {
  compile,
  extractServers,
  applyServers,
  capabilities,
  getConfigPath,
  detect,
  id,
  displayName,
} from '$/src/adapters/codex'
import { createRuntimeContext } from '$/src/core/context'
import { createSandbox } from '$/tests/helpers/sandbox'
import { parseToml } from '$/src/adapters/toml'

const ctx = createRuntimeContext({
  cwd: '/tmp/proj',
  homeDir: '/tmp/home',
  platform: 'linux',
  env: {},
  isTTY: false,
})

const winCtx = createRuntimeContext({
  cwd: 'C:\\proj',
  homeDir: 'C:\\Users\\alex',
  platform: 'win32',
  env: {},
  isTTY: false,
})

describe('codex adapter identity', () => {
  it('id, displayName, capabilities', () => {
    expect(id).toBe('codex')
    expect(displayName).toBe('OpenAI Codex')
    expect(capabilities).toEqual({
      scopes: ['project', 'global'],
      format: 'toml',
      envSyntax: 'env-vars',
      nativeDefault: false,
      nativeDisabled: true,
      cwd: true,
      layout: 'single-file',
      rootKey: 'mcp_servers',
    })
  })
})

describe('getConfigPath', () => {
  it('project scope → cwd/.codex/config.toml', () => {
    expect(getConfigPath('project', ctx)).toBe('/tmp/proj/.codex/config.toml')
  })

  it('global scope with CODEX_HOME → $CODEX_HOME/config.toml', () => {
    const homeCtx = createRuntimeContext({
      ...ctx,
      env: { CODEX_HOME: '/tmp/ch' },
    })
    expect(getConfigPath('global', homeCtx)).toBe('/tmp/ch/config.toml')
  })

  it('global scope with CODEX_HOME empty → ~/.codex/config.toml', () => {
    const homeCtx = createRuntimeContext({
      ...ctx,
      env: { CODEX_HOME: '' },
    })
    expect(getConfigPath('global', homeCtx)).toBe(
      '/tmp/home/.codex/config.toml',
    )
  })

  it('global scope with CODEX_HOME undefined → ~/.codex/config.toml', () => {
    expect(getConfigPath('global', ctx)).toBe('/tmp/home/.codex/config.toml')
  })

  it('win32 global with CODEX_HOME → backslashes', () => {
    const homeCtx = createRuntimeContext({
      ...winCtx,
      env: { CODEX_HOME: 'C:\\codex' },
    })
    expect(getConfigPath('global', homeCtx)).toBe('C:\\codex\\config.toml')
  })

  it('win32 project → backslashes', () => {
    expect(getConfigPath('project', winCtx)).toBe(
      'C:\\proj\\.codex\\config.toml',
    )
  })
})

describe('compile stdio', () => {
  it('${K} in env[K] → env_vars:[K]', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' },
    })
    const e = entry as {
      command: string
      env_vars?: string[]
      env?: Record<string, string>
    }
    expect(e).toEqual({ command: 'npx', env_vars: ['GITHUB_TOKEN'] })
    expect(warnings).toEqual([])
  })

  it('${K:-x} → env_vars:[K] + DEFAULT_DROPPED', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      env: { GITHUB_TOKEN: '${GITHUB_TOKEN:-fallback}' },
    })
    const e = entry as {
      command: string
      env_vars?: string[]
    }
    expect(e).toEqual({ command: 'npx', env_vars: ['GITHUB_TOKEN'] })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('DEFAULT_DROPPED')
    expect(warnings[0]!.field).toBe('GITHUB_TOKEN')
  })

  it('static value → env[K]', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      env: { GITHUB_TOKEN: 'static-token' },
    })
    const e = entry as {
      command: string
      env: Record<string, string>
    }
    expect(e).toEqual({
      command: 'npx',
      env: { GITHUB_TOKEN: 'static-token' },
    })
    expect(warnings).toEqual([])
  })

  it('${OTHER} → key omitted + PLACEHOLDER_UNSUPPORTED, no DEFAULT_DROPPED', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      env: { GITHUB_TOKEN: '${OTHER}' },
    })
    const e = entry as { command: string }
    expect(e).toEqual({ command: 'npx' })
    expect(e).not.toHaveProperty('env_vars')
    expect(e).not.toHaveProperty('env')
    const dropped = warnings.filter((w) => w.code === 'PLACEHOLDER_UNSUPPORTED')
    const defaults = warnings.filter((w) => w.code === 'DEFAULT_DROPPED')
    expect(dropped).toHaveLength(1)
    expect(dropped[0]!.field).toBe('GITHUB_TOKEN')
    expect(defaults).toEqual([])
  })

  it('${OTHER:-x} → key omitted + PLACEHOLDER_UNSUPPORTED only', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      env: { GITHUB_TOKEN: '${OTHER:-fallback}' },
    })
    const e = entry as { command: string }
    expect(e).toEqual({ command: 'npx' })
    const dropped = warnings.filter((w) => w.code === 'PLACEHOLDER_UNSUPPORTED')
    const defaults = warnings.filter((w) => w.code === 'DEFAULT_DROPPED')
    expect(dropped).toHaveLength(1)
    expect(defaults).toEqual([])
  })

  it('mixed pre-${K} → omitted + PLACEHOLDER_UNSUPPORTED', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      env: { GITHUB_TOKEN: 'pre-${GITHUB_TOKEN}' },
    })
    const e = entry as { command: string }
    expect(e).toEqual({ command: 'npx' })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('PLACEHOLDER_UNSUPPORTED')
    expect(warnings[0]!.field).toBe('GITHUB_TOKEN')
  })

  it('args/cwd emitted', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      cwd: '/tmp/proj',
      env: { FOO: '${FOO}' },
    })
    const e = entry as {
      command: string
      args: string[]
      cwd: string
      env_vars: string[]
    }
    expect(e).toEqual({
      command: 'npx',
      args: ['-y', 'pkg'],
      cwd: '/tmp/proj',
      env_vars: ['FOO'],
    })
    expect(warnings).toEqual([])
  })

  it('placeholder in command → PLACEHOLDER_UNSUPPORTED field command', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: '${CMD}',
      args: [],
      env: { FOO: '${FOO}' },
    })
    const e = entry as { command: string; env_vars?: string[] }
    expect(e).toEqual({ command: '${CMD}', env_vars: ['FOO'] })
    const cmdWarnings = warnings.filter(
      (w) => w.field === 'command' && w.code === 'PLACEHOLDER_UNSUPPORTED',
    )
    expect(cmdWarnings).toHaveLength(1)
  })

  it('placeholder in args → PLACEHOLDER_UNSUPPORTED field args', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: ['-y', '${ARG}'],
      env: { FOO: '${FOO}' },
    })
    const e = entry as {
      command: string
      args: string[]
      env_vars?: string[]
    }
    expect(e).toEqual({
      command: 'npx',
      args: ['-y', '${ARG}'],
      env_vars: ['FOO'],
    })
    const argWarnings = warnings.filter(
      (w) => w.field === 'args' && w.code === 'PLACEHOLDER_UNSUPPORTED',
    )
    expect(argWarnings).toHaveLength(1)
  })

  it('env_vars: matching keys emitted, mismatched omitted + warning; no env/env_vars keys when empty', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      env: { FOO: '${FOO}', BAR: '${BAR}', FOO2: '${FOO}' },
    })
    const e = entry as { command: string; env_vars?: string[]; env?: unknown }
    expect(e.env_vars).toEqual(['FOO', 'BAR'])
    // FOO2 = '${FOO}' has placeholder name !== key → omitted + warning
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('PLACEHOLDER_UNSUPPORTED')
    expect(warnings[0]!.field).toBe('FOO2')
    expect(e).not.toHaveProperty('env')

    const empty = compile({ type: 'stdio', command: 'npx', args: [] })
    const ee = empty.entry as { command: string }
    expect(ee).toEqual({ command: 'npx' })
    expect(ee).not.toHaveProperty('env')
    expect(ee).not.toHaveProperty('env_vars')
    expect(empty.warnings).toEqual([])
  })
})

describe('compile streamable-http', () => {
  it('URL-only → deep equal { url } and zero warnings', () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
    })
    const e = entry as { url: string }
    expect(e).toEqual({ url: 'https://mcp.linear.app/mcp' })
    expect(warnings).toEqual([])
  })

  it("Authorization: 'Bearer ${TOKEN}' → bearer_token_env_var:'TOKEN', no http_headers", () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: 'Bearer ${TOKEN}' },
    })
    const e = entry as {
      url: string
      bearer_token_env_var: string
      http_headers?: unknown
    }
    expect(e).toEqual({
      url: 'https://mcp.linear.app/mcp',
      bearer_token_env_var: 'TOKEN',
    })
    expect(e).not.toHaveProperty('http_headers')
    expect(warnings).toEqual([])
  })

  it("'Bearer ${TOKEN:-x}' → bearer + DEFAULT_DROPPED", () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: 'Bearer ${TOKEN:-fallback}' },
    })
    const e = entry as { bearer_token_env_var?: string }
    expect(e.bearer_token_env_var).toBe('TOKEN')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('DEFAULT_DROPPED')
  })

  it("Authorization: 'Bearer test-token' (static) → http_headers.Authorization", () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: 'Bearer test-token' },
    })
    const e = entry as {
      http_headers: Record<string, string>
      bearer_token_env_var?: unknown
    }
    expect(e.http_headers).toEqual({ Authorization: 'Bearer test-token' })
    expect(e).not.toHaveProperty('bearer_token_env_var')
    expect(warnings).toEqual([])
  })

  it("Authorization: 'Basic ${AUTH}' (placeholder, non-Bearer) → header omitted + PLACEHOLDER_UNSUPPORTED", () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: 'Basic ${AUTH}' },
    })
    const e = entry as { url: string }
    expect(e).toEqual({ url: 'https://mcp.linear.app/mcp' })
    expect(e).not.toHaveProperty('http_headers')
    expect(e).not.toHaveProperty('bearer_token_env_var')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('PLACEHOLDER_UNSUPPORTED')
    expect(warnings[0]!.field).toBe('Authorization')
  })

  it("X-Api: '${V}' → env_http_headers['X-Api']='V'", () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { 'X-Api': '${V}' },
    })
    const e = entry as {
      env_http_headers: Record<string, string>
      http_headers?: unknown
    }
    expect(e.env_http_headers).toEqual({ 'X-Api': 'V' })
    expect(e).not.toHaveProperty('http_headers')
    expect(warnings).toEqual([])
  })

  it("X-Api: '${V:-x}' → env_http_headers + DEFAULT_DROPPED", () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { 'X-Api': '${V:-fallback}' },
    })
    const e = entry as { env_http_headers?: Record<string, string> }
    expect(e.env_http_headers).toEqual({ 'X-Api': 'V' })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('DEFAULT_DROPPED')
  })

  it("X-Api: 'static' → http_headers", () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { 'X-Api': 'static-value' },
    })
    const e = entry as {
      http_headers: Record<string, string>
      env_http_headers?: unknown
    }
    expect(e.http_headers).toEqual({ 'X-Api': 'static-value' })
    expect(e).not.toHaveProperty('env_http_headers')
    expect(warnings).toEqual([])
  })

  it('mixed header → omitted + warning', () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { 'X-Api': 'pre-${V}' },
    })
    const e = entry as { url: string }
    expect(e).toEqual({ url: 'https://mcp.linear.app/mcp' })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('PLACEHOLDER_UNSUPPORTED')
    expect(warnings[0]!.field).toBe('X-Api')
  })

  it('url placeholder → warning, url preserved', () => {
    const { entry, warnings } = compile({
      type: 'streamable-http',
      url: 'https://${HOST}/mcp',
    })
    const e = entry as { url: string }
    expect(e.url).toBe('https://${HOST}/mcp')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('PLACEHOLDER_UNSUPPORTED')
    expect(warnings[0]!.field).toBe('url')
  })
})

describe('compile sse', () => {
  it('returns { entry: null } + TRANSPORT_UNSUPPORTED', () => {
    const { entry, warnings } = compile({
      type: 'sse',
      url: 'https://mcp.linear.app/sse',
    })
    expect(entry).toBe(null)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('TRANSPORT_UNSUPPORTED')
  })
})

describe('secret hygiene', () => {
  it('stdio warnings never leak secret env value', () => {
    const { warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      env: { API_KEY: 'sk-live-xyz' },
    })
    expect(JSON.stringify(warnings)).not.toContain('sk-live-xyz')
  })

  it('static header value never leaks in warnings', () => {
    const { warnings } = compile({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: 'Bearer sk-live-xyz' },
    })
    expect(JSON.stringify(warnings)).not.toContain('sk-live-xyz')
  })
})

describe('detect', () => {
  it('returns false when no file exists (project and global)', async () => {
    const { ctx: sctx, cleanup } = createSandbox()
    try {
      expect(await detect('project', sctx)).toBe(false)
      expect(await detect('global', sctx)).toBe(false)
    } finally {
      cleanup()
    }
  })

  it('returns true after writing the native file (project)', async () => {
    const { dir, ctx: sctx, cleanup } = createSandbox()
    try {
      const fs = await import('node:fs/promises')
      await fs.mkdir(`${dir}/project/.codex`, { recursive: true })
      await fs.writeFile(`${dir}/project/.codex/config.toml`, '# codex\n')
      expect(await detect('project', sctx)).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('returns true after writing the native file (global with CODEX_HOME)', async () => {
    const { dir, cleanup } = createSandbox()
    try {
      const fs = await import('node:fs/promises')
      const homeCtx = createRuntimeContext({
        cwd: `${dir}/project`,
        homeDir: `${dir}/home`,
        platform: 'linux',
        env: { ...process.env, CODEX_HOME: `${dir}/ch` },
        isTTY: false,
      })
      await fs.mkdir(`${dir}/ch`, { recursive: true })
      await fs.writeFile(`${dir}/ch/config.toml`, '# codex\n')
      expect(await detect('global', homeCtx)).toBe(true)
    } finally {
      cleanup()
    }
  })
})

describe('extractServers', () => {
  it('stdio round-trip incl. args/cwd/static env/env_vars string and {name,source:local}', () => {
    const raw = `[mcp_servers.github]
command = "npx"
args = ["-y", "pkg"]
cwd = "/tmp/proj"
env = { GITHUB_TOKEN = "static" }
env_vars = ["FOO", { name = "BAR", source = "local" }]
`
    const { servers, warnings } = extractServers(raw, 'project')
    const github = servers.github
    expect(github).toBeDefined()
    if (github && isStdioServer(github)) {
      expect(github.command).toBe('npx')
      expect(github.args).toEqual(['-y', 'pkg'])
      expect(github.cwd).toBe('/tmp/proj')
      expect(github.env).toEqual({
        GITHUB_TOKEN: 'static',
        FOO: '${FOO}',
        BAR: '${BAR}',
      })
    }
    expect(warnings).toEqual([])
  })

  it('env_vars {name, source:remote} ignored + UNKNOWN_FIELD_DROPPED, no env entry', () => {
    const raw = `[mcp_servers.github]
command = "npx"
env_vars = [{ name = "REMOTE", source = "remote" }]
`
    const { servers, warnings } = extractServers(raw, 'project')
    const github = servers.github
    expect(github).toBeDefined()
    if (github && isStdioServer(github)) {
      expect(github.env).toBeUndefined()
    }
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('UNKNOWN_FIELD_DROPPED')
    expect(warnings[0]!.message).toContain('github')
    expect(warnings[0]!.message).not.toContain('REMOTE')
  })

  it('http round-trip: url, http_headers, env_http_headers → ${VAR}', () => {
    const raw = `[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"
http_headers = { "X-Api" = "static" }
env_http_headers = { "X-Trace" = "TRACE" }
`
    const { servers, warnings } = extractServers(raw, 'project')
    const linear = servers.linear
    expect(linear).toBeDefined()
    if (linear && isHttpServer(linear)) {
      expect(linear.type).toBe('streamable-http')
      expect(linear.url).toBe('https://mcp.linear.app/mcp')
      expect(linear.headers).toEqual({
        'X-Api': 'static',
        'X-Trace': '${TRACE}',
      })
    }
    expect(warnings).toEqual([])
  })

  it('bearer_token_env_var → Authorization: Bearer ${TOKEN} only when absent', () => {
    const raw = `[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"
bearer_token_env_var = "TOKEN"
`
    const { servers } = extractServers(raw, 'project')
    const linear = servers.linear
    expect(linear).toBeDefined()
    if (linear && isHttpServer(linear)) {
      expect(linear.headers).toEqual({
        Authorization: 'Bearer ${TOKEN}',
      })
    }
  })

  it('bearer_token_env_var does not override existing Authorization header', () => {
    const raw = `[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"
http_headers = { Authorization = "Bearer static" }
bearer_token_env_var = "TOKEN"
`
    const { servers } = extractServers(raw, 'project')
    const linear = servers.linear
    expect(linear).toBeDefined()
    if (linear && isHttpServer(linear)) {
      expect(linear.headers).toEqual({
        Authorization: 'Bearer static',
      })
    }
  })

  it('command + url → AMBIGUOUS_ENTRY and url wins', () => {
    const raw = `[mcp_servers.x]
command = "npx"
url = "https://example.com/mcp"
`
    const { servers, warnings } = extractServers(raw, 'project')
    const x = servers.x
    expect(x).toBeDefined()
    if (x && isHttpServer(x)) {
      expect(x.type).toBe('streamable-http')
      expect(x.url).toBe('https://example.com/mcp')
    }
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('AMBIGUOUS_ENTRY')
  })

  it('Codex-only keys → ONE UNKNOWN_FIELD_DROPPED listing key names, no values', () => {
    const raw = `[mcp_servers.github]
command = "npx"
enabled = true
tools = { search = { enabled = true } }
startup_timeout_sec = 30
`
    const { warnings } = extractServers(raw, 'project')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('UNKNOWN_FIELD_DROPPED')
    expect(warnings[0]!.message).toContain('enabled')
    expect(warnings[0]!.message).toContain('tools')
    expect(warnings[0]!.message).toContain('startup_timeout_sec')
    expect(warnings[0]!.message).not.toContain('true')
    expect(warnings[0]!.message).not.toContain('30')
  })

  it('invalid TOML → empty servers, no throw', () => {
    const { servers, warnings } = extractServers(
      '[mcp_servers.git]\ncommand = \n',
      'project',
    )
    expect(servers).toEqual({})
    expect(warnings).toEqual([])
  })

  it('no mcp_servers → empty servers, no throw', () => {
    const { servers, warnings } = extractServers(
      '[other]\nkey = "v"\n',
      'project',
    )
    expect(servers).toEqual({})
    expect(warnings).toEqual([])
  })

  it('entry with neither command nor url → dropped + warning', () => {
    const raw = `[mcp_servers.ghost]
enabled = true
`
    const { servers, warnings } = extractServers(raw, 'project')
    expect(servers).toEqual({})
    expect(warnings).toHaveLength(2)
    expect(
      warnings.some(
        (w) =>
          w.code === 'UNKNOWN_FIELD_DROPPED' &&
          w.message!.includes('no command or url'),
      ),
    ).toBe(true)
    expect(
      warnings.some(
        (w) =>
          w.code === 'UNKNOWN_FIELD_DROPPED' && w.message!.includes('enabled'),
      ),
    ).toBe(true)
  })
})

describe('applyServers', () => {
  const adapterCtx = {
    ...ctx,
    scope: 'project' as const,
    previousManagedNames: new Set<string>(),
  }

  it('empty file + stdio server → contains [mcp_servers.<name>] and parses via parseToml', () => {
    const { content, managedNames } = applyServers(
      '',
      {
        github: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', 'pkg'],
          env: { FOO: '${FOO}' },
        },
      },
      adapterCtx,
    )
    expect(managedNames).toEqual(['github'])
    expect(content).toContain('[mcp_servers.github]')
    expect(content).toContain('command = "npx"')
    expect(content).toContain('args = ["-y", "pkg"]')
    expect(content).toContain('env_vars = ["FOO"]')
    const parsed = parseToml(content)
    expect(parsed).toEqual({
      mcp_servers: {
        github: {
          command: 'npx',
          args: ['-y', 'pkg'],
          env_vars: ['FOO'],
        },
      },
    })
  })

  it('preserves a manual server, its # comment, enabled = true and nested [mcp_servers.x.tools.t]', () => {
    const existing = `# root comment
[other]
enabled = true

[mcp_servers.manual]
command = "manual-cmd"
enabled = true

  # tools comment
  [mcp_servers.manual.tools.search]
  approval_mode = "auto"
`
    const { content, managedNames } = applyServers(
      existing,
      {
        github: { type: 'stdio', command: 'npx', args: [] },
      },
      { ...adapterCtx, previousManagedNames: new Set() },
    )
    expect(managedNames).toEqual(['github'])
    // Manual server preserved.
    expect(content).toContain('[mcp_servers.manual]')
    expect(content).toContain('command = "manual-cmd"')
    expect(content).toContain('enabled = true')
    // Comment preserved.
    expect(content).toContain('# root comment')
    expect(content).toContain('# tools comment')
    // Nested sub-table preserved.
    expect(content).toContain('  [mcp_servers.manual.tools.search]')
    expect(content).toContain('  approval_mode = "auto"')
    // New managed server added.
    expect(content).toContain('[mcp_servers.github]')
    expect(content).toContain('command = "npx"')
    // Parses cleanly.
    expect(() => parseToml(content)).not.toThrow()
  })

  it('removes a previous managed server when no longer in servers', () => {
    const existing = `[mcp_servers.old]
command = "old-cmd"
enabled = true

[mcp_servers.old.tools.search]
enabled = true

[mcp_servers.kept]
command = "kept-cmd"
`
    const { content, managedNames } = applyServers(
      existing,
      {
        kept: { type: 'stdio', command: 'kept-cmd', args: [] },
      },
      { ...adapterCtx, previousManagedNames: new Set(['old', 'kept']) },
    )
    expect(managedNames).toEqual(['kept'])
    expect(content).toContain('[mcp_servers.kept]')
    expect(content).not.toContain('[mcp_servers.old]')
    expect(content).not.toContain('[mcp_servers.old.tools.search]')
  })

  it('sse-only input → managedNames excludes it and no [mcp_servers. block is created', () => {
    const { content, managedNames, warnings } = applyServers(
      '',
      {
        sse: { type: 'sse', url: 'https://example.com/sse' },
      },
      adapterCtx,
    )
    expect(managedNames).toEqual([])
    expect(content).not.toContain('[mcp_servers.')
    // The server is skipped, but the lossy mapping must still reach `sync`.
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('TRANSPORT_UNSUPPORTED')
  })

  it('byte idempotence: r3.content === r2.content for a realistic config', () => {
    const existing = `# project config
[other]
model = "gpt-5"

[mcp_servers.manual]
command = "manual-cmd"
enabled = true
`
    const servers: Record<string, CanonicalServer> = {
      github: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' },
      },
      linear: {
        type: 'streamable-http',
        url: 'https://mcp.linear.app/mcp',
        headers: { Authorization: 'Bearer ${LINEAR_API_KEY}' },
      },
    }
    const r1 = applyServers(existing, servers, adapterCtx)
    const r2 = applyServers(r1.content, servers, {
      ...adapterCtx,
      previousManagedNames: new Set(r1.managedNames),
    })
    const r3 = applyServers(r2.content, servers, {
      ...adapterCtx,
      previousManagedNames: new Set(r2.managedNames),
    })
    expect(r3.content).toBe(r2.content)
    // Idempotent content still parses.
    expect(() => parseToml(r3.content)).not.toThrow()
    expect(r3.managedNames).toEqual(['github', 'linear'])
  })
})
