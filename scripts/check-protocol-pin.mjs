import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
  if (process.argv[2]) {
    const committed = execFileSync('git', ['show', `${pin.memoroBaseCommit}:${upstream}`], { cwd: process.argv[2] });
    assert.ok(bytes.equals(committed), `Pinned upstream differs: ${upstream}`);
  }
}
console.log(`Protocol v1 fixture/schema verified; Memoro ${pin.memoroBaseCommit}`);

if (pin.enrollmentExtension) {
  const extension = pin.enrollmentExtension;
  assert.match(extension.memoroCommit, /^[a-f0-9]{40}$/);
  for (const [local, upstream, expected] of [
    ['src/obsidian-enrollment.ts', 'packages/contracts/src/obsidian-enrollment.ts', extension.schemaSha256],
    ['tests/fixtures/obsidian-enrollment-v1.json', 'packages/contracts/tests/fixtures/obsidian-enrollment-v1.json', extension.fixtureSha256],
  ]) {
    const bytes = readFileSync(local);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, local);
    if (process.argv[2]) assert.ok(bytes.equals(execFileSync('git', ['show', `${extension.memoroCommit}:${upstream}`], { cwd: process.argv[2] })));
  }
  console.log(`Enrollment extension verified; Memoro ${extension.memoroCommit}`);
}
