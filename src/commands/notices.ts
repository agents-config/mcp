/**
 * Approved CLI guidance copy for flows without target agents (MCP-9).
 *
 * Pure formatters (no I/O) so `runSync`, `remove --dry-run`, and `init` share
 * the exact same `en-US` strings and keep real vs. `--dry-run` wording in sync.
 */

export type EmptyTargetsContext = 'add' | 'remove' | 'sync' | 'import'

interface NoticeVariants {
  readonly real: string
  readonly dryRun: string
}

function pick(variants: NoticeVariants, dryRun: boolean): string {
  return dryRun ? variants.dryRun : variants.real
}

const EMPTY_TARGETS_NOTICES: Record<EmptyTargetsContext, NoticeVariants> = {
  add: {
    real: 'No target agents configured: the default plugin was updated in .agents/plugins/, and no agent was synced. Run `agents-mcp sync --agents <list>` (e.g. `--agents cursor,vscode`) to sync agents later.',
    dryRun:
      'Dry run — no target agents configured: the default plugin would be updated in .agents/plugins/, and no agent would be synced. Run `agents-mcp sync --agents <list>` to sync agents.',
  },
  remove: {
    real: 'No target agents configured: the managed plugin was cleaned up in .agents/plugins/, and there were no agent files to update.',
    dryRun:
      'Dry run — no target agents configured: the managed plugin would be cleaned up in .agents/plugins/, and no agent files would be updated.',
  },
  sync: {
    real: 'No target agents configured: plugin files in .agents/plugins/ were synchronized, but no agent was synced. Pass `--agents <list>` (e.g. `--agents cursor,vscode`) or run `agents-mcp init` to configure target agents.',
    dryRun:
      'Dry run — no target agents configured: plugin files in .agents/plugins/ would be synchronized, and no agent would be synced. Pass `--agents <list>` or run `agents-mcp init` to configure target agents.',
  },
  import: {
    real: 'No target agents configured: imported server(s) were materialized in .agents/plugins/, but no agent was synced. Run `agents-mcp sync --agents <list>` to sync agents later.',
    dryRun:
      'Dry run — no target agents configured: imported server(s) would be materialized in .agents/plugins/, and no agent would be synced. Run `agents-mcp sync --agents <list>` to sync agents.',
  },
}

const AGENT_SYNC_SKIPPED_NOTICE: NoticeVariants = {
  real: 'Agent sync skipped (--no-sync): plugin files were updated in .agents/plugins/ and no agent was synced.',
  dryRun:
    'Dry run — agent sync skipped (--no-sync): plugin files would be updated in .agents/plugins/ and no agent would be synced.',
}

const INIT_EMPTY_TARGETS_NOTICE: NoticeVariants = {
  real: 'No target agents configured. Continuing with an empty target list; run `agents-mcp sync --agents <list>` (e.g. `--agents cursor,vscode`) to sync later.',
  dryRun:
    'Dry run — no target agents configured. Would continue with an empty target list; run `agents-mcp sync --agents <list>` to sync agents later.',
}

export function formatEmptyTargetsNotice(
  context: EmptyTargetsContext,
  { dryRun }: { dryRun: boolean },
): string {
  return pick(EMPTY_TARGETS_NOTICES[context], dryRun)
}

export function formatAgentSyncSkippedNotice({
  dryRun,
}: {
  dryRun: boolean
}): string {
  return pick(AGENT_SYNC_SKIPPED_NOTICE, dryRun)
}

export function formatInitEmptyTargetsNotice({
  dryRun,
}: {
  dryRun: boolean
}): string {
  return pick(INIT_EMPTY_TARGETS_NOTICE, dryRun)
}
