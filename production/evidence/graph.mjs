import { ordered } from './contract.mjs';

export function traceEntry(build, entryId) {
  const entry = build.manifest.entries.get(entryId);
  const routes = new Map();
  const faults = [];
  if (!entry) {
    return { entry: null, routes, faults: [{ code: 'entry-absent', slot: entryId }] };
  }
  const queue = [[entry.root]];
  routes.set(entry.root, queue[0]);
  for (let head = 0; head < queue.length; head += 1) {
    const route = queue[head];
    const id = route.at(-1);
    const fact = build.facts.get(id);
    if (!fact) {
      faults.push({ code: 'undeclared-reference', slot: id });
      continue;
    }
    if (id === entry.root && fact.kind !== 'page') {
      faults.push({ code: 'invalid-root', slot: id });
    }
    for (const code of fact.issues) {
      faults.push({ code, slot: id });
    }
    for (const next of fact.refs) {
      if (routes.has(next)) {
        continue;
      }
      const path = [...route, next];
      routes.set(next, path);
      queue.push(path);
    }
  }
  return { entry, routes, faults };
}

export function indexEntries(build) {
  const entries = new Map();
  const owners = new Map();
  for (const id of ordered(build.manifest.entries.keys())) {
    const trace = traceEntry(build, id);
    entries.set(id, trace);
    for (const slot of trace.routes.keys()) {
      const names = owners.get(slot) ?? [];
      names.push(id);
      owners.set(slot, names);
    }
  }
  return { entries, owners };
}

export function describeRoute(trace, slot) {
  const route = trace?.routes.get(slot);
  if (!route) {
    return null;
  }
  return {
    depth: route.length - 1,
    source: route[0],
    parent: route.length > 1 ? route.at(-2) : null,
    chain: route
  };
}

export function graphInventory(build, index) {
  const unused = [];
  const shared = [];
  const incoming = new Map();
  for (const fact of build.facts.values()) {
    for (const target of fact.refs) {
      const parents = incoming.get(target) ?? [];
      parents.push(fact.id);
      incoming.set(target, parents);
    }
  }
  for (const id of ordered(build.facts.keys())) {
    const owners = index.owners.get(id) ?? [];
    const fact = build.facts.get(id);
    if (!owners.length) {
      unused.push({ id, path: fact.path, size: fact.observed?.size ?? null });
    }
    if (owners.length > 1) {
      shared.push({
        id,
        path: fact.path,
        owners,
        incoming: ordered(incoming.get(id) ?? [])
      });
    }
  }
  return { unused, shared };
}
