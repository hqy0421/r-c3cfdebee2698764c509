import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openWorkspace } from '../production/service/workspace.mjs';
import { digest, canonical } from '../production/evidence/contract.mjs';
import { approve, rewriteSlot, sandbox, selected, serve } from './fixtures.mjs';

async function setup(t, options = {}) {
  const { root, clean } = await sandbox();
  const service = await serve(root);
  t.after(async () => {
    await service.stop();
    await clean();
  });
  const { workspace, origin } = service;
  const spec = await workspace.create({ name: '图例联席核对', candidate: 'legend', ...options });
  const audit = await workspace.inspect(spec.id);
  return { ...service, root, workspace, origin, spec, audit };
}

function jointInput(audit, entries, extra = {}) {
  const stamps = Object.fromEntries(
    audit.cards.filter(card => entries.includes(card.id)).map(card => [card.id, card.stamp])
  );
  return {
    slot: 'legend',
    entries,
    stamps,
    reviewer: '本地联席复核员',
    note: '核对共享图例双侧字节与引用闭包一致后共同批准',
    ...extra
  };
}

function reviewStates(audit) {
  return Object.fromEntries(audit.reviews.statuses.map(status => [status.entry, status.state]));
}

function counts(workspace) {
  return {
    reviews: Number(workspace.db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n),
    joints: Number(workspace.db.prepare('SELECT COUNT(*) AS n FROM joint_registrations').get().n)
  };
}

async function readManifest(root, specId, side) {
  return JSON.parse(await readFile(join(root, 'cases', specId, side, 'manifest.json'), 'utf8'));
}

async function writeManifest(root, specId, side, manifest) {
  await writeFile(join(root, 'cases', specId, side, 'manifest.json'), canonical(manifest) + '\n');
}

// 在 reference 与 candidate 两侧同步新增一个自洽入口：其页面经 reader
// 引用同一份共享图例。用于模拟「联席登记之后才新引用进来的入口」。
async function addCoherentEntry(root, specId, id, title) {
  const cardsBytes = Buffer.from(canonical([{ title: '新增展廊卡片', tag: 'map' }]));
  const pageBytes = Buffer.from([
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8">',
    '<title>' + title + '</title>',
    '<link rel="stylesheet" href="assets/folio.css">',
    '<main data-catalog="' + id + '"><small>馆藏目录 · 本地发行</small>',
    '<h1>' + title + '</h1><ol></ol></main>',
    '<script type="module" src="assets/reader.js"></script></html>'
  ].join('\n'));
  for (const side of ['reference', 'candidate']) {
    const directory = join(root, 'cases', specId, side);
    const manifest = await readManifest(root, specId, side);
    await writeFile(join(directory, 'public', 'data', id + '.json'), cardsBytes);
    await writeFile(join(directory, 'public', id + '.html'), pageBytes);
    manifest.assets.push(
      {
        id: id + '-cards', path: 'data/' + id + '.json', kind: 'data', refs: [],
        size: cardsBytes.length, sha256: digest(cardsBytes)
      },
      {
        id: id + '-page', path: id + '.html', kind: 'page',
        refs: [id + '-cards', 'reader', 'folio'],
        size: pageBytes.length, sha256: digest(pageBytes)
      }
    );
    manifest.entries.push({ id, title, root: id + '-page' });
    await writeManifest(root, specId, side, manifest);
  }
}

test('legend revision is one identical correspondence shared by every entry', async t => {
  const { audit } = await setup(t);
  assert.equal(audit.cards.length, 3);
  assert.equal(audit.joints.groups.length, 1);
  const group = audit.joints.groups[0];
  assert.equal(group.slot, 'legend');
  assert.equal(group.path, 'data/legend.json');
  assert.equal(group.kind, 'data');
  assert.deepEqual(group.reasons, ['content']);
  assert.deepEqual(group.members.map(member => member.entry), ['atlas', 'desk', 'print']);
  assert.equal(new Set(group.members.map(member => member.deltaId)).size, 3);
  assert.equal(new Set(group.members.map(member => member.stamp)).size, 3);
  assert.match(group.before.sha256, /^[a-f0-9]{64}$/);
  assert.match(group.after.sha256, /^[a-f0-9]{64}$/);
  assert.notEqual(group.before.sha256, group.after.sha256);
  assert.deepEqual(group.members.map(member => member.review), [null, null, null]);
  for (const card of audit.cards) {
    assert.equal(card.faults.length, 0);
    assert.equal(card.deltas.length, 1);
    assert.equal(card.deltas[0].slot, 'legend');
  }
});

