/**
 * OpenAI Codex adapter.
 *
 * Project: `.codex/config.toml` (cwd). Global: `$CODEX_HOME/config.toml` or
 * `~/.codex/config.toml`. Root key: `mcp_servers`. Env syntax: env-vars
 * (`${VAR}` is NOT interpolated; names are passed via `env_vars` /
 * `env_http_headers` / `bearer_token_env_var`). SSE is not supported.
 *
 * Pure: no `process.*`, `os` home-directory lookups, `console.*`, no writes. Only
 * `readTextFile` is imported for `detect`.
 *
 * Implements SPEC §4 R2–R6.
 */

import { readTextFile } from '$/src/core/fs-atomic'
import type { RuntimeContext, ConfigScope } from '$/src/core/context'
import type { CanonicalServer, StreamableHttpServer } from '$/src/core/schema'
import { isStdioServer, isHttpServer } from '$/src/core/schema'
import { parsePlaceholders } from '$/src/core/placeholder'
import type {
  AgentId,
  AdapterCapabilities,
  AdapterContext,
  CompileResult,
  Warning,
} from '$/src/adapters/types'
import { makeWarning } from '$/src/adapters/types'
import { applyMcpServers, parseToml } from '$/src/adapters/toml'
import { joinPath } from '$/src/adapters/shared'

export const id: AgentId = 'codex'
export const displayName = 'OpenAI Codex'

export const capabilities: AdapterCapabilities = {
  scopes: ['project', 'global'],
  format: 'toml',
  envSyntax: 'env-vars',
  nativeDefault: false,
  nativeDisabled: true,
  cwd: true,
  layout: 'single-file',
  rootKey: 'mcp_servers',
}

export function getConfigPath(
  scope: ConfigScope,
  ctx: RuntimeContext,
): string | null {
  if (scope === 'project') {
    return joinPath(ctx, ctx.cwd, '.codex', 'config.toml')
  }
  const codexHome = ctx.env.CODEX_HOME
  if (codexHome !== undefined && codexHome.trim() !== '') {
    return joinPath(ctx, codexHome, 'config.toml')
  }
  return joinPath(ctx, ctx.homeDir, '.codex', 'config.toml')
}

export async function detect(
  scope: ConfigScope,
  ctx: RuntimeContext,
): Promise<boolean> {
  const path = getConfigPath(scope, ctx)
  if (path === null) {
    return false
  }
  return readTextFile(path) !== null
}

type PlaceholderClass = 'pure' | 'pureDefault' | 'static' | 'mixed'

/** Classify a value against the canonical placeholder grammar. */
function classify(value: string): PlaceholderClass {
  const phs = parsePlaceholders(value)
  if (phs.length === 1 && phs[0]!.start === 0 && phs[0]!.end === value.length) {
    return phs[0]!.fallback === undefined ? 'pure' : 'pureDefault'
  }
  if (phs.length === 0 && !/\$\{[^}]*\}/.test(value)) {
    return 'static'
  }
  return 'mixed'
}

function placeholderName(value: string): string {
  return parsePlaceholders(value)[0]!.name
}

