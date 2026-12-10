import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { compileBuild } from '../build/compile.mjs';
import { collectBuild, inventorySummary } from '../production/evidence/collect.mjs';
import { canonical, normalizeManifest } from '../production/evidence/contract.mjs';
import { indexEntries } from '../production/evidence/graph.mjs';
import { comparePair, readExcerpt, slotDossier } from '../production/parity/report.mjs';
import { dependencyTable, inspectContents } from '../production/parity/inspection.mjs';
import { sandbox } from './fixtures.mjs';

const recipe = fileURLToPath(new URL('../samples/museum.json', import.meta.url));

async function pair(t, candidate = 'identical') {
  const env = await sandbox();
  t.after(env.clean);
  const a = join(env.root, 'a');
  const b = join(env.root, 'b');
  await Promise.all([compileBuild(a, recipe, 'identical'), compileBuild(b, recipe, candidate)]);
  const [left, right] = await Promise.all([collectBuild(a), collectBuild(b)]);
  return { a, b, left, right, pair: comparePair(left, right) };
}

test('independent builds reproduce manifest and every file byte-for-byte', async t => {
  const { a, b, left, right, pair: result } = await pair(t);
  assert.deepEqual(await readFile(join(a, 'manifest.json')), await readFile(join(b, 'manifest.json')));
  for (const [path, file] of left.files) {
    assert.deepEqual(right.files.get(path).bytes, file.bytes);
  }
  assert.equal(left.files.size, 9);
  for (const card of result.cards.values()) {
    assert.equal(card.before, card.after);
    assert.deepEqual(card.deltas, []);
    assert.deepEqual(card.faults, []);
  }
});

test('normalization rejects ambiguous ids, paths and asset types', async t => {
  const { a } = await pair(t);
  const original = JSON.parse(await readFile(join(a, 'manifest.json'), 'utf8'));
  for (const [edit, expected] of [
    [input => { input.assets[1].id = input.assets[0].id; }, /多次/],
    [input => { input.assets[1].path = input.assets[0].path; }, /多次/],
    [input => { input.assets[1].kind = ['module']; }, /类型/]
  ]) {
    const manifest = structuredClone(original);
    edit(manifest);
    assert.throws(() => normalizeManifest(manifest), expected);
  }
});

test('missing physical file keeps declaration and attributes fault to atlas', async t => {
  const { pair: result, right } = await pair(t, 'missing');
  assert.equal(inventorySummary(right).absent, 1);
  assert.deepEqual(result.cards.get('desk').faults, []);
  const { candidate } = slotDossier(result, 'atlas', 'atlas-cards');
  assert.equal(candidate.fact.observed, null);
  assert.deepEqual(candidate.route.chain, ['atlas-page', 'atlas-cards']);
  assert.equal(readExcerpt(result, 'candidate', 'atlas-cards', 0, 16), null);
});

test('a zero-byte file is observed evidence and is distinguishable from absence', async t => {
  const { b, left } = await pair(t);
  await writeFile(join(b, 'public/data/atlas.json'), '');
  const right = await collectBuild(b);
  const observed = right.facts.get('atlas-cards');
  assert.equal(observed.observed.size, 0);
  assert.deepEqual(observed.issues, ['size-mismatch', 'digest-mismatch']);
  const excerpt = readExcerpt(comparePair(left, right), 'candidate', 'atlas-cards', 45, 16);
  assert.equal(excerpt.start, 0);
  assert.deepEqual(excerpt.lines, []);
});

test('mispacked catalogue has actual print digest and remains broken', async t => {
  const { pair: result } = await pair(t, 'mispacked');
  const row = slotDossier(result, 'desk', 'desk-cards');
  assert.equal(row.candidate.fact.path, 'data/desk.json');
  assert.notEqual(row.candidate.fact.declared.sha256, row.candidate.fact.observed.sha256);
  const details = inspectContents(result, 'desk-cards');
  assert.ok(details.matches.some(match => match.slot === 'print-cards' && match.side === 'reference'));
  assert.equal(dependencyTable(result, 'desk').rows.find(item => item.slot === 'desk-cards').status, 'broken');
  assert.equal(result.cards.get('print').faults.length, 0);
});

test('revision computes a true byte change without claiming broken evidence', async t => {
  const { pair: result } = await pair(t, 'revision');
  const [delta] = result.cards.get('atlas').deltas;
  assert.deepEqual(delta.reasons, ['content']);
  assert.deepEqual(result.cards.get('atlas').faults, []);
  assert.equal(result.cards.get('print').deltas.length, 0);
  const detail = inspectContents(result, 'atlas-cards');
  assert.ok(detail.overlap.prefix > 0);
  assert.ok(detail.overlap.suffix > 0);
  assert.deepEqual(detail.lines.map(row => row.kind), ['remove', 'add']);
  assert.ok(detail.lines[1].text.includes('冬季修订'));
});

test('unclaimed path is a declared batch-wide observation', async t => {
  const { pair: result, right } = await pair(t, 'extra');
  assert.equal(inventorySummary(right).extras[0].path, 'data/old.txt');
  for (const card of result.cards.values()) {
    assert.equal(card.faults[0].code, 'loose-file');
  }
});

test('graph retains shared nested dependencies and missing declarations', async t => {
  const { b } = await pair(t);
  const filename = join(b, 'manifest.json');
  const raw = JSON.parse(await readFile(filename, 'utf8'));
  raw.assets.find(item => item.id === 'legend').refs.push('reader', 'index-note');
  await writeFile(filename, canonical(raw));
  const build = await collectBuild(b);
  const index = indexEntries(build);
  assert.deepEqual(index.owners.get('legend'), ['atlas', 'desk', 'print']);
  assert.deepEqual(index.entries.get('atlas').routes.get('index-note'), ['atlas-page', 'reader', 'legend', 'index-note']);
  assert.deepEqual(index.entries.get('desk').faults, [{ code: 'undeclared-reference', slot: 'index-note' }]);
});

test('dropped dependency and missing file on that dropped side remain distinct', async t => {
  const { b, left } = await pair(t);
  const filename = join(b, 'manifest.json');
  const raw = JSON.parse(await readFile(filename, 'utf8'));
  raw.assets = raw.assets.filter(item => item.id !== 'atlas-cards');
  raw.assets.find(item => item.id === 'atlas-page').refs = ['reader', 'folio'];
  await writeFile(filename, canonical(raw));
  await rm(join(b, 'public/data/atlas.json'));
  const result = comparePair(left, await collectBuild(b));
  const atlas = result.cards.get('atlas');
  assert.deepEqual(atlas.faults, []);
  assert.deepEqual(atlas.deltas.find(item => item.slot === 'atlas-cards').reasons, ['removed']);
});
