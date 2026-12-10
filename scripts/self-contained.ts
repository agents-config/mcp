import { isBuiltin } from 'node:module'

/**
 * Return every module specifier in a bundled ESM file that Node would have to
 * resolve at runtime. A publishable bundle must return none: the published
 * manifest declares no `dependencies` (ADR-0008).
 */
export function findExternalImports(source: string): string[] {
  const specifiers = new Set<string>()
  for (const match of source.matchAll(
    /^\s*(?:import|export)\s+(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]/gm,
  )) {
    specifiers.add(match[1]!)
  }
  for (const match of source.matchAll(
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  )) {
    specifiers.add(match[1]!)
  }
  return [...specifiers].filter((specifier) => !isBuiltin(specifier))
}