test('approving one entry alone still leaves the group batch blocked by the other', async t => {
  const { workspace, spec, audit } = await setup(t);
  await approve(workspace, audit, 'atlas');
  const latest = await workspace.inspect(spec.id);
  assert.deepEqual(reviewStates(latest), { atlas: 'approved', desk: 'review', print: 'review' });
  const plan = await workspace.preview(spec.id, selected(latest, 'atlas', 'desk'));
  assert.equal(plan.eligible, false);
  assert.deepEqual(plan.holds.map(row => [row.entry, row.reason]), [['desk', 'needs-review']]);
  await assert.rejects(workspace.publish(spec.id, selected(latest, 'atlas', 'desk')), { code: 'release-held' });
  assert.equal((await workspace.home()).active, null);
});

test('one joint registration admits exactly the selected group and both reads the new legend', async t => {
  const { workspace, origin, spec, audit } = await setup(t);
  const registration = await workspace.jointDecide(spec.id, jointInput(audit, ['atlas', 'desk']));
  assert.equal(registration.kind, 'joint');
  assert.equal(registration.state, 'approved');
  assert.equal(registration.sequence, 1);
  assert.deepEqual(registration.members.map(member => member.entry), ['atlas', 'desk']);
  assert.equal(registration.decisions.length, 2);
  assert.ok(registration.decisions.every(row => row.jointId === registration.sequence));

  const after = await workspace.inspect(spec.id);
  assert.deepEqual(reviewStates(after), { atlas: 'approved', desk: 'approved', print: 'review' });
  const group = after.joints.groups[0];
  const reviewByEntry = Object.fromEntries(group.members.map(member => [member.entry, member.review]));
  assert.equal(reviewByEntry.atlas.state, 'approved');
  assert.equal(reviewByEntry.atlas.jointId, registration.sequence);
  assert.equal(reviewByEntry.desk.jointId, registration.sequence);
  assert.equal(reviewByEntry.print, null);
  assert.equal(after.joints.registrations.length, 1);

  const plan = await workspace.preview(spec.id, selected(after, 'atlas', 'desk'));
  assert.equal(plan.eligible, true);
  const widened = await workspace.preview(spec.id, selected(after, 'atlas', 'desk', 'print'));
  assert.equal(widened.eligible, false);
  assert.deepEqual(widened.holds.map(row => [row.entry, row.reason]), [['print', 'needs-review']]);

  const issue = await workspace.publish(spec.id, selected(after, 'atlas', 'desk'));
  assert.deepEqual(issue.entries.map(entry => entry.id), ['atlas', 'desk']);
  const legendFile = issue.files.find(file => file.slot === 'legend');
  assert.deepEqual(legendFile.owners, ['atlas', 'desk']);
  assert.equal(legendFile.digest, group.after.sha256);

  const receipt = workspace.receipt(issue.number);
  assert.equal(receipt.decisions.length, 2);
  assert.deepEqual(receipt.decisions.map(row => row.entry).sort(), ['atlas', 'desk']);
  assert.ok(receipt.decisions.every(row => row.jointId === registration.sequence));
  assert.equal(workspace.verify(issue.number).complete, true);

  const legend = await (await fetch(origin + '/issues/' + issue.number + '/data/legend.json')).json();
  assert.equal(legend.map, '港口图集');
  assert.match(legend.note, /冬季修订/);
  const rawLegend = await fetch(origin + '/issues/' + issue.number + '/data/legend.json');
  assert.match(await rawLegend.text(), /港口图集/);

  const atlasRedirect = await fetch(origin + '/current/atlas', { redirect: 'manual' });
  assert.equal(atlasRedirect.status, 302);
  assert.equal(atlasRedirect.headers.get('location'), '/issues/' + issue.number + '/atlas.html');
  const deskRedirect = await fetch(origin + '/current/desk', { redirect: 'manual' });
  assert.equal(deskRedirect.status, 302);
  assert.equal(deskRedirect.headers.get('location'), '/issues/' + issue.number + '/desk.html');
  const printAddress = await fetch(origin + '/current/print', { redirect: 'manual' });
  assert.equal(printAddress.status, 404);
});

