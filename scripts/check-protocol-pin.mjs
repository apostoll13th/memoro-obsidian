import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const arguments_ = process.argv.slice(2);
const requireUpstream = arguments_.includes('--require-upstream');
const paths = arguments_.filter(value => value !== '--require-upstream');
assert.ok(paths.length <= 1 && paths.every(value => !value.startsWith('--')), 'Usage: check-protocol-pin.mjs [upstream-directory] [--require-upstream]');
const upstreamDirectory = paths[0];
assert.ok(!requireUpstream || upstreamDirectory, 'An upstream checkout is required for immutable pin verification');
const verification = upstreamDirectory ? 'immutable upstream and local hashes verified' : 'local hashes verified; upstream comparison NOT performed';
const pin = JSON.parse(readFileSync('docs/PROTOCOL_PIN.json', 'utf8'));
assert.equal(pin.protocolVersion, 1);
assert.match(pin.memoroBaseCommit, /^[a-f0-9]{40}$/);
assert.equal(pin.status, 'pinned to immutable Memoro implementation commit');
const files = [
  ['src/protocol-v1.ts', 'packages/contracts/src/obsidian-protocol.ts', pin.schemaSha256],
  ['tests/fixtures/obsidian-v1.json', 'packages/contracts/tests/fixtures/obsidian-v1.json', pin.fixtureSha256],
];
for (const [local, upstream, expected] of files) {
  const bytes = readFileSync(local);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, local);
  if (upstreamDirectory) {
    const committed = execFileSync('git', ['show', `${pin.memoroBaseCommit}:${upstream}`], { cwd: upstreamDirectory });
    assert.ok(bytes.equals(committed), `Pinned upstream differs: ${upstream}`);
  }
}
console.log(`Protocol v1 ${verification}; Memoro ${pin.memoroBaseCommit}`);

if (pin.enrollmentExtension) {
  const extension = pin.enrollmentExtension;
  assert.match(extension.memoroCommit, /^[a-f0-9]{40}$/);
  for (const [local, upstream, expected] of [
    ['src/obsidian-enrollment.ts', 'packages/contracts/src/obsidian-enrollment.ts', extension.schemaSha256],
    ['tests/fixtures/obsidian-enrollment-v1.json', 'packages/contracts/tests/fixtures/obsidian-enrollment-v1.json', extension.fixtureSha256],
  ]) {
    const bytes = readFileSync(local);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, local);
    if (upstreamDirectory) assert.ok(bytes.equals(execFileSync('git', ['show', `${extension.memoroCommit}:${upstream}`], { cwd: upstreamDirectory })));
  }
  console.log(`Enrollment extension ${verification}; Memoro ${extension.memoroCommit}`);
}
