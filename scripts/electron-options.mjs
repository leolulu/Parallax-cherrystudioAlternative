// Shared esbuild settings for the Electron main and sandboxed preload bundles.
// Bundling the preload into one CommonJS file keeps it self-contained.
export const electronBuildOptions = {
  entryPoints: {
    'main/index': 'src/main/index.ts',
    'preload/index': 'src/preload/index.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
}
