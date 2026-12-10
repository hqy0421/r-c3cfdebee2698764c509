import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openWorkspace } from '../production/service/workspace.mjs';
import { fingerprint } from '../production/evidence/contract.mjs';
import { examinePacket } from '../production/release/packet.mjs';
import { approve, rewriteSlot, sandbox, selected, serve } from './fixtures.mjs';

async function setup(t, scenario = 'revision', options = {}) {
  const { root, clean } = await sandbox();
  const service = await serve(root);
  t.after(async () => {
    await service.stop();
    await clean();
  });
  const { workspace } = service;
  const spec = await workspace.create({ name: '冬季编目', candidate: scenario, ...options });
  return { ...service, root, spec, audit: await workspace.inspect(spec.id) };
}

test('unreviewed atlas holds the batch and does not stop desk alone', async t => {
  const { audit, spec, workspace } = await setup(t);
  const all = selected(audit, 'atlas', 'desk');
  const plan = await workspace.preview(spec.id, all);
  assert.equal(plan.eligible, false);
  assert.deepEqual(plan.holds.map(row => [row.entry, row.reason]), [['atlas', 'needs-review']]);
  await assert.rejects(workspace.publish(spec.id, all), { code: 'release-held' });
  assert.equal((await workspace.home()).active, null);
  const issue = await workspace.publish(spec.id, selected(audit, 'desk'));
  assert.deepEqual(issue.entries.map(entry => entry.id), ['desk']);
  assert.equal(workspace.asset(issue.number, 'atlas.html'), null);
});

test('review enables dispatch and persists bytes, approvals and file owners after reopening', async t => {
  const { audit, spec, workspace, root } = await setup(t);
  const approval = await approve(workspace, audit, 'atlas');
  const issue = await workspace.publish(spec.id, selected(audit, 'atlas', 'desk'));
  const reopening = await openWorkspace(root);
  try {
    assert.equal((await reopening.home()).active, issue.number);
    const receipt = reopening.receipt(issue.number);
    assert.deepEqual(receipt.files.find(file => file.slot === 'legend').owners, ['atlas', 'desk']);
    assert.equal(receipt.decisions[0].sequence, approval.sequence);
    assert.equal(reopening.verify(issue.number).complete, true);
    assert.match(reopening.asset(issue.number, 'data/atlas.json').bytes.toString(), /冬季修订/);
  } finally {
    reopening.close();
  }
});

test('withdrawal after preview prevents publishing, without invalidating a historical receipt', async t => {
  const { workspace, audit, spec } = await setup(t);
  await approve(workspace, audit, 'atlas');
  const original = await workspace.publish(spec.id, selected(audit, 'atlas'));
  const latest = await workspace.inspect(spec.id);
  const input = selected(latest, 'atlas', 'desk');
  assert.equal((await workspace.preview(spec.id, input)).eligible, true);
  await approve(workspace, latest, 'atlas', 'withdraw');
  await assert.rejects(workspace.publish(spec.id, input), { code: 'release-held' });
  assert.equal(workspace.receipt(original.number).active, true);
  assert.equal(workspace.verify(original.number).complete, true);
  assert.deepEqual((await workspace.journal(spec.id, 'atlas')).map(row => row.relevance), ['current', 'superseded']);
});

test('coherent post-approval edit invalidates the prior change and its existing transaction', async t => {
  const { root, spec, audit, workspace } = await setup(t);
  await approve(workspace, audit, 'atlas');
  const initial = await workspace.publish(spec.id, selected(audit, 'atlas'));
  const current = await workspace.inspect(spec.id);
  const pending = selected(current, 'atlas', 'desk');
  const update = Buffer.from('[{"tag":"map","title":"港口潮线 · 再次修订"}]');
  await rewriteSlot(root, spec.id, 'candidate', 'atlas-cards', update, true);
  const plan = await workspace.preview(spec.id, pending);
  assert.deepEqual(plan.holds.map(row => row.reason), ['stale-evidence', 'needs-review']);
  await assert.rejects(workspace.publish(spec.id, pending), { code: 'release-held' });
  assert.equal((await workspace.journal(spec.id, 'atlas'))[0].relevance, 'earlier-evidence');
  assert.equal((await workspace.home()).active, initial.number);
  assert.match(workspace.asset(initial.number, 'data/atlas.json').bytes.toString(), /冬季修订/);
});

test('a missing or mispacked entry cannot be approved to force release', async t => {
  for (const [scenario, id, reason] of [
    ['missing', 'atlas', 'file-missing'],
    ['mispacked', 'desk', 'digest-mismatch']
  ]) {
    const { workspace, spec, audit } = await setup(t, scenario);
    await assert.rejects(approve(workspace, audit, id), { code: 'broken-evidence' });
    const plan = await workspace.preview(spec.id, selected(audit, id, 'print'));
    assert.ok(plan.holds.some(row => row.reason === reason && row.entry === id));
    assert.equal(plan.files.length, 0);
  }
});

test('stale active issue rejects a competing dispatch and retains the winner', async t => {
  const { workspace, spec, audit } = await setup(t, 'identical');
  const jobs = ['atlas', 'desk'].map(id => workspace.publish(spec.id, selected(audit, id)));
  const outcomes = await Promise.allSettled(jobs);
  const success = outcomes.filter(row => row.status === 'fulfilled');
  const failure = outcomes.filter(row => row.status === 'rejected');
  assert.equal(success.length, 1);
  assert.equal(failure[0].reason.code, 'active-changed');
  assert.equal((await workspace.home()).active, success[0].value.number);
});