test('stale evidence at registration time rejects the whole group and leaves no partial approval', async t => {
  const { workspace, root, spec, audit } = await setup(t);
  const nextLegend = Buffer.from(canonical({ map: '再次修订的海图', plate: '图版', note: '第三次笺注' }));
  await rewriteSlot(root, spec.id, 'candidate', 'legend', nextLegend, true);
  const before = counts(workspace);
  await assert.rejects(
    workspace.jointDecide(spec.id, jointInput(audit, ['atlas', 'desk'])),
    { code: 'stale-evidence' }
  );
  assert.deepEqual(counts(workspace), before);

  const fresh = await workspace.inspect(spec.id);
  const plan = await workspace.preview(spec.id, selected(fresh, 'atlas', 'desk'));
  assert.equal(plan.eligible, false);
  assert.deepEqual(plan.holds.map(row => [row.entry, row.reason]), [
    ['atlas', 'needs-review'], ['desk', 'needs-review']
  ]);
  assert.equal(fresh.joints.groups[0].after.sha256, digest(nextLegend));
});

test('a broken participant blocks joint registration atomically while clean members stay independent', async t => {
  const { workspace, root, spec } = await setup(t);
  await rewriteSlot(root, spec.id, 'candidate', 'atlas-cards',
    Buffer.from('[{"tag":"map","title":"被改坏的卡片"}]'), false);
  const fresh = await workspace.inspect(spec.id);
  const atlas = fresh.cards.find(card => card.id === 'atlas');
  assert.ok(atlas.faults.some(fault => fault.code === 'digest-mismatch'));
  const before = counts(workspace);
  await assert.rejects(
    workspace.jointDecide(spec.id, jointInput(fresh, ['atlas', 'desk'])),
    { code: 'broken-evidence' }
  );
  assert.deepEqual(counts(workspace), before);

  // 不包含损坏入口的干净小组仍可独立联席登记。
  const ok = await workspace.jointDecide(spec.id, jointInput(fresh, ['desk', 'print']));
  assert.deepEqual(ok.members.map(member => member.entry), ['desk', 'print']);
  assert.equal(counts(workspace).joints, 1);
  assert.equal(counts(workspace).reviews, 2);
});

test('a same-named orphan copy and a one-sided entry cannot ride a joint decision', async t => {
  const { workspace, root, spec } = await setup(t);
  // 只在候选侧清单与实物中放入一个同名图例副本，但不被任何入口闭包引用：
  // 它对任何卡片都不构成双侧一致对应，也没有 slot=legend-one-sided 的共享组。
  const manifest = await readManifest(root, spec.id, 'candidate');
  const payload = Buffer.from(canonical({ map: '单侧同名图例', plate: '图版', note: '不能搭用' }));
  await writeFile(join(root, 'cases', spec.id, 'candidate', 'public', 'data', 'legend-one-sided.json'), payload);
  manifest.assets.push({
    id: 'legend-one-sided', path: 'data/legend-one-sided.json', kind: 'data', refs: [],
    size: payload.length, sha256: digest(payload)
  });
  await writeManifest(root, spec.id, 'candidate', manifest);

  const fresh = await workspace.inspect(spec.id);
  assert.equal(fresh.joints.groups.length, 1);
  assert.equal(fresh.joints.groups[0].slot, 'legend');
  await assert.rejects(
    workspace.jointDecide(spec.id, jointInput(fresh, ['atlas', 'desk'], { slot: 'legend-one-sided' })),
    { code: 'joint-change-not-shared' }
  );
  assert.deepEqual(counts(workspace), { reviews: 0, joints: 0 });

  // 仅在候选侧新增一个入口：它的图例变化是 added 单侧路径，不在真实 legend 组内。
  const oneSidedManifest = await readManifest(root, spec.id, 'candidate');
  const probeCards = Buffer.from(canonical([{ title: '单侧新入口卡片', tag: 'map' }]));
  const probePage = Buffer.from(
    '<main data-catalog="probe-only"></main><script type="module" src="assets/reader.js"></script>'
  );
  const sideDir = join(root, 'cases', spec.id, 'candidate');
  await writeFile(join(sideDir, 'public', 'data', 'probe-only.json'), probeCards);
  await writeFile(join(sideDir, 'public', 'probe-only.html'), probePage);
  oneSidedManifest.assets.push(
    {
      id: 'probe-only-cards', path: 'data/probe-only.json', kind: 'data', refs: [],
      size: probeCards.length, sha256: digest(probeCards)
    },
    {
      id: 'probe-only-page', path: 'probe-only.html', kind: 'page',
      refs: ['probe-only-cards', 'reader'],
      size: probePage.length, sha256: digest(probePage)
    }
  );
  oneSidedManifest.entries.push({ id: 'probe-only', title: '单侧新入口', root: 'probe-only-page' });
  await writeManifest(root, spec.id, 'candidate', oneSidedManifest);

  const inspected = await workspace.inspect(spec.id);
  const probe = inspected.cards.find(card => card.id === 'probe-only');
  assert.ok(probe);
  assert.ok(probe.stamp);
  await assert.rejects(
    workspace.jointDecide(spec.id, jointInput(inspected, ['atlas', 'probe-only'])),
    { code: 'joint-member-not-shared' }
  );
  assert.deepEqual(counts(workspace), { reviews: 0, joints: 0 });
});

