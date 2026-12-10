import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
assert.equal(manifest.version, pkg.version);
assert.equal(manifest.isDesktopOnly, true);
assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
assert.equal(manifest.minAppVersion, '1.13.4');
// The standalone plugin asset is also delivered separately from its ZIP.
const licenseFiles = ['NOTICE', 'LICENSE', 'node_modules/zod/LICENSE'];
const licenseBanner = licenseFiles
  .map(path => `/*!\n${readFileSync(path, 'utf8').trimEnd()}\n*/`)
  .join('\n');
await build({ banner: { js: licenseBanner }, entryPoints: ['src/main.ts'], outfile: 'main.js', bundle: true,
  platform: 'node', format: 'cjs', target: 'es2022', external: ['obsidian', 'electron'], sourcemap: false });
