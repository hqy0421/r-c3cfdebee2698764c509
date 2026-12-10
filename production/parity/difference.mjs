import { fingerprint, canonical, ordered } from '../evidence/contract.mjs';

const captions = Object.freeze({
  'entry-absent': '构建未声明这个入口',
  'invalid-root': '入口根槽不是页面',
  'undeclared-reference': '闭包引用了未声明的槽位',
  'file-missing': '声明文件未到盘',
  'size-mismatch': '实物长度与声明不同',
  'digest-mismatch': '实物摘要与声明不同',
  'loose-file': '有文件无法归入本次清单',
  'collection-mismatch': '两版属于不同资料集',
  added: '候选版新增依赖',
  removed: '候选版移除依赖',
  content: '槽位实物内容改变',
  location: '产物位置改变',
  kind: '交付类型改变',
  links: '直接引用集合改变',
  entry: '入口声明改变'
});

export function finding(code, side, slot, details = {}) {
  return {
    code,
    side,
    slot,
    title: captions[code],
    ...details
  };
}

function comparable(fact) {
  if (!fact) {
    return null;
  }
  return {
    path: fact.path,
    kind: fact.kind,
    refs: fact.refs,
    declared: fact.declared,
    observed: fact.observed
  };
}

function classify(before, after) {
  if (!before) {
    return ['added'];
  }
  if (!after) {
    return ['removed'];
  }
  const reasons = [];
  if (before.observed?.sha256 !== after.observed?.sha256) {
    reasons.push('content');
  }
  if (before.path !== after.path) {
    reasons.push('location');
  }
  if (before.kind !== after.kind) {
    reasons.push('kind');
  }
  if (canonical(before.refs) !== canonical(after.refs)) {
    reasons.push('links');
  }
  return reasons;
}

function makeDelta(entry, slot, reasons, before, after, subject) {
  const identity = {
    entry,
    slot,
    subject,
    before,
    after
  };
  return {
    id: fingerprint(identity),
    slot,
    subject,
    reasons,
    titles: reasons.map(code => captions[code]),
    from: before,
    to: after
  };
}

export function compareTraces(entry, left, right, leftTrace, rightTrace) {
  const deltas = [];
  const ids = ordered(new Set([
    ...(leftTrace?.routes.keys() ?? []),
    ...(rightTrace?.routes.keys() ?? [])
  ]));
  for (const slot of ids) {
    const before = leftTrace?.routes.has(slot) ? left.facts.get(slot) : null;
    const after = rightTrace?.routes.has(slot) ? right.facts.get(slot) : null;
    if (!before && !after) {
      continue;
    }
    const reasons = classify(before, after);
    if (reasons.length) {
      deltas.push(makeDelta(entry, slot, reasons, comparable(before), comparable(after), 'asset'));
    }
  }
  const before = leftTrace?.entry ?? null;
  const after = rightTrace?.entry ?? null;
  if (before && after && canonical(before) !== canonical(after)) {
    deltas.push(makeDelta(entry, entry, ['entry'], before, after, 'entry'));
  }
  return deltas;
}

export function snapshotStamp(build, trace) {
  if (!trace) {
    return null;
  }
  const members = ordered(trace.routes.keys()).map(id => ({
    id,
    fact: comparable(build.facts.get(id))
  }));
  return fingerprint({
    collection: build.manifest.collection,
    entry: trace.entry,
    members
  });
}

export function buildFaults(build, trace, side, entry) {
  const faults = [];
  if (!trace) {
    faults.push(finding('entry-absent', side, entry));
  } else {
    for (const { code, slot } of trace.faults) {
      faults.push(finding(code, side, slot, {
        route: trace.routes.get(slot),
        path: build.facts.get(slot)?.path ?? null
      }));
    }
  }
  for (const path of build.extras) {
    faults.push(finding('loose-file', side, null, { path }));
  }
  return faults;
}
