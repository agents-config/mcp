import { describe, expect, it, beforeAll } from 'vitest'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { findExternalImports } from '$/scripts/self-contained'

const root = process.cwd()
const distDir = resolve(root, 'dist')

const rootPkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

function runNpm(script: string): void {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  execFileSync(npm, ['run', script], {
    cwd: root,
    stdio: 'pipe',
    shell: process.platform === 'win32',
  })
}

// The child must not inherit VITEST: the CLI intentionally no-ops when it is
// set (src/index.ts), so main() would never run in the isolated process.
const cliEnv = {
  ...process.env,
  NO_COLOR: '1',
  CI: '1',
  VITEST: undefined,
}

function runCli(cwd: string, args: string[]): string {
  return execFileSync(process.execPath, [join(cwd, 'index.js'), ...args], {
    cwd,
    encoding: 'utf8',
    env: cliEnv,
  })
}

describe('packaging', () => {
  beforeAll(() => {
    runNpm('build')
    runNpm('dist:package')
  })

  it('dist/package.json stays dependency-free (ADR-0008) with one bin and engines >= 22', () => {
    const distPkg = JSON.parse(
      readFileSync(resolve(distDir, 'package.json'), 'utf8'),
    )

    // Exactly one binary
    expect(Object.keys(distPkg.bin)).toEqual(['agents-mcp'])
    expect(distPkg.bin['agents-mcp']).toBe('./index.js')

    // No dependencies, scripts, devDependencies
    expect(distPkg.dependencies).toBeUndefined()
    expect(distPkg.devDependencies).toBeUndefined()
    expect(distPkg.scripts).toBeUndefined()

    // main/exports point to ./index.js
    expect(distPkg.main).toBe('./index.js')
    expect(distPkg.exports['.']).toBe('./index.js')

    // engines.node >= 22
    expect(distPkg.engines.node).toBe('>=22')

    // Explicit files
    expect(distPkg.files).toEqual(['index.js'])
  })

  it('dist/index.js imports only Node builtins', () => {
    const source = readFileSync(resolve(distDir, 'index.js'), 'utf8')
    expect(findExternalImports(source)).toEqual([])
  })

  it('runs from an isolated directory with no repository node_modules', () => {
    const isoDir = mkdtempSync(join(tmpdir(), 'agents-mcp-dist-'))
    try {
      for (const file of ['index.js', 'package.json']) {
        copyFileSync(resolve(distDir, file), join(isoDir, file))
      }

      const help = runCli(isoDir, ['--help'])
      expect(help).toContain('USAGE')
      expect(help).toContain('sync|init|remove|list|import|add|doctor')

      const version = runCli(isoDir, ['--version'])
      expect(version.trim()).toBe(rootPkg.version)
    } finally {
      rmSync(isoDir, { recursive: true, force: true })
    }
  })

  it('dist/ contains expected files and index.js starts with shebang', () => {
    const actualFiles = readdirSync(distDir).sort()
    expect(actualFiles).toEqual(
      [
        'CHANGELOG.md',
        'LICENSE',
        'README.md',
        'index.js',
        'package.json',
      ].sort(),
    )

    const indexJs = readFileSync(resolve(distDir, 'index.js'), 'utf8')
    expect(indexJs.startsWith('#!/usr/bin/env node')).toBe(true)
  })

  it('dist:package script runs without errors', () => {
    expect(() => runNpm('dist:package')).not.toThrow()
  })
})
