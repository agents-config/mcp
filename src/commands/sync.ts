/**
 * `sync` command (§11).
 *
 * Validate canonical config → resolve targets → compile per adapter → write
 * native files → update sync state → print summary. Byte-idempotent: a second
 * run produces no byte changes. Exports `runSync` for reuse by `add`/`remove`.
 */

import { join } from 'node:path'
import {
  createUiAndCtx,
  configPath,
  formatConfigValidationError,
  formatDryRunActions,
  writeFileAtomic,
  persistSyncState,
  loadSyncState,
} from '$/src/commands/util'
import { resolveTargets, getAdapter } from '$/src/adapters/index'
import type { AgentId } from '$/src/adapters/types'
import { AGENTS_DIR } from '$/src/config'
import type { CanonicalServer } from '$/src/core/schema'
import type { ConfigScope, RuntimeContext } from '$/src/core/context'
import { loadValidatedConfig, ConfigValidationError } from '$/src/core/store'
import { toPortablePath } from '$/src/core/portable-path'
import { readTextFile } from '$/src/core/fs-atomic'
import { syncPluginFiles, removeManagedPlugin } from '$/src/core/plugins'
import {
  formatAgentSyncSkippedNotice,
  formatEmptyTargetsNotice,
  type EmptyTargetsContext,
} from '$/src/commands/notices'

export interface SyncOptions {
  scope: ConfigScope
  ctx: RuntimeContext
  flag: readonly string[] | undefined
  dryRun: boolean
  yes: boolean
  /**
   * When `true`, does not print the plugin error block. Used by `add`,
   * which reports the same failures once in its own summary.
   */
  quietErrors?: boolean
  /**
   * `add --no-sync`: generates only the plugin; does not resolve or write agents.
   * `state.targets` and `state.agents` are preserved.
   */
  skipAgentSync?: boolean
  /**
   * `add`: allows zero resolvable targets; keeps generating plugins.
   * Without it, zero targets keeps current behavior (error + exit 1).
   */
  allowEmptyTargets?: boolean
  /**
   * B8: when defined, `sync` writes/validates only plugins whose names are in
   * this list. Used by `add` to never fail because of an unmanaged unrelated
   * plugin.
   */
  onlyPluginNames?: readonly string[]
  /**
   * MCP-9: selects the approved zero-target guidance copy for the calling
   * command. Defaults to the generic `sync` wording so direct `runSync`
   * callers stay accurate.
   */
  emptyTargetsContext?: EmptyTargetsContext
}

export interface SyncSummary {
  scope: ConfigScope
  targets: AgentId[]
  written: string[]
  warnings: string[]
  errors: string[]
}

