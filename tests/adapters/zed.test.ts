import { describe, expect, it } from 'vitest'
import {
  compile,
  extractServers,
  applyServers,
  capabilities,
  getConfigPath,
  detect,
} from '$/src/adapters/zed'
import type { CanonicalServer } from '$/src/core/schema'
import { isStdioServer, isHttpServer } from '$/src/core/schema'
import { createRuntimeContext } from '$/src/core/context'
import { createSandbox } from '$/tests/helpers/sandbox'
import { join } from 'node:path'

// Deterministic suite default; win32/darwin are covered by explicit cases below.
const ctx = createRuntimeContext({
  cwd: '/tmp/proj',
  homeDir: '/tmp/home',
  platform: 'linux',
  env: {},
  isTTY: false,
})

describe('zed adapter identity', () => {
  it('capabilities', () => {
    expect(capabilities).toEqual({
      scopes: ['project', 'global'],
      format: 'jsonc',
      envSyntax: 'posix',
      nativeDefault: false,
      nativeDisabled: false,
      cwd: false,
      layout: 'single-file',
      rootKey: 'context_servers',
    })
  })

  it('getConfigPath project and global', () => {
    expect(getConfigPath('project', ctx)).toBe('/tmp/proj/.zed/settings.json')
    // linux (default platform in CI), no XDG_CONFIG_HOME → ~/.config/zed/settings.json
    expect(getConfigPath('global', ctx)).toBe(
      '/tmp/home/.config/zed/settings.json',
    )
  })

  describe('getConfigPath global (OS-aware)', () => {
    it('linux with XDG_CONFIG_HOME', () => {
      const linuxCtx = createRuntimeContext({
        cwd: '/tmp/proj',
        homeDir: '/home/alex',
        platform: 'linux',
        env: { XDG_CONFIG_HOME: '/home/alex/.config' },
        isTTY: false,
      })
      expect(getConfigPath('global', linuxCtx)).toBe(
        '/home/alex/.config/zed/settings.json',
      )
    })

    it('linux without XDG_CONFIG_HOME falls back to ~/.config', () => {
      const linuxCtx = createRuntimeContext({
        cwd: '/tmp/proj',
        homeDir: '/home/alex',
        platform: 'linux',
        env: {},
        isTTY: false,
      })
      expect(getConfigPath('global', linuxCtx)).toBe(
        '/home/alex/.config/zed/settings.json',
      )
    })

    it('darwin uses ~/.config/zed (not Library)', () => {
      const darwinCtx = createRuntimeContext({
        cwd: '/tmp/proj',
        homeDir: '/Users/alex',
        platform: 'darwin',
        env: {},
        isTTY: false,
      })
      expect(getConfigPath('global', darwinCtx)).toBe(
        '/Users/alex/.config/zed/settings.json',
      )
    })

    it('win32 with APPDATA', () => {
      const winCtx = createRuntimeContext({
        cwd: 'C:\\proj',
        homeDir: 'C:\\Users\\alex',
        platform: 'win32',
        env: { APPDATA: 'C:\\Users\\alex\\AppData\\Roaming' },
        isTTY: false,
      })
      expect(getConfigPath('global', winCtx)).toBe(
        'C:\\Users\\alex\\AppData\\Roaming\\Zed\\settings.json',
      )
    })

    it('win32 without APPDATA falls back to ~/AppData/Roaming', () => {
      const winCtx = createRuntimeContext({
        cwd: 'C:\\proj',
        homeDir: 'C:\\Users\\alex',
        platform: 'win32',
        env: {},
        isTTY: false,
      })
      expect(getConfigPath('global', winCtx)).toBe(
        'C:\\Users\\alex\\AppData\\Roaming\\Zed\\settings.json',
      )
    })
  })

  it('detect false for missing file', async () => {
    const { ctx: sctx, cleanup } = createSandbox()
    try {
      expect(await detect('project', sctx)).toBe(false)
    } finally {
      cleanup()
    }
  })
})

describe('zed compile', () => {
  it('stdio server: flat command, ${VAR} unchanged', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      env: { TOKEN: '${TOKEN}' },
    })
    expect(entry).toEqual({
      command: 'npx',
      args: ['-y', 'pkg'],
      env: { TOKEN: '${TOKEN}' },
    })
    expect(warnings).toEqual([])
  })

  it('stdio server: omits empty args and emits env when present', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      env: {},
    })
    expect(entry).toEqual({ command: 'npx', env: {} })
    expect(warnings).toEqual([])
  })

  it('stdio server: key order is command, args, env', () => {
    const { entry } = compile({
      type: 'stdio',
      command: 'npx',
      args: ['-y'],
      env: { A: 'b' },
    })
    expect(Object.keys(entry as Record<string, unknown>)).toEqual([
      'command',
      'args',
      'env',
    ])
  })

  it('stdio server: cwd yields CWD_UNSUPPORTED and is not emitted', () => {
    const { entry, warnings } = compile({
      type: 'stdio',
      command: 'npx',
      args: [],
      cwd: './dir',
    })
    expect(entry).toEqual({ command: 'npx' })
    expect(warnings).toEqual([
      expect.objectContaining({
        code: 'CWD_UNSUPPORTED',
        agent: 'zed',
        field: 'cwd',
      }),
    ])
  })

  it('streamable-http server', () => {
    const { entry } = compile({
      type: 'streamable-http',
      url: 'https://x/mcp',
    })
    expect(entry).toEqual({ url: 'https://x/mcp' })
  })

  it('sse server', () => {
    const { entry } = compile({
      type: 'sse',
      url: 'https://x/sse',
    })
    expect(entry).toEqual({ url: 'https://x/sse' })
  })
})

