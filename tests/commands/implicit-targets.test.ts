import { describe, expect, it, vi, afterEach } from 'vitest'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSync } from '$/src/commands/sync'
import { addCommand } from '$/src/commands/add.command'
import { initCommand } from '$/src/commands/init.command'
import { createUiAndCtx, persistCanonicalConfig } from '$/src/commands/util'
import { loadState } from '$/src/core/state'
import type { PromptUi } from '$/src/ui/prompts'
import { createSandbox } from '$/tests/helpers/sandbox'

vi.mock('$/src/commands/util', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, createUiAndCtx: vi.fn() }
})

const originalCwd = process.cwd()

afterEach(() => {
  process.chdir(originalCwd)
})

function setupUi(ctx: ReturnType<typeof createSandbox>['ctx']) {
  // Some internal paths resolve through process.cwd(); keep it inside the
  // sandbox for the duration of the test and restore it in afterEach.
  mkdirSync(ctx.cwd, { recursive: true })
  process.chdir(ctx.cwd)
  const ui = {
    error: vi.fn(),
    warn: vi.fn(),
    note: vi.fn(),
  }
  vi.mocked(createUiAndCtx).mockImplementation(() => ({
    ctx,
    ui: ui as unknown as PromptUi,
  }))
  // Create the exit spy inside the test: vitest's `restoreMocks: true` runs
  // before each test and would detach a module-scope spy, making the
  // assertion vacuous (and letting a real exit kill the worker).
  const exitSpy = vi
    .spyOn(process, 'exit')
    .mockImplementation((() => {}) as NodeJS.Process['exit'])
  return { ui, exitSpy }
}

function baseAddArgs(overrides: Record<string, unknown> = {}) {
  return {
    yes: true,
    global: false,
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

const SCHEMA_URL = 'https://example.com/schema.json'

function seedVscodeDir(ctx: ReturnType<typeof createSandbox>['ctx']) {
  mkdirSync(join(ctx.cwd, '.vscode'), { recursive: true })
}

function seedEmptyCanonicalWithVscodeDir(
  ctx: ReturnType<typeof createSandbox>['ctx'],
) {
  seedVscodeDir(ctx)
  persistCanonicalConfig('project', ctx, {
    $schema: SCHEMA_URL,
    mcpServers: {},
  })
}

function seedCanonicalWebWithVscodeDir(
  ctx: ReturnType<typeof createSandbox>['ctx'],
) {
  seedVscodeDir(ctx)
  persistCanonicalConfig('project', ctx, {
    $schema: SCHEMA_URL,
    mcpServers: {
      web: { type: 'stdio', command: 'npx', args: ['-y', 'pkg'] },
    },
  })
}

describe('commands implicit targets (MCP-15)', () => {
  it('R1: runSync sem alvos com .vscode/ presente não escreve .vscode/mcp.json e targets fica []', async () => {
    const { ctx, cleanup } = createSandbox()
    const { ui, exitSpy } = setupUi(ctx)
    try {
      seedCanonicalWebWithVscodeDir(ctx)

      const summary = await runSync({
        scope: 'project',
        ctx,
        flag: undefined,
        dryRun: false,
        yes: true,
        allowEmptyTargets: true,
      })

      expect(exitSpy).not.toHaveBeenCalled()
      expect(ui.note).toHaveBeenCalledWith(
        expect.stringContaining('No target agents configured'),
      )
      expect(summary.targets).toEqual([])
      expect(existsSync(join(ctx.cwd, '.vscode', 'mcp.json'))).toBe(false)
      expect(existsSync(join(ctx.cwd, '.agents/plugins/web/plugin.json'))).toBe(
        true,
      )
      expect(existsSync(join(ctx.cwd, '.agents/plugins/web/mcp.json'))).toBe(
        true,
      )

      const state = loadState('project', ctx).state
      expect(state.targets).toEqual([])
    } finally {
      cleanup()
    }
  })

  it('R2: add sem --agents e sem --no-sync não escreve .vscode/mcp.json; lock targets []', async () => {
    const { ctx, cleanup } = createSandbox()
    const { ui, exitSpy } = setupUi(ctx)
    try {
      seedEmptyCanonicalWithVscodeDir(ctx)

      await addCommand.run!({
        args: baseAddArgs(),
        rawArgs: ['--command=npx'],
      } as unknown as Parameters<NonNullable<typeof addCommand.run>>[0])

      expect(exitSpy).not.toHaveBeenCalled()
      expect(ui.note).toHaveBeenCalledWith(
        expect.stringContaining('No target agents configured'),
      )
      expect(existsSync(join(ctx.cwd, '.vscode', 'mcp.json'))).toBe(false)
      expect(existsSync(join(ctx.cwd, '.agents/mcp.json'))).toBe(true)
      expect(existsSync(join(ctx.cwd, '.agents/plugins/web/plugin.json'))).toBe(
        true,
      )

      const state = loadState('project', ctx).state
      expect(state.targets).toEqual([])
    } finally {
      cleanup()
    }
  })

  it('R3: init --yes sem --agents não escreve .vscode/mcp.json; targets []', async () => {
    const { ctx, cleanup } = createSandbox()
    const { exitSpy } = setupUi(ctx)
    try {
      seedVscodeDir(ctx)

      await initCommand.run!({
        args: { yes: true, global: false, force: false },
        rawArgs: [],
      } as unknown as Parameters<NonNullable<typeof initCommand.run>>[0])

      expect(exitSpy).not.toHaveBeenCalled()
      expect(existsSync(join(ctx.cwd, '.vscode', 'mcp.json'))).toBe(false)
      const state = loadState('project', ctx).state
      expect(state.targets).toEqual([])
    } finally {
      cleanup()
    }
  })

  it('R4: runSync --agents vscode escreve .vscode/mcp.json com o servidor', async () => {
    const { ctx, cleanup } = createSandbox()
    const { exitSpy } = setupUi(ctx)
    try {
      seedCanonicalWebWithVscodeDir(ctx)

      const summary = await runSync({
        scope: 'project',
        ctx,
        flag: ['vscode'],
        dryRun: false,
        yes: true,
        allowEmptyTargets: true,
      })

      expect(exitSpy).not.toHaveBeenCalled()
      expect(summary.targets).toEqual(['vscode'])
      const content = readFileSync(join(ctx.cwd, '.vscode', 'mcp.json'), 'utf8')
      expect(content).toContain('web')
      expect(content).toContain('"command": "npx"')
    } finally {
      cleanup()
    }
  })

  it('R5: add --agents=vscode escreve .vscode/mcp.json e lock targets [vscode]', async () => {
    const { ctx, cleanup } = createSandbox()
    const { exitSpy } = setupUi(ctx)
    try {
      seedEmptyCanonicalWithVscodeDir(ctx)

      await addCommand.run!({
        args: baseAddArgs({ agents: 'vscode' }),
        rawArgs: ['--command=npx', '--agents=vscode'],
      } as unknown as Parameters<NonNullable<typeof addCommand.run>>[0])

      expect(exitSpy).not.toHaveBeenCalled()
      expect(existsSync(join(ctx.cwd, '.vscode', 'mcp.json'))).toBe(true)
      const state = loadState('project', ctx).state
      expect(state.targets).toEqual(['vscode'])
    } finally {
      cleanup()
    }
  })
})