test('an entry newly referencing the shared piece after registration must review itself', async t => {
  const { workspace, origin, root, spec, audit } = await setup(t);
  const registration = await workspace.jointDecide(spec.id, jointInput(audit, ['atlas', 'desk']));
  assert.deepEqual(registration.members.map(member => member.entry), ['atlas', 'desk']);

  // 登记之后，两侧同步新增 gallery 入口；它经 reader 实际使用同一次图例变化。
  await addCoherentEntry(root, spec.id, 'gallery', '展廊新入口');
  const fresh = await workspace.inspect(spec.id);
  const group = fresh.joints.groups[0];
  assert.deepEqual(group.members.map(member => member.entry).sort(), ['atlas', 'desk', 'gallery', 'print']);
  const galleryMember = group.members.find(member => member.entry === 'gallery');
  assert.equal(galleryMember.review, null);
  assert.deepEqual(fresh.joints.registrations[0].members.map(member => member.entry), ['atlas', 'desk']);

  // 旧联席决定不覆盖新入口：三者批次只剩 gallery 待审。
  const blocked = await workspace.preview(spec.id, selected(fresh, 'atlas', 'desk', 'gallery'));
  assert.equal(blocked.eligible, false);
  assert.deepEqual(blocked.holds.map(row => [row.entry, row.reason]), [['gallery', 'needs-review']]);

  // gallery 走自己的单入口复核（它的首张 delta 就是共享图例变化）。
  const galleryCard = fresh.cards.find(card => card.id === 'gallery');
  assert.equal(galleryCard.deltas.length, 1);
  assert.equal(galleryCard.deltas[0].slot, 'legend');
  await approve(workspace, fresh, 'gallery');

  const ready = await workspace.inspect(spec.id);
  const plan = await workspace.preview(spec.id, selected(ready, 'atlas', 'desk', 'gallery'));
  assert.equal(plan.eligible, true);
  const issue = await workspace.publish(spec.id, selected(ready, 'atlas', 'desk', 'gallery'));
  assert.deepEqual(issue.entries.map(entry => entry.id), ['atlas', 'desk', 'gallery']);
  const legendFile = issue.files.find(file => file.slot === 'legend');
  assert.deepEqual(legendFile.owners, ['atlas', 'desk', 'gallery']);

  const legend = await (await fetch(origin + '/issues/' + issue.number + '/data/legend.json')).json();
  assert.equal(legend.map, '港口图集');
  const galleryRedirect = await fetch(origin + '/current/gallery', { redirect: 'manual' });
  assert.equal(galleryRedirect.status, 302);
  assert.equal(galleryRedirect.headers.get('location'), '/issues/' + issue.number + '/gallery.html');
});

test('joint withdrawal returns beneficiaries to pending and cannot withdraw twice', async t => {
  const { workspace, spec, audit } = await setup(t);
  const approved = await workspace.jointDecide(spec.id, jointInput(audit, ['atlas', 'desk']));
  assert.equal(approved.state, 'approved');
  const withdrawn = await workspace.jointDecide(
    spec.id, jointInput(audit, ['atlas', 'desk'], { action: 'withdraw', note: '联席依据复核后撤回' })
  );
  assert.equal(withdrawn.state, 'withdrawn');
  assert.equal(withdrawn.sequence, 2);

  const fresh = await workspace.inspect(spec.id);
  assert.deepEqual(reviewStates(fresh), { atlas: 'review', desk: 'review', print: 'review' });
  const plan = await workspace.preview(spec.id, selected(fresh, 'atlas', 'desk'));
  assert.deepEqual(plan.holds.map(row => [row.entry, row.reason]), [
    ['atlas', 'needs-review'], ['desk', 'needs-review']
  ]);
  await assert.rejects(
    workspace.jointDecide(spec.id, jointInput(audit, ['atlas', 'desk'], { action: 'withdraw' })),
    { code: 'no-approval' }
  );
  assert.equal(counts(workspace).joints, 2);
});

