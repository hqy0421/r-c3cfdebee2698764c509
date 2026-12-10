import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { once } from 'node:events';
import { openWorkspace } from '../production/service/workspace.mjs';
import { localServer } from '../production/service/http.mjs';
import { digest, canonical } from '../production/evidence/contract.mjs';

export async function sandbox(parent = '.test-runs') {
  const base = resolve(parent);
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'run-'));
  return { root, clean: () => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) };
}

export async function serve(root) {
  const workspace = await openWorkspace(root);
  const server = localServer(workspace);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    workspace,
    origin: 'http://127.0.0.1:' + server.address().port,
    async stop() {
      server.close();
      await once(server, 'close');
      workspace.close();
    }
  };
}

export function selected(audit, ...entries) {
  const stamps = Object.fromEntries(audit.cards.map(item => [item.id, item.stamp]));
  return { entries, stamps, previous: audit.active, operator: '本地发行员' };
}

export async function rewriteSlot(root, id, side, slot, bytes, alignManifest = false) {
  const dir = join(root, 'cases', id, side);
  const filename = join(dir, 'manifest.json');
  const manifest = JSON.parse(await readFile(filename, 'utf8'));
  const asset = manifest.assets.find(item => item.id === slot);
  await writeFile(join(dir, 'public', asset.path), bytes);
  if (alignManifest) {
    asset.sha256 = digest(bytes);
    asset.size = bytes.length;
    await writeFile(filename, canonical(manifest));
  }
}

export async function approve(workspace, audit, id, action = 'approve') {
  const card = audit.cards.find(item => item.id === id);
  const [delta] = card.deltas;
  return workspace.decide(audit.spec.id, {
    entry: id,
    stamp: card.stamp,
    deltaId: delta.id,
    action,
    reviewer: '本地复核员',
    note: '核对了馆藏样本'
  });
}
