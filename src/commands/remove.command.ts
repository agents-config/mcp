/**
 * `remove` command (§11).
 *
 * Remove a server from the canonical config and sync unless `--no-sync`.
 * Unknown name → exit `1`.
 */

import { defineCommand } from 'citty'
import {
  createUiAndCtx,
  configPath,
  persistCanonicalConfig,
  isDryRun,
  isGlobalFlag,
  isYesFlag,
  loadSyncState,
  persistSyncState,
  isNoSyncFlag,
  parseAgentsFlag,
  formatConfigValidationError,
  formatDryRunActions,
  reportStateWarnings,
} from '$/src/commands/util'
import { runSync } from '$/src/commands/sync'
import { formatEmptyTargetsNotice } from '$/src/commands/notices'
import { loadValidatedConfig, ConfigValidationError } from '$/src/core/store'
import type { ConfigScope } from '$/src/core/context'
import { removeManagedPlugin } from '$/src/core/plugins'
import { resolveTargets } from '$/src/adapters/index'

export const removeCommand = defineCommand({
  meta: {
    name: 'remove',
    description: 'Remove a server and clean it from managed agent configs',
  },
  args: {
    'no-sync': {
      type: 'boolean',
      description: 'Remove from canonical without running sync afterwards',
    },
  },
  run: async ({ args, rawArgs }) => {
    const { ctx, ui } = createUiAndCtx({ yes: isYesFlag(args) })
    const scope = (isGlobalFlag(args) ? 'global' : 'project') as ConfigScope
    const path = configPath(scope, ctx)
    const dryRun = isDryRun(args)
    const noSync = isNoSyncFlag(args, rawArgs)
    const yes = isYesFlag(args)
    const agentsFlag = parseAgentsFlag(args, rawArgs)
    const name = args._?.[0] as string | undefined

    if (!name) {
      ui.error('Usage: agents-mcp remove <name>')
      process.exit(2)
    }

    // Load + validate canonical config, reporting ConfigValidationError cleanly.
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
      ui.error(`No canonical config at ${path}. Run 'agents-mcp init' first.`)
      process.exit(1)
    }

    const servers = {
      ...(validated.config.mcpServers as Record<string, unknown>),
    }
    if (!(name in servers)) {
      ui.error(`Unknown server \`${name}\`. Not found in canonical config.`)
      process.exit(1)
    }

    // Load the state before changing the canonical config.
    const stateResult = loadSyncState(scope, ctx)
    const state = stateResult.state

    delete servers[name]

    // Planned file operations for the --dry-run preview (zero disk writes).
    const planned: { type: 'write' | 'remove'; path: string }[] = []
    planned.push({ type: 'write', path })

    if (!dryRun) {
      persistCanonicalConfig(scope, ctx, {
        $schema: validated.config.$schema,
        mcpServers: servers,
      })
    }

    ui.note(`Removed server \`${name}\` from canonical config`)

    if (dryRun) {
      // Zero-target dry-run must mirror the real `runSync` cleanup in the
      // preview: plan the managed plugin removal (no disk writes) and use the
      // approved conditional guidance (MCP-9).
      const targets = resolveTargets({ flag: agentsFlag, state, ctx })
      if (targets.length === 0) {
        const removal = removeManagedPlugin({
          scope,
          ctx,
          name,
          managedPlugins: state.managedPlugins,
          dryRun: true,
        })
        for (const removedPath of removal.removed) {
          planned.push({ type: 'remove', path: removedPath })
        }
      }
      // Dry-run preview of planned file operations (zero disk writes).
      ui.note(formatDryRunActions(planned))
      if (targets.length === 0) {
        ui.note(formatEmptyTargetsNotice('remove', { dryRun: true }))
      }
      return
    }

    if (noSync) {
      // `remove --no-sync` escreve o estado diretamente (nao delega a
      // `runSync`), entao reporta avisos de estado antes de gravar. No caminho
      // normal (com sync) o `runSync` ja reporta os avisos; nao duplicar aqui.
      reportStateWarnings(ui, stateResult.warnings)
      const removal = removeManagedPlugin({
        scope,
        ctx,
        name,
        managedPlugins: state.managedPlugins,
        dryRun: false,
      })

      if (removal.ok) {
        const nextState = {
          ...state,
          scope,
          targets: state.targets,
          agents: { ...state.agents },
          managedPlugins: state.managedPlugins.filter((n) => n !== name),
        }
        persistSyncState(scope, ctx, nextState)
        if (removal.removed.length > 0) {
          ui.note(
            `Agent sync skipped (--no-sync): the managed plugin of \`${name}\` was cleaned. Run \`agents-mcp sync\` to sync agents later.`,
          )
        }
      } else {
        for (const err of removal.errors) {
          ui.error(err)
        }
        ui.note(
          `Server \`${name}\` was removed from canonical, but plugin files remain and will be reprocessed on the next \`sync\`.`,
        )
        process.exit(1)
        return
      }
    } else {
      const summary = await runSync({
        scope,
        ctx,
        flag: agentsFlag,
        dryRun: false,
        yes,
        // B7: removing a server in a project without targets succeeds and
        // cleans up the managed plugin.
        allowEmptyTargets: true,
        emptyTargetsContext: 'remove',
      })
      if (summary.errors.length > 0) {
        process.exit(1)
      }
    }
  },
})
