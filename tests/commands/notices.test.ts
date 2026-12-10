import { describe, expect, it } from 'vitest'
import {
  formatAgentSyncSkippedNotice,
  formatEmptyTargetsNotice,
  formatInitEmptyTargetsNotice,
} from '$/src/commands/notices'

/**
 * Exact approved copy (MCP-9). Keep these literals hardcoded: asserting against
 * the formatter itself would be vacuous.
 */
const CASES: Array<{ name: string; actual: () => string; expected: string }> = [
  {
    name: 'add (real)',
    actual: () => formatEmptyTargetsNotice('add', { dryRun: false }),
    expected:
      'No target agents configured: the default plugin was updated in .agents/plugins/, and no agent was synced. Run `agents-mcp sync --agents <list>` (e.g. `--agents cursor,vscode`) to sync agents later.',
  },
  {
    name: 'add (dry-run)',
    actual: () => formatEmptyTargetsNotice('add', { dryRun: true }),
    expected:
      'Dry run — no target agents configured: the default plugin would be updated in .agents/plugins/, and no agent would be synced. Run `agents-mcp sync --agents <list>` to sync agents.',
  },
  {
    name: 'add --no-sync (real)',
    actual: () => formatAgentSyncSkippedNotice({ dryRun: false }),
    expected:
      'Agent sync skipped (--no-sync): plugin files were updated in .agents/plugins/ and no agent was synced.',
  },
  {
    name: 'add --no-sync (dry-run)',
    actual: () => formatAgentSyncSkippedNotice({ dryRun: true }),
    expected:
      'Dry run — agent sync skipped (--no-sync): plugin files would be updated in .agents/plugins/ and no agent would be synced.',
  },
  {
    name: 'remove (real)',
    actual: () => formatEmptyTargetsNotice('remove', { dryRun: false }),
    expected:
      'No target agents configured: the managed plugin was cleaned up in .agents/plugins/, and there were no agent files to update.',
  },
  {
    name: 'remove (dry-run)',
    actual: () => formatEmptyTargetsNotice('remove', { dryRun: true }),
    expected:
      'Dry run — no target agents configured: the managed plugin would be cleaned up in .agents/plugins/, and no agent files would be updated.',
  },
  {
    name: 'sync (real)',
    actual: () => formatEmptyTargetsNotice('sync', { dryRun: false }),
    expected:
      'No target agents configured: plugin files in .agents/plugins/ were synchronized, but no agent was synced. Pass `--agents <list>` (e.g. `--agents cursor,vscode`) or run `agents-mcp init` to configure target agents.',
  },
  {
    name: 'sync (dry-run)',
    actual: () => formatEmptyTargetsNotice('sync', { dryRun: true }),
    expected:
      'Dry run — no target agents configured: plugin files in .agents/plugins/ would be synchronized, and no agent would be synced. Pass `--agents <list>` or run `agents-mcp init` to configure target agents.',
  },
  {
    name: 'import (real)',
    actual: () => formatEmptyTargetsNotice('import', { dryRun: false }),
    expected:
      'No target agents configured: imported server(s) were materialized in .agents/plugins/, but no agent was synced. Run `agents-mcp sync --agents <list>` to sync agents later.',
  },
  {
    name: 'import (dry-run)',
    actual: () => formatEmptyTargetsNotice('import', { dryRun: true }),
    expected:
      'Dry run — no target agents configured: imported server(s) would be materialized in .agents/plugins/, and no agent would be synced. Run `agents-mcp sync --agents <list>` to sync agents.',
  },
  {
    name: 'init (real)',
    actual: () => formatInitEmptyTargetsNotice({ dryRun: false }),
    expected:
      'No target agents configured. Continuing with an empty target list; run `agents-mcp sync --agents <list>` (e.g. `--agents cursor,vscode`) to sync later.',
  },
  {
    name: 'init (dry-run)',
    actual: () => formatInitEmptyTargetsNotice({ dryRun: true }),
    expected:
      'Dry run — no target agents configured. Would continue with an empty target list; run `agents-mcp sync --agents <list>` to sync agents later.',
  },
]

describe('commands notices (MCP-9)', () => {
  it.each(CASES)('$name usa a cópia aprovada exata', ({ actual, expected }) => {
    expect(actual()).toBe(expected)
  })
})
