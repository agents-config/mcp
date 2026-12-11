import { describe, expect, it } from 'vitest'
import {
  detectAgents,
  resolveTargets,
  validateAgentFlag,
  adapters,
  getAdapter,
} from '$/src/adapters/index'
import type { AgentId } from '$/src/adapters/types'
import { createRuntimeContext } from '$/src/core/context'
import { createSandbox } from '$/tests/helpers/sandbox'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const codex = getAdapter('codex')

const ctx = createRuntimeContext({
  cwd: '/tmp/proj',
  homeDir: '/tmp/home',
  env: {},
  isTTY: false,
})

describe('adapters index', () => {
  it('validateAgentFlag accepts valid ids', () => {
    expect(validateAgentFlag(['claude-code'])).toEqual(['claude-code'])
    expect(validateAgentFlag(['cursor', 'vscode'])).toEqual([
      'cursor',
      'vscode',
    ])
  })

  it('validateAgentFlag throws on unknown ids', () => {
    expect(() => validateAgentFlag(['not-an-agent'])).toThrow(
      'Unknown agent id(s) in --agents: not-an-agent',
    )
  })

  it('resolveTargets uses flag first', () => {
    const state = {
      version: 2 as const,
      scope: 'project' as const,
      targets: [],
      agents: {},
      managedPlugins: [],
    }
    expect(resolveTargets({ flag: ['cursor'], state, ctx })).toEqual(['cursor'])
  })

  it('resolveTargets falls back to state targets', () => {
    const state = {
      version: 2 as const,
      scope: 'project' as const,
      targets: ['vscode'] as AgentId[],
      agents: {},
      managedPlugins: [],
    }
    expect(resolveTargets({ flag: undefined, state, ctx })).toEqual(['vscode'])
  })

  it('resolveTargets returns empty when nothing resolvable', () => {
    const state = {
      version: 2 as const,
      scope: 'project' as const,
      targets: [],
      agents: {},
      managedPlugins: [],
    }
    expect(resolveTargets({ flag: undefined, state, ctx })).toEqual([])
  })

  it('adapters has all eight agents', () => {
    expect(adapters).toHaveLength(8)
    expect(adapters.map((a) => a.id)).toEqual([
      'claude-code',
      'cursor',
      'vscode',
      'opencode',
      'codex',
      'zed',
      'windsurf',
      'antigravity',
    ])
  })
})

describe('codex detection', () => {
  it('detects project .codex/config.toml', async () => {
    const { ctx, cleanup, dir } = createSandbox()
    try {
      mkdirSync(join(dir, 'project', '.codex'), { recursive: true })
      writeFileSync(join(dir, 'project', '.codex', 'config.toml'), '')
      expect(await codex.detect('project', ctx)).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('detects global $CODEX_HOME/config.toml', async () => {
    const { ctx, cleanup, dir } = createSandbox()
    const codexHome = join(dir, 'codex-home')
    const codexCtx = createRuntimeContext({
      ...ctx,
      env: { ...ctx.env, CODEX_HOME: codexHome },
    })
    try {
      mkdirSync(codexHome, { recursive: true })
      writeFileSync(join(codexHome, 'config.toml'), '')
      expect(await codex.detect('global', codexCtx)).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('detects global ~/.codex/config.toml when CODEX_HOME is unset', async () => {
    const { ctx, cleanup, dir } = createSandbox()
    try {
      mkdirSync(join(dir, 'home', '.codex'), { recursive: true })
      writeFileSync(join(dir, 'home', '.codex', 'config.toml'), '')
      expect(await codex.detect('global', ctx)).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('returns false when no codex config is present', async () => {
    const { ctx, cleanup } = createSandbox()
    try {
      expect(await codex.detect('project', ctx)).toBe(false)
      expect(await codex.detect('global', ctx)).toBe(false)
    } finally {
      cleanup()
    }
  })
})
