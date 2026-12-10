import { ordered, fingerprint } from '../evidence/contract.mjs';
import { inventorySummary } from '../evidence/collect.mjs';
import { indexEntries, graphInventory, describeRoute } from '../evidence/graph.mjs';
import { finding, compareTraces, snapshotStamp, buildFaults } from './difference.mjs';

function buildCard(id, left, right, leftIndex, rightIndex) {
  const a = leftIndex.entries.get(id);
  const b = rightIndex.entries.get(id);
  const before = snapshotStamp(left, a);
  const after = snapshotStamp(right, b);
  const faults = [
    ...buildFaults(left, a, 'reference', id),
    ...buildFaults(right, b, 'candidate', id)
  ];
  if (left.manifest.collection !== right.manifest.collection) {
    faults.unshift(finding('collection-mismatch', 'pair', id));
  }
  const deltas = compareTraces(id, left, right, a, b);
  const slots = ordered(new Set([
    ...(a?.routes.keys() ?? []),
    ...(b?.routes.keys() ?? [])
  ]));
  return {
    id,
    title: b?.entry.title ?? a.entry.title,
    root: b?.entry.root ?? null,
    before,
    after,
    stamp: fingerprint({ before, after, faults }),
    faults,
    deltas,
    slots
  };
}

function buildSide(build, index) {
  return {
    inventory: inventorySummary(build),
    graph: graphInventory(build, index)
  };
}

export function comparePair(reference, candidate) {
  const leftIndex = indexEntries(reference);
  const rightIndex = indexEntries(candidate);
  const names = ordered(new Set([
    ...reference.manifest.entries.keys(),
    ...candidate.manifest.entries.keys()
  ]));
  const cards = new Map();
  for (const name of names) {
    cards.set(name, buildCard(name, reference, candidate, leftIndex, rightIndex));
  }
  const pairId = fingerprint([...cards.values()].map(card => [card.id, card.stamp]));
  return {
    reference,
    candidate,
    leftIndex,
    rightIndex,
    cards,
    pairId
  };
}

export function pairSummary(pair) {
  return {
    pairId: pair.pairId,
    collection: pair.candidate.manifest.collection,
    reference: buildSide(pair.reference, pair.leftIndex),
    candidate: buildSide(pair.candidate, pair.rightIndex),
    cards: [...pair.cards.values()]
  };
}

function slotSide(build, index, entry, slot) {
  const fact = build.facts.get(slot);
  const route = describeRoute(index.entries.get(entry), slot);
  if (!fact && !route) {
    return null;
  }
  const parents = [];
  for (const asset of build.facts.values()) {
    if (asset.refs.includes(slot)) {
      parents.push(asset.id);
    }
  }
  return {
    fact: fact ?? null,
    route,
    owners: index.owners.get(slot) ?? [],
    parents: ordered(parents)
  };
}

export function slotDossier(pair, entry, slot) {
  const card = pair.cards.get(entry);
  if (!card?.slots.includes(slot)) {
    return null;
  }
  return {
    entry,
    slot,
    reference: slotSide(pair.reference, pair.leftIndex, entry, slot),
    candidate: slotSide(pair.candidate, pair.rightIndex, entry, slot),
    faults: card.faults.filter(fault => fault.slot === slot),
    deltas: card.deltas.filter(delta => delta.subject === 'asset' && delta.slot === slot)
  };
}

export function readExcerpt(pair, side, slot, offset, length) {
  const build = side === 'reference' ? pair.reference : pair.candidate;
  const fact = build.facts.get(slot);
  const file = fact && build.files.get(fact.path);
  if (!file) {
    return null;
  }
  const start = Math.min(offset, file.size);
  const stop = Math.min(file.size, start + length);
  const bytes = file.bytes.subarray(start, stop);
  const lines = [];
  for (let pos = 0; pos < bytes.length; pos += 16) {
    const block = [...bytes.subarray(pos, pos + 16)];
    lines.push({
      offset: start + pos,
      hex: block.map(value => value.toString(16).padStart(2, '0')).join(' '),
      text: block.map(value => value >= 32 && value < 127 ? String.fromCharCode(value) : '.').join('')
    });
  }
  return {
    side,
    slot,
    path: file.path,
    digest: file.sha256,
    size: file.size,
    start,
    stop,
    more: stop < file.size,
    lines
  };
}
