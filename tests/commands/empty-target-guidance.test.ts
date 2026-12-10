import { describe, expect, it, vi, afterEach } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addCommand } from '$/src/commands/add.command'
import { removeCommand } from '$/src/commands/remove.command'
import { syncCommand } from '$/src/commands/sync.command'
import { importCommand } from '$/src/commands/import.command'
import { initCommand } from '$/src/commands/init.command'
import { persistCanonicalConfig } from '$/src/commands/util'
import { loadState, writeState, emptyState } from '$/src/core/state'
import type { RuntimeContext } from '$/src/core/context'
import { createSandbox } from '$/tests/helpers/sandbox'
import {
  formatAgentSyncSkippedNotice,
  formatEmptyTargetsNotice,
  formatInitEmptyTargetsNotice,
} from '$/src/commands/notices'

const originalCwd = process.cwd()

afterEach(() => {
  process.chdir(originalCwd)
})

/**
 * Commands run through the real non-interactive UI (`yes: true` + sandbox
 * `isTTY: false`), so guidance lands on console.log/console.warn exactly as a
 * user would see it. This avoids module-mock identity issues between command
 * entrypoints and `runSync`.
 */
function setupOutput(ctx: RuntimeContext) {
  mkdirSync(ctx.cwd, { recursive: true })
  process.chdir(ctx.cwd)
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  // `restoreMocks: true` resets spies before each test, so create it per test.
  const exitSpy = vi
    .spyOn(process, 'exit')
    .mockImplementation((() => {}) as NodeJS.Process['exit'])
  return { logSpy, warnSpy, errorSpy, exitSpy }
}

const SCHEMA_URL = 'https://example.com/schema.json'

function seedCanonical(
  ctx: RuntimeContext,
  servers: Record<string, unknown> = {},
) {
  persistCanonicalConfig('project', ctx, {
    $schema: SCHEMA_URL,
    mcpServers: servers,
  })
}

function seedState(ctx: RuntimeContext, managedPlugins: string[]) {
  writeState('project', ctx, {
    ...emptyState('project'),
    targets: [],
    agents: {},
    managedPlugins,
  })
}