test('separate issues expose only their own paths and compare ownership', async t => {
  const { workspace, spec, audit, origin } = await setup(t, 'identical');
  const initial = await workspace.publish(spec.id, selected(audit, 'atlas', 'desk'));
  const current = await workspace.inspect(spec.id);
  const next = await workspace.publish(spec.id, selected(current, 'desk', 'print'));
  const changes = workspace.difference(initial.number, next.number);
  assert.equal(changes.rows.find(row => row.path === 'data/legend.json').reason, 'membership');
  assert.equal(changes.rows.find(row => row.path === 'atlas.html').reason, 'removed');
  const old = await fetch(origin + '/issues/' + initial.number + '/atlas.html');
  const absent = await fetch(origin + '/issues/' + next.number + '/atlas.html');
  assert.equal(old.status, 200);
  assert.equal(absent.status, 404);
  assert.match(old.headers.get('etag'), /^"[a-f0-9]{64}"$/);
});

test('downloaded archive packet independently verifies its objects and ownership', async t => {
  const { workspace, spec, audit, origin } = await setup(t, 'identical');
  const issue = await workspace.publish(spec.id, selected(audit, 'atlas', 'desk'));
  const endpoint = origin + '/api/issues/' + issue.number + '/packet';
  const response = await fetch(endpoint);
  assert.match(response.headers.get('content-disposition'), /attachment/);
  const text = await response.text();
  assert.equal(text, await (await fetch(endpoint)).text());
  const mirror = await fetch(origin + '/api/packet-inspection', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text
  });
  const verified = await mirror.json();
  assert.equal(verified.complete, true);
  assert.deepEqual(verified.entries.map(row => row.paths), [5, 5]);
  const packet = JSON.parse(text);
  const path = packet.receipt.files.find(row => row.path === 'data/legend.json');
  path.owners = ['atlas'];
  const { format, receipt, objects } = packet;
  packet.checksum = fingerprint({ format, receipt, objects });
  assert.ok(examinePacket(packet).faults.some(row => row.code === 'entry-path-unlisted' && row.entry === 'desk'));
  packet.objects.pop();
  assert.ok(examinePacket(packet).faults.some(row => row.code === 'missing-object'));
});

test('asset delivery and explicit integrity check both detect lost sealed bytes', async t => {
  const { workspace, spec, audit, origin } = await setup(t, 'identical');
  const issue = await workspace.publish(spec.id, selected(audit, 'atlas', 'desk'));
  const { digest } = issue.files.find(file => file.slot === 'legend');
  workspace.db.prepare('DELETE FROM objects WHERE digest=?').run(digest);
  const result = workspace.verify(issue.number);
  assert.equal(result.complete, false);
  assert.deepEqual(result.faults[0].owners, ['atlas', 'desk']);
  for (const path of ['/issues/' + issue.number + '/data/legend.json', '/api/issues/' + issue.number + '/packet']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'archive-incomplete');
  }
});

test('stable addresses follow the current batch and isolate historical snapshots', async t => {
  const { workspace, spec, audit, origin } = await setup(t, 'identical');
  const initial = await workspace.publish(spec.id, selected(audit, 'atlas', 'desk'));
  const firstURL = origin + '/current/atlas';
  const first = await fetch(firstURL, { redirect: 'manual' });
  assert.equal(first.status, 302);
  assert.equal(first.headers.get('location'), '/issues/' + initial.number + '/atlas.html');
  const updated = await workspace.inspect(spec.id);
  const next = await workspace.publish(spec.id, selected(updated, 'desk'));
  assert.equal((await fetch(firstURL)).status, 404);
  assert.equal((await fetch(origin + first.headers.get('location'))).status, 200);
  const listing = await (await fetch(origin + '/api/current')).json();
  assert.equal(listing.number, next.number);
  assert.deepEqual(listing.entries.map(row => row.id), ['desk']);
});

test('a missing archive dependency blocks its current entry before redirect', async t => {
  const { workspace, spec, audit, origin } = await setup(t, 'identical');
  const issue = await workspace.publish(spec.id, selected(audit, 'atlas', 'desk'));
  const { digest } = issue.files.find(file => file.slot === 'atlas-cards');
  workspace.db.prepare('DELETE FROM objects WHERE digest=?').run(digest);
  const atlas = await fetch(origin + '/current/atlas', { redirect: 'manual' });
  const desk = await fetch(origin + '/current/desk', { redirect: 'manual' });
  assert.equal(atlas.status, 409);
  assert.equal(desk.status, 302);
  assert.equal(desk.headers.get('location'), '/issues/' + issue.number + '/desk.html');
});

test('independent replay diagnoses post-build coherent drift without changing the case', async t => {
  const { workspace, spec, root, origin, audit } = await setup(t, 'revision');
  const endpoint = origin + '/api/cases/' + spec.id + '/replay';
  const original = await (await fetch(endpoint)).json();
  assert.equal(original.exact, true);
  await rewriteSlot(root, spec.id, 'candidate', 'desk-cards',
    Buffer.from('[]'), true);
  const changed = await (await fetch(endpoint)).json();
  assert.equal(changed.exact, false);
  assert.equal(changed.sides[0].exact, true);
  assert.equal(changed.sides[1].assets[0].id, 'desk-cards');
  assert.equal(changed.sides[1].files[0].id, 'data/desk.json');
  assert.notEqual(changed.pairId, audit.pairId);
  assert.equal((await workspace.inspect(spec.id)).pairId, changed.pairId);
});
