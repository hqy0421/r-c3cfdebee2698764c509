import { ordered } from '../evidence/contract.mjs';

function bytesFor(build, slot) {
  const fact = build.facts.get(slot);
  const file = fact && build.files.get(fact.path);
  return file?.bytes ?? null;
}

function extent(left, right) {
  const limit = Math.min(left.length, right.length);
  let prefix = 0;
  while (prefix < limit && left[prefix] === right[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (suffix < limit - prefix && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) {
    suffix += 1;
  }
  return {
    prefix,
    suffix,
    before: [prefix, left.length - suffix],
    after: [prefix, right.length - suffix]
  };
}

function decodeLines(bytes) {
  if (!bytes || bytes.length > 64 * 1024 || bytes.includes(0)) {
    return null;
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    return lines.length <= 256 ? lines : null;
  } catch {
    return null;
  }
}

function alignLines(before, after) {
  const grid = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      grid[i][j] = before[i] === after[j]
        ? 1 + grid[i + 1][j + 1]
        : Math.max(grid[i + 1][j], grid[i][j + 1]);
    }
  }
  const rows = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      rows.push({ kind: 'equal', original: i + 1, revised: j + 1, text: before[i] });
      i += 1;
      j += 1;
    } else if (i < before.length && (j === after.length || grid[i + 1][j] >= grid[i][j + 1])) {
      rows.push({ kind: 'remove', original: i + 1, revised: null, text: before[i] });
      i += 1;
    } else {
      rows.push({ kind: 'add', original: null, revised: j + 1, text: after[j] });
      j += 1;
    }
  }
  return rows;
}

function matchingFiles(pair, slot, sha256) {
  const hits = [];
  if (!sha256) {
    return hits;
  }
  for (const side of ['reference', 'candidate']) {
    const build = pair[side];
    for (const id of ordered(build.facts.keys())) {
      const fact = build.facts.get(id);
      if (id !== slot && fact.observed?.sha256 === sha256) {
        hits.push({ side, slot: id, path: fact.path });
      }
    }
  }
  return hits;
}

export function inspectContents(pair, slot) {
  const left = bytesFor(pair.reference, slot);
  const right = bytesFor(pair.candidate, slot);
  const before = decodeLines(left);
  const after = decodeLines(right);
  const actual = pair.candidate.facts.get(slot)?.observed;
  return {
    slot,
    beforeBytes: left?.length ?? null,
    afterBytes: right?.length ?? null,
    overlap: left && right ? extent(left, right) : null,
    lines: before && after ? alignLines(before, after) : null,
    matches: matchingFiles(pair, slot, actual?.sha256)
  };
}

export function dependencyTable(pair, entry) {
  const card = pair.cards.get(entry);
  if (!card) {
    return null;
  }
  const rows = [];
  for (const slot of card.slots) {
    const before = pair.leftIndex.entries.get(entry)?.routes.get(slot);
    const after = pair.rightIndex.entries.get(entry)?.routes.get(slot);
    const oldFact = pair.reference.facts.get(slot);
    const newFact = pair.candidate.facts.get(slot);
    const issues = card.faults.filter(item => item.slot === slot);
    const changes = card.deltas.filter(item => item.slot === slot && item.subject === 'asset');
    rows.push({
      slot,
      path: newFact?.path ?? oldFact?.path ?? null,
      before: before ?? null,
      after: after ?? null,
      owners: pair.rightIndex.owners.get(slot) ?? [],
      refs: newFact?.refs ?? [],
      status: issues.length ? 'broken' : changes.length ? 'changed' : 'same',
      kinds: changes.flatMap(item => item.reasons),
      faults: issues.map(item => item.code)
    });
  }
  return { entry, rows };
}