export function compile(server: CanonicalServer): {
  entry: unknown | null
  warnings: readonly Warning[]
} {
  const warnings: Warning[] = []

  if (isStdioServer(server)) {
    const entry: Record<string, unknown> = { command: server.command }
    if (parsePlaceholders(server.command).length > 0) {
      warnings.push(
        makeWarning(
          id,
          'PLACEHOLDER_UNSUPPORTED',
          'command contains placeholder',
          {
            field: 'command',
          },
        ),
      )
    }
    const args: string[] = []
    let argsPlaceholder = false
    for (const arg of server.args ?? []) {
      if (parsePlaceholders(arg).length > 0) {
        argsPlaceholder = true
      }
      args.push(arg)
    }
    if (args.length > 0) {
      entry.args = args
      if (argsPlaceholder) {
        warnings.push(
          makeWarning(
            id,
            'PLACEHOLDER_UNSUPPORTED',
            'args contain placeholder',
            {
              field: 'args',
            },
          ),
        )
      }
    }
    if (server.cwd !== undefined && server.cwd !== '') {
      entry.cwd = server.cwd
    }
    const envVars: string[] = []
    const env: Record<string, string> = {}
    const envVarSeen = new Set<string>()
    for (const [key, value] of Object.entries(server.env ?? {})) {
      const cls = classify(value)
      if (cls === 'pure') {
        if (placeholderName(value) === key && !envVarSeen.has(key)) {
          envVarSeen.add(key)
          envVars.push(key)
        } else {
          warnings.push(
            makeWarning(
              id,
              'PLACEHOLDER_UNSUPPORTED',
              `env key ${key} omitted`,
              { field: key },
            ),
          )
        }
      } else if (cls === 'pureDefault') {
        const name = placeholderName(value)
        if (name === key && !envVarSeen.has(key)) {
          envVarSeen.add(key)
          envVars.push(key)
          warnings.push(
            makeWarning(
              id,
              'DEFAULT_DROPPED',
              `Default for \${${key}} dropped`,
              {
                field: key,
              },
            ),
          )
        } else {
          warnings.push(
            makeWarning(
              id,
              'PLACEHOLDER_UNSUPPORTED',
              `env key ${key} omitted`,
              { field: key },
            ),
          )
        }
      } else if (cls === 'static') {
        env[key] = value
      } else {
        // mixed
        warnings.push(
          makeWarning(id, 'PLACEHOLDER_UNSUPPORTED', `env key ${key} omitted`, {
            field: key,
          }),
        )
      }
    }
    if (envVars.length > 0) {
      entry.env_vars = envVars
    }
    if (Object.keys(env).length > 0) {
      entry.env = env
    }
    return { entry, warnings }
  }

  if (isHttpServer(server)) {
    if (server.type === 'sse') {
      return {
        entry: null,
        warnings: [
          makeWarning(
            id,
            'TRANSPORT_UNSUPPORTED',
            'sse not supported by codex',
          ),
        ],
      }
    }
    // streamable-http
    const entry: Record<string, unknown> = { url: server.url }
    if (parsePlaceholders(server.url).length > 0) {
      warnings.push(
        makeWarning(id, 'PLACEHOLDER_UNSUPPORTED', 'url contains placeholder', {
          field: 'url',
        }),
      )
    }
    const httpHeaders: Record<string, string> = {}
    const envHttpHeaders: Record<string, string> = {}
    let bearerTokenEnvVar: string | null = null
    for (const [key, value] of Object.entries(server.headers ?? {})) {
      const lower = key.toLowerCase()
      if (lower === 'authorization') {
        const bearer =
          /^Bearer\s+\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-(.*))?\}$/i.exec(value)
        if (bearer) {
          bearerTokenEnvVar = bearer[1]!
          if (bearer[2] !== undefined) {
            warnings.push(
              makeWarning(
                id,
                'DEFAULT_DROPPED',
                `Default for \${${bearer[1]}} dropped`,
                { field: key },
              ),
            )
          }
        } else if (parsePlaceholders(value).length === 0) {
          httpHeaders[key] = value
        } else {
          warnings.push(
            makeWarning(
              id,
              'PLACEHOLDER_UNSUPPORTED',
              `Authorization header omitted`,
              { field: key },
            ),
          )
        }
      } else {
        const cls = classify(value)
        if (cls === 'pure') {
          envHttpHeaders[key] = placeholderName(value)
        } else if (cls === 'pureDefault') {
          envHttpHeaders[key] = placeholderName(value)
          warnings.push(
            makeWarning(
              id,
              'DEFAULT_DROPPED',
              `Default for \${${placeholderName(value)}} dropped`,
              { field: key },
            ),
          )
        } else if (cls === 'static') {
          httpHeaders[key] = value
        } else {
          // mixed
          warnings.push(
            makeWarning(
              id,
              'PLACEHOLDER_UNSUPPORTED',
              `header ${key} omitted`,
              { field: key },
            ),
          )
        }
      }
    }
    if (bearerTokenEnvVar !== null) {
      entry.bearer_token_env_var = bearerTokenEnvVar
    }
    if (Object.keys(httpHeaders).length > 0) {
      entry.http_headers = httpHeaders
    }
    if (Object.keys(envHttpHeaders).length > 0) {
      entry.env_http_headers = envHttpHeaders
    }
    return { entry, warnings }
  }

  return { entry: null, warnings: [] }
}

