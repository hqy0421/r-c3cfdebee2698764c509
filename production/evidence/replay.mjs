import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { canonical, fingerprint, ordered } from './contract.mjs';
import { collectBuild } from './collect.mjs';

function definition(manifest) {
  return {
    collection: manifest.collection,
    entries: ordered(manifest.entries.keys()).map(id => manifest.entries.get(id)),
    assets: ordered(manifest.assets.keys()).map(id => manifest.assets.get(id))
  };
}

function observedInventory(build) {
  return ordered(build.files.keys()).map(path => {
    const { size, sha256 } = build.files.get(path);
    return { path, size, sha256 };
  });
}

function compareList(before, after, key) {
  const left = new Map(before.map(item => [item[key], item]));
  const right = new Map(after.map(item => [item[key], item]));
  const changes = [];
  for (const id of ordered(new Set([...left.keys(), ...right.keys()]))) {
    const a = left.get(id) ?? null;
    const b = right.get(id) ?? null;
    if (canonical(a) !== canonical(b)) {
      changes.push({
        id,
        before: a,
        after: b,
        kind: a === null ? 'added' : b === null ? 'removed' : 'changed'
      });
    }
  }
  return changes;
}

export function compareReplay(captured, replayed) {
  const first = definition(captured.manifest);
  const second = definition(replayed.manifest);
  const files = observedInventory(captured);
  const reproduced = observedInventory(replayed);
  const entries = compareList(first.entries, second.entries, 'id');
  const assets = compareList(first.assets, second.assets, 'id');
  const physical = compareList(files, reproduced, 'path');
  const collectionMatches = first.collection === second.collection;
  const declarationsMatch = collectionMatches && entries.length === 0 && assets.length === 0;
  const filesMatch = physical.length === 0;
  return {
    exact: declarationsMatch && filesMatch,
    declarationsMatch,
    filesMatch,
    collectionMatches,
    entries,
    assets,
    files: physical,
    original: {
      definition: fingerprint(first),
      inventory: fingerprint(files),
      paths: files.length
    },
    replayed: {
      definition: fingerprint(second),
      inventory: fingerprint(reproduced),
      paths: reproduced.length
    }
  };
}

export async function replayPair(root, specification, pair, compile) {
  const staging = await mkdtemp(join(root, '.replay-'));
  try {
    const sides = ['reference', 'candidate'];
    const results = [];
    for (const side of sides) {
      const directory = join(staging, side);
      await compile(directory, specification[side]);
      const fresh = await collectBuild(directory);
      results.push({
        side,
        recipe: specification[side],
        ...compareReplay(pair[side], fresh)
      });
    }
    return {
      caseId: specification.id,
      pairId: pair.pairId,
      exact: results.every(item => item.exact),
      sides: results
    };
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}