test('joint registration persists across reopening and keeps receipt linkage', async t => {
  const { workspace, root, spec, audit } = await setup(t);
  const registration = await workspace.jointDecide(spec.id, jointInput(audit, ['atlas', 'desk']));
  const after = await workspace.inspect(spec.id);
  const issue = await workspace.publish(spec.id, selected(after, 'atlas', 'desk'));

  const reopening = await openWorkspace(root);
  try {
    const joints = await reopening.joints(spec.id);
    assert.equal(joints.registrations.length, 1);
    assert.equal(joints.registrations[0].sequence, registration.sequence);
    assert.deepEqual(joints.registrations[0].members.map(member => member.entry), ['atlas', 'desk']);
    const receipt = reopening.receipt(issue.number);
    assert.ok(receipt.decisions.every(row => row.jointId === registration.sequence));
    assert.equal(reopening.verify(issue.number).complete, true);
    assert.match(reopening.asset(issue.number, 'data/legend.json').bytes.toString(), /港口图集/);
  } finally {
    reopening.close();
  }
});

test('joint API is available over HTTP with the documented route and aliases', async t => {
  const { origin, spec, audit } = await setup(t);
  const stamps = Object.fromEntries(audit.cards.map(card => [card.id, card.stamp]));
  const response = await fetch(origin + '/api/cases/' + spec.id + '/joint-decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      changeKey: audit.joints.groups[0].key,
      entries: ['atlas', 'desk'],
      stamps: { atlas: stamps.atlas, desk: stamps.desk },
      reviewer: 'HTTP 联席员',
      note: '经 HTTP 一次登记'
    })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.sequence, 1);
  assert.deepEqual(body.members.map(member => member.entry), ['atlas', 'desk']);

  const overview = await (await fetch(origin + '/api/cases/' + spec.id + '/joints')).json();
  assert.equal(overview.registrations.length, 1);
  assert.equal(overview.groups[0].members.find(member => member.entry === 'atlas').review.jointId, body.sequence);

  const bad = await fetch(origin + '/api/cases/' + spec.id + '/joint-decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slot: 'legend', entries: ['atlas'], stamps: { atlas: '0'.repeat(64) }, reviewer: 'x', note: 'y' })
  });
  assert.equal(bad.status, 409);
  assert.equal((await bad.json()).code, 'stale-evidence');

  const alias = await fetch(origin + '/api/cases/' + spec.id + '/joint', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slot: 'legend', entries: ['print'], stamps: { print: stamps.print }, reviewer: 'x', note: 'y' })
  });
  assert.equal(alias.status, 201);
  const aliasBody = await alias.json();
  assert.deepEqual(aliasBody.members.map(member => member.entry), ['print']);
});

test('joint approval also works when the legend change was made by an in-place rewrite', async t => {
  const { workspace, root, spec } = await setup(t, { candidate: 'identical' });
  const baseline = await workspace.inspect(spec.id);
  assert.equal(baseline.joints.groups.length, 0);
  const revised = Buffer.from(canonical({ map: '改写海图', plate: '图版', note: '改写后的笺注' }));
  await rewriteSlot(root, spec.id, 'candidate', 'legend', revised, true);
  const audit = await workspace.inspect(spec.id);
  assert.equal(audit.joints.groups.length, 1);
  const registration = await workspace.jointDecide(spec.id, jointInput(audit, ['atlas', 'desk', 'print']));
  assert.deepEqual(registration.members.map(member => member.entry), ['atlas', 'desk', 'print']);
  const after = await workspace.inspect(spec.id);
  const plan = await workspace.preview(spec.id, selected(after, 'atlas', 'desk', 'print'));
  assert.equal(plan.eligible, true);
  const issue = await workspace.publish(spec.id, selected(after, 'atlas', 'desk', 'print'));
  assert.deepEqual(issue.files.find(file => file.slot === 'legend').owners, ['atlas', 'desk', 'print']);
  const legendBytes = workspace.asset(issue.number, 'data/legend.json').bytes;
  assert.match(legendBytes.toString(), /改写海图/);
});