export function extractServers(
  rawContent: string,
  scope: ConfigScope,
): { servers: Record<string, CanonicalServer>; warnings: readonly Warning[] } {
  const warnings: Warning[] = []
  const servers: Record<string, CanonicalServer> = {}

  let parsed: Record<string, unknown>
  try {
    parsed = parseToml(rawContent)
  } catch {
    return { servers, warnings }
  }

  const mcpServers = parsed.mcp_servers
  if (
    !mcpServers ||
    typeof mcpServers !== 'object' ||
    Array.isArray(mcpServers)
  ) {
    return { servers, warnings }
  }

  const consumed = new Set([
    'command',
    'args',
    'cwd',
    'env',
    'env_vars',
    'url',
    'bearer_token_env_var',
    'http_headers',
    'env_http_headers',
  ])

  for (const [name, rawEntry] of Object.entries(
    mcpServers as Record<string, unknown>,
  )) {
    const entry = rawEntry as Record<string, unknown> | null
    if (!entry || typeof entry !== 'object') {
      continue
    }

    const dropped: string[] = []
    for (const key of Object.keys(entry)) {
      if (!consumed.has(key)) {
        dropped.push(key)
      }
    }
    if (dropped.length > 0) {
      warnings.push(
        makeWarning(
          id,
          'UNKNOWN_FIELD_DROPPED',
          `Unknown field(s) dropped for \`${name}\`: ${dropped.join(', ')}`,
          { server: name },
        ),
      )
    }

    const command = entry.command
    const url = entry.url
    const hasCommand = typeof command === 'string' && command.length > 0
    const hasUrl = typeof url === 'string' && url.length > 0

    if (hasCommand && hasUrl) {
      warnings.push(
        makeWarning(
          id,
          'AMBIGUOUS_ENTRY',
          `Both command and url present for \`${name}\`; url wins`,
          { server: name },
        ),
      )
    }

    if (hasUrl) {
      const server: StreamableHttpServer = {
        type: 'streamable-http',
        url: url as string,
      }
      if (
        entry.http_headers &&
        typeof entry.http_headers === 'object' &&
        !Array.isArray(entry.http_headers)
      ) {
        server.headers = {}
        for (const [k, v] of Object.entries(
          entry.http_headers as Record<string, unknown>,
        )) {
          if (typeof v === 'string') {
            server.headers[k] = v
          } else {
            warnings.push(
              makeWarning(
                id,
                'UNKNOWN_FIELD_DROPPED',
                `Non-string header value dropped for \`${name}\``,
                { server: name, field: 'headers' },
              ),
            )
          }
        }
      }
      if (
        entry.env_http_headers &&
        typeof entry.env_http_headers === 'object' &&
        !Array.isArray(entry.env_http_headers)
      ) {
        for (const [k, v] of Object.entries(
          entry.env_http_headers as Record<string, unknown>,
        )) {
          if (typeof v === 'string') {
            server.headers ??= {}
            server.headers[k] = `\${${v}}`
          }
        }
      }
      if (
        entry.bearer_token_env_var &&
        typeof entry.bearer_token_env_var === 'string' &&
        entry.bearer_token_env_var.length > 0 &&
        (!server.headers || !('Authorization' in server.headers))
      ) {
        server.headers ??= {}
        server.headers.Authorization = `Bearer \${${entry.bearer_token_env_var}}`
      }
      servers[name] = server
      continue
    }

    if (hasCommand) {
      const server: CanonicalServer = {
        type: 'stdio',
        command: command as string,
        args: [],
      }
      if (entry.args && Array.isArray(entry.args)) {
        const nonStringCount = (entry.args as unknown[]).filter(
          (a) => typeof a !== 'string',
        ).length
        if (nonStringCount > 0) {
          warnings.push(
            makeWarning(
              id,
              'UNKNOWN_FIELD_DROPPED',
              `Non-string args dropped for \`${name}\``,
              { server: name, field: 'args' },
            ),
          )
        }
        server.args = (entry.args as unknown[]).filter(
          (a): a is string => typeof a === 'string',
        )
      }
      if (entry.cwd && typeof entry.cwd === 'string') {
        ;(server as { cwd?: string }).cwd = entry.cwd
      }
      if (
        entry.env &&
        typeof entry.env === 'object' &&
        !Array.isArray(entry.env)
      ) {
        server.env = {}
        for (const [k, v] of Object.entries(
          entry.env as Record<string, unknown>,
        )) {
          if (typeof v === 'string') {
            server.env[k] = v
          }
        }
      }
      if (entry.env_vars && Array.isArray(entry.env_vars)) {
        for (const item of entry.env_vars) {
          let varName: string | undefined
          let source: string | undefined
          if (typeof item === 'string') {
            varName = item
          } else if (
            item &&
            typeof item === 'object' &&
            !Array.isArray(item) &&
            typeof (item as Record<string, unknown>).name === 'string'
          ) {
            varName = (item as Record<string, unknown>).name as string
            source =
              typeof (item as Record<string, unknown>).source === 'string'
                ? ((item as Record<string, unknown>).source as string)
                : undefined
          }
          if (source === 'remote') {
            warnings.push(
              makeWarning(
                id,
                'UNKNOWN_FIELD_DROPPED',
                `Remote env_vars source dropped for \`${name}\``,
                { server: name, field: 'env_vars' },
              ),
            )
          } else if (varName && !(varName in (server.env ?? {}))) {
            server.env ??= {}
            server.env[varName] = `\${${varName}}`
          }
        }
      }
      servers[name] = server
      continue
    }

    warnings.push(
      makeWarning(
        id,
        'UNKNOWN_FIELD_DROPPED',
        `Entry \`${name}\` has no command or url; entry dropped`,
        { server: name },
      ),
    )
  }

  return { servers, warnings }
}

export function applyServers(
  existingRawContent: string | null,
  servers: Record<string, CanonicalServer>,
  ctx: AdapterContext,
): CompileResult {
  const warnings: Warning[] = []
  const entries: Array<{
    name: string
    values: Record<
      string,
      string | readonly string[] | Readonly<Record<string, string>>
    >
  }> = []
  const managed: string[] = []
  for (const [name, server] of Object.entries(servers)) {
    const { entry, warnings: fieldWarnings } = compile(server)
    // Warnings are emitted even when the server has no native form (sse), so
    // `sync` surfaces `TRANSPORT_UNSUPPORTED` instead of silently skipping.
    warnings.push(...fieldWarnings)
    if (entry !== null) {
      entries.push({
        name,
        values: entry as Record<
          string,
          string | readonly string[] | Readonly<Record<string, string>>
        >,
      })
      managed.push(name)
    }
  }

  const content = applyMcpServers(
    existingRawContent ?? '',
    entries,
    ctx.previousManagedNames,
  )

  return { content, managedNames: managed, warnings }
}