export async function runSync(options: SyncOptions): Promise<SyncSummary> {
  const {
    scope,
    ctx,
    flag,
    dryRun,
    yes,
    quietErrors = false,
    skipAgentSync = false,
    allowEmptyTargets = false,
    onlyPluginNames = undefined,
    emptyTargetsContext = 'sync',
  } = options
  const { ui } = createUiAndCtx({ yes })

  // 1. Load + validate canonical config.
  let validated
  try {
    validated = loadValidatedConfig(scope, ctx)
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      ui.error(formatConfigValidationError(err))
      process.exit(1)
    }
    throw err
  }
  if (!validated) {
    ui.note(
      `No canonical config at ${configPath(scope, ctx)}. Nothing to sync.`,
    )
    return { scope, targets: [], written: [], warnings: [], errors: [] }
  }
  const { config, warnings: configWarnings } = validated

  // 2. Resolve targets: flag → state; detection never authorizes writes.
  // In `skipAgentSync` (`add --no-sync`) there is no agent resolution: the
  // plugin phase still runs, but without native files and without touching
  // agent state.
  const stateResult = loadSyncState(scope, ctx)
  const state = stateResult.state
  const targets = skipAgentSync ? [] : resolveTargets({ flag, state, ctx })

  if (!skipAgentSync && targets.length === 0 && !allowEmptyTargets) {
    // Strict default: direct `runSync` callers, `remove`, and `import` keep
    // exiting 1. The `sync` command opts in via `allowEmptyTargets`.
    // The summary is never printed on this path, so surface state warnings
    // here or an unsupported/corrupt lock would be discarded silently.
    for (const w of stateResult.warnings) {
      ui.warn(w)
    }
    ui.error(
      'No resolvable target agents. Pass --agents <list> (e.g. --agents cursor,vscode).',
    )
    process.exit(1)
  }

  const allWarnings: Array<{ code: string; agent?: string; message: string }> =
    [
      ...configWarnings.map((w) => ({
        code: 'SCHEMA',
        agent: undefined,
        message: w,
      })),
      ...stateResult.warnings.map((w) => ({
        code: 'STATE',
        agent: undefined,
        message: w,
      })),
    ]
  // 3. Compile + write per target adapter.
  const written: string[] = []
  // Planned file operations for the --dry-run preview (zero disk writes).
  const planned: { type: 'write' | 'remove'; path: string }[] = []
  // Preserve existing agent records; only overwrite the agents being synced.
  const nextAgents: Record<
    string,
    { path: string; names: string[]; updatedAt: string }
  > = { ...state.agents }
  const now = new Date().toISOString()

  for (const agentId of targets) {
    const adapter = getAdapter(agentId)
    const nativePath = adapter.getConfigPath(scope, ctx)
    if (nativePath === null) {
      // antigravity writes per-plugin files (no single native config path);
      // it is handled by the plugin sync phase below, not here.
      if (agentId !== 'antigravity') {
        allWarnings.push({
          code: 'SCOPE_UNSUPPORTED',
          agent: agentId,
          message: `${agentId} does not support ${scope} scope`,
        })
      }
      continue
    }

    const serversForAgent: Record<string, CanonicalServer> = {}
    for (const [name, server] of Object.entries(config.mcpServers)) {
      serversForAgent[name] = server
    }

    const previous = new Set<string>(state.agents[agentId]?.names ?? [])
    const existing = readTextFile(nativePath)

    const { content, managedNames, warnings } = adapter.applyServers(
      existing,
      serversForAgent,
      {
        ...ctx,
        scope,
        previousManagedNames: previous,
      },
    )
    allWarnings.push(...warnings)

    planned.push({ type: 'write', path: nativePath })
    if (!dryRun) {
      writeFileAtomic(nativePath, content)
      written.push(nativePath)
    }

    const portablePath = toPortablePath(nativePath, scope, ctx)
    const existingAgent = state.agents[agentId]
    const namesChanged =
      !existingAgent ||
      existingAgent.path !== portablePath ||
      existingAgent.names.length !== managedNames.length ||
      managedNames.some((n) => !existingAgent.names.includes(n))
    // Refresh per-agent updatedAt only when names/portable path actually change
    // (byte-idempotence of state).
    nextAgents[agentId] = {
      path: portablePath,
      names: [...managedNames],
      updatedAt: namesChanged ? now : (existingAgent?.updatedAt ?? now),
    }
  }

  // 3b. Plugin sync: .agents/mcp.json is authoritative — for every canonical
  // server generate/overwrite .agents/plugins/<name>/ (plugin.json +
  // mcp.json always; mcp_config.json when antigravity is targeted) and adopt
  // the name into managedPlugins, regardless of pre-existing directories or
  // lock membership. Files in the plugin directory other than the three
  // managed filenames are never touched. Names not declared in .agents/mcp.json
  // are never visited (unmanaged dirs outside the canonical config stay
  // untouched and unreported).
  const includeAntigravity = skipAgentSync
    ? Boolean(
        flag?.includes('antigravity') || state.targets.includes('antigravity'),
      )
    : targets.includes('antigravity')
  const canonicalNames = Object.keys(config.mcpServers)
  const nextManagedPlugins = new Set<string>(
    state.managedPlugins.filter((n) => canonicalNames.includes(n)),
  )
  /** Canonical names whose plugin (including `mcp_config.json` when antigravity
   * is targeted) was written successfully this run. */
  const syncedPluginNames = new Set<string>()
  for (const [name, server] of Object.entries(config.mcpServers)) {
    // B8: when `onlyPluginNames` is set, generate only the requested plugins
    // requested (e.g. `add` writes only the plugin for the newly added server).
    if (onlyPluginNames && !onlyPluginNames.includes(name)) {
      continue
    }

    const result = syncPluginFiles({
      name,
      server,
      scope,
      ctx,
      includeAntigravity,
      dryRun,
    })

    if (result.ok) {
      nextManagedPlugins.add(name)
      syncedPluginNames.add(name)
      if (!dryRun) {
        written.push(...result.written)
      } else {
        for (const p of result.written) {
          planned.push({ type: 'write', path: p })
        }
      }
    } else {
      allWarnings.push({
        code: 'PLUGIN_WRITE_ERROR',
        agent: undefined,
        message: `Failed to generate plugin \`${name}\`: ${result.errors.join('; ')}`,
      })
    }
  }

  // Prune stale plugins: servers that left the canonical (removed by `remove`
  // or manually) clean their managed files and leave the managed-plugins state.
  // Manual files and non-empty directories are preserved by `removeManagedPlugin`.
  const stalePlugins = state.managedPlugins.filter(
    (n) => !canonicalNames.includes(n),
  )
  for (const name of stalePlugins) {
    const result = removeManagedPlugin({
      scope,
      ctx,
      name,
      managedPlugins: state.managedPlugins,
      dryRun,
    })
    if (!result.ok) {
      // Cleanup failure (e.g. plugin.json became a directory -> EISDIR): keep
      // the name in nextManagedPlugins so the next `sync` retries, instead of
      // dropping the plugin from state and leaving the directory orphaned without
      // reprocessing. The error is already in allWarnings and will be reported
      // in summary.errors (and exit 1 via sync.command).
      nextManagedPlugins.add(name)
      allWarnings.push({
        code: 'PLUGIN_CLEANUP_ERROR',
        agent: undefined,
        message: `Failed to remove plugin \`${name}\`: ${result.errors.join('; ')}`,
      })
    } else {
      for (const p of result.removed) {
        planned.push({ type: 'remove', path: p })
      }
    }
  }

  // 4a. Antigravity agent-state lifecycle: record `state.agents.antigravity`
  // when antigravity is targeted (path = .agents/plugins dir, names = plugins
  // whose sync succeeded this run). When antigravity is not targeted, its
  // state is preserved non-destructively (ADR-0013), symmetrically with all
  // other adapters. `mcp_config.json` files are only removed when their owning
  // server leaves the canonical config (stale plugin cleanup above).
  if (!skipAgentSync && targets.includes('antigravity')) {
    const base = scope === 'project' ? ctx.cwd : ctx.homeDir
    const antigravityPath = join(base, AGENTS_DIR, 'plugins')
    const portablePath = toPortablePath(antigravityPath, scope, ctx)
    const existing = state.agents['antigravity']
    const names = [...syncedPluginNames]
    const namesChanged =
      !existing ||
      existing.path !== portablePath ||
      existing.names.length !== names.length ||
      names.some((n) => !existing.names.includes(n))
    nextAgents['antigravity'] = {
      path: portablePath,
      names,
      updatedAt: namesChanged ? now : (existing?.updatedAt ?? now),
    }
  }

  // 4. Update sync state (persist targets + per-agent managed names + plugins).
  // `--agents <list>` is additive: append newly requested valid targets to the
  // persisted list (deduplicated, preserving order) instead of overwriting it
  // (ADR-0013). Plain `sync` keeps the resolved targets (state.targets, or the
  // auto-detected ones when state.targets was empty).
  const nextTargets = skipAgentSync
    ? state.targets
    : [...state.targets, ...targets.filter((id) => !state.targets.includes(id))]
  const nextState = {
    ...state,
    scope,
    targets: nextTargets,
    agents: nextAgents,
    managedPlugins: [...nextManagedPlugins],
  }
  if (!dryRun) {
    persistSyncState(scope, ctx, nextState)
  }

  // --dry-run preview: show planned file operations, zero disk writes.
  if (dryRun && planned.length > 0) {
    ui.note(formatDryRunActions(planned))
  }

  // 5. Print summary.
  const isPluginError = (code: string): boolean =>
    code === 'PLUGIN_WRITE_ERROR' || code === 'PLUGIN_CLEANUP_ERROR'
  const pluginErrors = allWarnings
    .filter((w) => isPluginError(w.code))
    .map((w) => w.message)
  const summaryWarnings = allWarnings
    .filter((w) => !isPluginError(w.code))
    .map((w) => w.message)

  if (pluginErrors.length > 0) {
    if (!quietErrors) {
      ui.error(
        `Partial sync completed with failures: ${pluginErrors.length} plugin(s) could not be synced.`,
      )
      for (const e of pluginErrors) {
        ui.error(e)
      }
      ui.note(
        'Re-run `agents-mcp sync` after resolving the issues above. .agents/mcp.json was kept.',
      )
    }
  } else if (skipAgentSync) {
    // `add --no-sync`: agents were not synced, only plugins.
    ui.note(formatAgentSyncSkippedNotice({ dryRun }))
  } else if (targets.length === 0 && allowEmptyTargets) {
    // Zero resolvable targets: command-specific guidance (MCP-9).
    ui.note(formatEmptyTargetsNotice(emptyTargetsContext, { dryRun }))
  } else {
    ui.note(
      `Synced ${targets.length} target(s) across ${written.length} file(s)`,
    )
  }
  for (const w of summaryWarnings) {
    ui.warn(w)
  }

  return {
    scope,
    targets,
    written,
    warnings: summaryWarnings,
    errors: pluginErrors,
  }
}