function seedPlugin(ctx: RuntimeContext, name: string) {
  const dir = join(ctx.cwd, '.agents/plugins', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.json'), `${JSON.stringify({ name })}\n`)
  writeFileSync(join(dir, 'mcp.json'), '{"mcpServers":{}}\n')
}

function readIfExists(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

function snapshot(ctx: RuntimeContext, pluginName: string) {
  const dir = join(ctx.cwd, '.agents/plugins', pluginName)
  return {
    canonical: readIfExists(join(ctx.cwd, '.agents/mcp.json')),
    lock: readIfExists(join(ctx.cwd, '.agents/mcp-lock.json')),
    pluginJson: readIfExists(join(dir, 'plugin.json')),
    pluginMcp: readIfExists(join(dir, 'mcp.json')),
  }
}

function addArgs(overrides: Record<string, unknown> = {}) {
  return {
    yes: true,
    global: false,
    'no-sync': false,
    force: false,
    'extract-secrets': false,
    command: 'npx',
    http: undefined,
    sse: undefined,
    cwd: undefined,
    name: 'web',
    _: [],
    ...overrides,
  }
}

describe('commands empty-target guidance (MCP-9)', () => {
  describe('add', () => {
    it('real: plugin criado e mensagem de add (não a de sync)', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        await addCommand.run!({
          args: addArgs(),
          rawArgs: ['--command=npx'],
        } as unknown as Parameters<NonNullable<typeof addCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatEmptyTargetsNotice('add', { dryRun: false }),
        )
        expect(
          existsSync(join(ctx.cwd, '.agents/plugins/web/plugin.json')),
        ).toBe(true)
        expect(loadState('project', ctx).state.targets).toEqual([])
      } finally {
        cleanup()
      }
    })

    it('dry-run: mensagem condicional e zero escrita', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        await addCommand.run!({
          args: addArgs({ 'dry-run': true }),
          rawArgs: ['--command=npx', '--dry-run'],
        } as unknown as Parameters<NonNullable<typeof addCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatEmptyTargetsNotice('add', { dryRun: true }),
        )
        expect(existsSync(join(ctx.cwd, '.agents/mcp.json'))).toBe(false)
        expect(existsSync(join(ctx.cwd, '.agents/mcp-lock.json'))).toBe(false)
        expect(
          existsSync(join(ctx.cwd, '.agents/plugins/web/plugin.json')),
        ).toBe(false)
      } finally {
        cleanup()
      }
    })

    it('--no-sync real: mensagem atual preservada e plugin criado', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        await addCommand.run!({
          args: addArgs({ 'no-sync': true }),
          rawArgs: ['--command=npx', '--no-sync'],
        } as unknown as Parameters<NonNullable<typeof addCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatAgentSyncSkippedNotice({ dryRun: false }),
        )
        expect(
          existsSync(join(ctx.cwd, '.agents/plugins/web/plugin.json')),
        ).toBe(true)
      } finally {
        cleanup()
      }
    })

    it('--no-sync --dry-run: mensagem condicional e zero escrita', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        await addCommand.run!({
          args: addArgs({ 'no-sync': true, 'dry-run': true }),
          rawArgs: ['--command=npx', '--no-sync', '--dry-run'],
        } as unknown as Parameters<NonNullable<typeof addCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatAgentSyncSkippedNotice({ dryRun: true }),
        )
        expect(existsSync(join(ctx.cwd, '.agents/mcp.json'))).toBe(false)
        expect(
          existsSync(join(ctx.cwd, '.agents/plugins/web/plugin.json')),
        ).toBe(false)
      } finally {
        cleanup()
      }
    })
  })

  describe('remove', () => {
    const alpha = { type: 'stdio', command: 'npx', args: ['-y', 'pkg-a'] }
    const beta = { type: 'stdio', command: 'npx', args: ['-y', 'pkg-b'] }

    it('real: plugin gerenciado limpo e mensagem de remove', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        seedCanonical(ctx, { alpha, beta })
        seedState(ctx, ['alpha', 'beta'])
        seedPlugin(ctx, 'alpha')

        await removeCommand.run!({
          args: { yes: true, global: false, _: ['alpha'] },
          rawArgs: ['alpha'],
        } as unknown as Parameters<NonNullable<typeof removeCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatEmptyTargetsNotice('remove', { dryRun: false }),
        )
        expect(
          existsSync(join(ctx.cwd, '.agents/plugins/alpha/plugin.json')),
        ).toBe(false)
      } finally {
        cleanup()
      }
    })

    it('dry-run: mensagem condicional e canônico/plugin/lock inalterados', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        seedCanonical(ctx, { alpha, beta })
        seedState(ctx, ['alpha', 'beta'])
        seedPlugin(ctx, 'alpha')
        const before = snapshot(ctx, 'alpha')

        await removeCommand.run!({
          args: { yes: true, global: false, _: ['alpha'], 'dry-run': true },
          rawArgs: ['alpha', '--dry-run'],
        } as unknown as Parameters<NonNullable<typeof removeCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatEmptyTargetsNotice('remove', { dryRun: true }),
        )
        expect(snapshot(ctx, 'alpha')).toEqual(before)
      } finally {
        cleanup()
      }
    })
  })

  describe('sync', () => {
    const web = { type: 'streamable-http', url: 'https://example.com/mcp' }

    it('real: plugins sincronizados e mensagem de sync', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        seedCanonical(ctx, { web })

        await syncCommand.run!({
          args: { yes: true, global: false, _: [] },
          rawArgs: [],
        } as unknown as Parameters<NonNullable<typeof syncCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatEmptyTargetsNotice('sync', { dryRun: false }),
        )
        expect(
          existsSync(join(ctx.cwd, '.agents/plugins/web/plugin.json')),
        ).toBe(true)
      } finally {
        cleanup()
      }
    })

    it('dry-run: mensagem condicional e zero escrita', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        seedCanonical(ctx, { web })
        const before = snapshot(ctx, 'web')

        await syncCommand.run!({
          args: { yes: true, global: false, _: [], 'dry-run': true },
          rawArgs: ['--dry-run'],
        } as unknown as Parameters<NonNullable<typeof syncCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatEmptyTargetsNotice('sync', { dryRun: true }),
        )
        expect(snapshot(ctx, 'web')).toEqual(before)
        expect(existsSync(join(ctx.cwd, '.agents/mcp-lock.json'))).toBe(false)
      } finally {
        cleanup()
      }
    })
  })

  describe('import', () => {
    it('real: servidor importado materializado e mensagem de import', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        writeFileSync(
          join(ctx.cwd, '.mcp.json'),
          JSON.stringify({
            mcpServers: {
              github: { type: 'stdio', command: 'npx', args: ['-y', 'pkg'] },
            },
          }),
        )

        await importCommand.run!({
          args: {
            yes: true,
            global: false,
            'no-sync': false,
            force: false,
            'extract-secrets': false,
            _: [],
          },
          rawArgs: [],
        } as unknown as Parameters<NonNullable<typeof importCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatEmptyTargetsNotice('import', { dryRun: false }),
        )
        expect(
          existsSync(join(ctx.cwd, '.agents/plugins/github/plugin.json')),
        ).toBe(true)
      } finally {
        cleanup()
      }
    })

    it('dry-run: mensagem condicional e zero escrita', async () => {
      const { ctx, cleanup } = createSandbox()
      const { logSpy, exitSpy } = setupOutput(ctx)
      try {
        writeFileSync(
          join(ctx.cwd, '.mcp.json'),
          JSON.stringify({
            mcpServers: {
              github: { type: 'stdio', command: 'npx', args: ['-y', 'pkg'] },
            },
          }),
        )
        const before = snapshot(ctx, 'github')

        await importCommand.run!({
          args: {
            yes: true,
            global: false,
            'no-sync': false,
            force: false,
            'extract-secrets': false,
            _: [],
            'dry-run': true,
          },
          rawArgs: ['--dry-run'],
        } as unknown as Parameters<NonNullable<typeof importCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(logSpy).toHaveBeenCalledWith(
          formatEmptyTargetsNotice('import', { dryRun: true }),
        )
        expect(snapshot(ctx, 'github')).toEqual(before)
        expect(existsSync(join(ctx.cwd, '.agents/mcp-lock.json'))).toBe(false)
      } finally {
        cleanup()
      }
    })
  })

  describe('init', () => {
    it('real: aviso atual preservado e canônico criado', async () => {
      const { ctx, cleanup } = createSandbox()
      const { warnSpy, exitSpy } = setupOutput(ctx)
      try {
        await initCommand.run!({
          args: { yes: true, global: false, force: false, _: [] },
          rawArgs: [],
        } as unknown as Parameters<NonNullable<typeof initCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(warnSpy).toHaveBeenCalledWith(
          formatInitEmptyTargetsNotice({ dryRun: false }),
        )
        expect(existsSync(join(ctx.cwd, '.agents/mcp.json'))).toBe(true)
      } finally {
        cleanup()
      }
    })

    it('dry-run: aviso condicional e zero escrita', async () => {
      const { ctx, cleanup } = createSandbox()
      const { warnSpy, exitSpy } = setupOutput(ctx)
      try {
        await initCommand.run!({
          args: {
            yes: true,
            global: false,
            force: false,
            _: [],
            'dry-run': true,
          },
          rawArgs: ['--dry-run'],
        } as unknown as Parameters<NonNullable<typeof initCommand.run>>[0])

        expect(exitSpy).not.toHaveBeenCalled()
        expect(warnSpy).toHaveBeenCalledWith(
          formatInitEmptyTargetsNotice({ dryRun: true }),
        )
        expect(existsSync(join(ctx.cwd, '.agents/mcp.json'))).toBe(false)
        expect(existsSync(join(ctx.cwd, '.agents/mcp-lock.json'))).toBe(false)
      } finally {
        cleanup()
      }
    })
  })
})
