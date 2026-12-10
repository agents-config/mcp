import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'dist',
  // ADR-0008: the published manifest has no `dependencies`, so every runtime
  // import must be inlined. Without `noExternal`, tsup externalizes the root
  // `dependencies` and the published CLI fails with ERR_MODULE_NOT_FOUND.
  noExternal: [/.*/],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  dts: false,
  clean: true,
  sourcemap: false,
  splitting: false,
  treeshake: true,
  banner: { js: '#!/usr/bin/env node' },
})
