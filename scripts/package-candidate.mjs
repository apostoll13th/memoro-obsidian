import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Explicit allowlist: no vaults, queues, credentials or untracked files enter a candidate.
assert.equal(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trim(), '', 'Commit the reviewed tree before packaging');
const pluginCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const pair = JSON.parse(readFileSync('docs/RELEASE_PAIR.json', 'utf8'));
const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const versions = JSON.parse(readFileSync('versions.json', 'utf8'));
assert.match(pair.memoroCommit, /^[a-f0-9]{40}$/);
assert.equal(pair.pluginVersion, manifest.version);
assert.equal(versions[manifest.version], manifest.minAppVersion);
execFileSync(process.execPath, ['scripts/check-protocol-pin.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' });
const directory = join('dist', `memoro-sync-${manifest.version}-candidate`);
mkdirSync(directory, { recursive: true });
const candidate = { ...pair, pluginCommit, protocolVersion: 1, minimumObsidian: manifest.minAppVersion,
  node: process.version, installation: 'private manual candidate; not a public release or Memoro OS installer',
  sourceCommitDate: execFileSync('git', ['show', '-s', '--format=%cI', pluginCommit], { encoding: 'utf8' }).trim() };
const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
writeFileSync(join(directory, 'candidate.json'), candidateBytes);
const files = [
  ['main.js', 'main.js'], ['manifest.json', 'manifest.json'], ['versions.json', 'versions.json'],
  ['README.md', 'README.md'], ['docs/INSTALL_PRIVATE.md', 'INSTALL.md'],
  ['docs/PROTOCOL_PIN.json', 'PROTOCOL_PIN.json'], ['docs/RELEASE_PAIR.json', 'RELEASE_PAIR.json'],
  ['node_modules/zod/LICENSE', 'THIRD_PARTY_LICENSES/zod.txt'],
].map(([source, target]) => ({ name: `${manifest.id}/${target}`, data: readFileSync(source).toString('base64') }));
files.push({ name: `${manifest.id}/candidate.json`, data: candidateBytes.toString('base64') });
const archiveName = `memoro-sync-${manifest.version}-candidate.zip`;
execFileSync('python3', ['-c', `
import base64,json,sys,zipfile
entries=json.load(sys.stdin)
with zipfile.ZipFile(sys.argv[1], 'w', compression=zipfile.ZIP_STORED) as archive:
    for entry in sorted(entries,key=lambda item:item['name']):
        info=zipfile.ZipInfo(entry['name'], (1980,1,1,0,0,0))
        info.create_system=3
        info.external_attr=0o100644 << 16
        archive.writestr(info,base64.b64decode(entry['data']))
`, join(directory, archiveName)], { input: JSON.stringify(files) });
// Loose release-shaped assets remain private candidate files; no tag/release is created.
for (const file of ['main.js', 'manifest.json', 'versions.json']) writeFileSync(join(directory, file), readFileSync(file));
const checksumFiles = [archiveName, 'candidate.json', 'main.js', 'manifest.json', 'versions.json'];
writeFileSync(join(directory, 'SHA256SUMS'), checksumFiles.map(file => `${createHash('sha256').update(readFileSync(join(directory, file))).digest('hex')}  ${file}\n`).join(''));
console.log(`Private candidate: ${directory}; plugin ${pluginCommit}; Memoro ${pair.memoroCommit}`);