describe('zed extractServers', () => {
  it('extracts flat stdio (command string) and streamable-http (url)', () => {
    const raw = JSON.stringify({
      context_servers: {
        gh: { command: 'npx', args: ['-y', 'pkg'], env: { A: 'b' } },
        lin: { url: 'https://x/mcp' },
      },
    })
    const { servers, warnings } = extractServers(raw, 'project')
    const gh = servers.gh as Extract<CanonicalServer, { type: 'stdio' }>
    const lin = servers.lin as Extract<
      CanonicalServer,
      { type: 'streamable-http' }
    >
    expect(isStdioServer(gh)).toBe(true)
    expect(gh).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      env: { A: 'b' },
    })
    expect(isHttpServer(lin)).toBe(true)
    expect(lin.type).toBe('streamable-http')
    expect(lin.url).toBe('https://x/mcp')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.code).toBe('TRANSPORT_INFERRED')
  })

  it('extracts legacy nested stdio (command.path)', () => {
    const raw = JSON.stringify({
      context_servers: {
        gh: {
          command: { path: 'npx', args: ['-y', 'pkg'], env: { A: 'b' } },
        },
      },
    })
    const { servers, warnings } = extractServers(raw, 'project')
    expect(servers.gh).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      env: { A: 'b' },
    })
    expect(warnings).toEqual([])
  })

  it('url wins over a flat command and emits AMBIGUOUS_ENTRY', () => {
    const raw = JSON.stringify({
      context_servers: {
        mix: { url: 'https://x/mcp', command: 'npx', args: ['-y'] },
      },
    })
    const { servers, warnings } = extractServers(raw, 'project')
    expect(servers.mix).toEqual({
      type: 'streamable-http',
      url: 'https://x/mcp',
    })
    expect(warnings.map((w) => w.code).sort()).toEqual([
      'AMBIGUOUS_ENTRY',
      'TRANSPORT_INFERRED',
    ])
  })

  it('url wins over a legacy nested command and emits AMBIGUOUS_ENTRY', () => {
    const raw = JSON.stringify({
      context_servers: {
        mix: {
          url: 'https://x/mcp',
          command: { path: 'npx', args: ['-y'] },
        },
      },
    })
    const { servers, warnings } = extractServers(raw, 'project')
    expect(servers.mix).toEqual({
      type: 'streamable-http',
      url: 'https://x/mcp',
    })
    expect(warnings.map((w) => w.code).sort()).toEqual([
      'AMBIGUOUS_ENTRY',
      'TRANSPORT_INFERRED',
    ])
  })

  it('drops invalid entry with UNKNOWN_FIELD_DROPPED', () => {
    const raw = JSON.stringify({
      context_servers: {
        bad: { command: { args: ['-y'] } },
      },
    })
    const { servers, warnings } = extractServers(raw, 'project')
    expect(servers.bad).toBeUndefined()
    expect(warnings).toEqual([
      expect.objectContaining({
        code: 'UNKNOWN_FIELD_DROPPED',
        agent: 'zed',
        server: 'bad',
        field: 'command',
      }),
    ])
  })

  it('filters non-string args/env values', () => {
    const raw = JSON.stringify({
      context_servers: {
        s: { command: 'npx', args: ['-y', 1, 'pkg'], env: { A: 'b', N: 2 } },
      },
    })
    const { servers } = extractServers(raw, 'project')
    expect(servers.s).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      env: { A: 'b' },
    })
  })

  it('defaults args to [] and omits env when no string values', () => {
    const raw = JSON.stringify({
      context_servers: {
        s: { command: 'npx', args: 'nope', env: { N: 1, B: false } },
      },
    })
    const { servers } = extractServers(raw, 'project')
    expect(servers.s).toEqual({ type: 'stdio', command: 'npx', args: [] })
  })

  it('drops empty command string with UNKNOWN_FIELD_DROPPED', () => {
    const raw = JSON.stringify({
      context_servers: { s: { command: '' } },
    })
    const { servers, warnings } = extractServers(raw, 'project')
    expect(servers.s).toBeUndefined()
    expect(warnings[0]!.code).toBe('UNKNOWN_FIELD_DROPPED')
  })
})

describe('zed applyServers', () => {
  it('writes context_servers and prunes previous managed', () => {
    const existing = JSON.stringify({
      context_servers: { old: { command: { path: 'old' } } },
    })
    const { content, managedNames } = applyServers(
      existing,
      { gh: { type: 'stdio', command: 'npx', args: [] } },
      { ...ctx, scope: 'project', previousManagedNames: new Set(['old']) },
    )
    expect(managedNames).toEqual(['gh'])
    const parsed = JSON.parse(content)
    expect(parsed.context_servers.gh).toEqual({
      command: 'npx',
    })
    expect(parsed.context_servers.old).toBeUndefined()
  })
})
