import { digest, label } from '../evidence/contract.mjs';
import { readDecisions, transaction } from '../review/journal.mjs';
import { DecisionError } from '../review/decisions.mjs';
import { planRelease } from './admission.mjs';

export function activeNumber(db) {
  return db.prepare('SELECT number FROM active_issue WHERE singleton=1').get()?.number ?? null;
}

export function dispatch(db, caseId, pair, input) {
  return transaction(db, () => {
    const previous = activeNumber(db);
    if (input.previous !== previous) {
      throw new DecisionError('active-changed', '活动发行已改变，请重新确认批次');
    }
    const plan = planRelease(pair, input, readDecisions(db, caseId));
    if (!plan.eligible) {
      throw new DecisionError('release-held', '该批次未获准入', plan.holds);
    }
    const operator = label(input.operator, 'operator', 64);
    const recorded = new Date().toISOString();
    const store = db.prepare('INSERT OR IGNORE INTO objects(digest,bytes) VALUES(?,?)');
    for (const file of plan.files) {
      const actual = pair.candidate.files.get(file.path);
      store.run(file.digest, actual.bytes);
    }
    const body = {
      caseId,
      pairId: plan.pairId,
      previous,
      operator,
      recorded,
      entries: plan.entries,
      files: plan.files,
      totalBytes: plan.totalBytes
    };
    const result = db.prepare(
      'INSERT INTO issues(case_id,pair_id,recorded,body) VALUES(?,?,?,?)'
    ).run(caseId, plan.pairId, recorded, JSON.stringify(body));
    const number = Number(result.lastInsertRowid);
    db.prepare([
      'INSERT INTO active_issue(singleton,number) VALUES(1,?)',
      'ON CONFLICT(singleton) DO UPDATE SET number=excluded.number'
    ].join(' ')).run(number);
    return { number, ...body };
  });
}

export function readIssue(db, number) {
  const row = db.prepare('SELECT number,body FROM issues WHERE number=?').get(number);
  if (!row) {
    return null;
  }
  return { number: row.number, ...JSON.parse(row.body) };
}

export function history(db, limit, before) {
  const sql = [
    'SELECT number, body FROM issues WHERE number<?',
    'ORDER BY number DESC LIMIT ?'
  ].join(' ');
  const active = activeNumber(db);
  return db.prepare(sql).all(before, limit).map(row => {
    const issue = JSON.parse(row.body);
    return {
      number: row.number,
      active: row.number === active,
      caseId: issue.caseId,
      operator: issue.operator,
      recorded: issue.recorded,
      entries: issue.entries.map(entry => entry.id),
      files: issue.files.length,
      totalBytes: issue.totalBytes
    };
  });
}

export function archivedFile(db, number, path) {
  const issue = readIssue(db, number);
  const file = issue?.files.find(item => item.path === path);
  if (!file) {
    return null;
  }
  const row = db.prepare('SELECT bytes FROM objects WHERE digest=?').get(file.digest);
  if (!row || row.bytes.length !== file.size || digest(row.bytes) !== file.digest) {
    throw new DecisionError('archive-incomplete', '发行库实物与封存清单不符');
  }
  return { ...file, bytes: Buffer.from(row.bytes) };
}

export function compareIssues(db, first, second) {
  const left = readIssue(db, first);
  const right = readIssue(db, second);
  if (!left || !right) {
    return null;
  }
  const before = new Map(left.files.map(file => [file.path, file]));
  const after = new Map(right.files.map(file => [file.path, file]));
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  const rows = [];
  for (const path of names) {
    const a = before.get(path);
    const b = after.get(path);
    let reason;
    if (!a) {
      reason = 'added';
    } else if (!b) {
      reason = 'removed';
    } else if (a.digest !== b.digest) {
      reason = 'content';
    } else if (a.owners.join() !== b.owners.join()) {
      reason = 'membership';
    } else {
      continue;
    }
    rows.push({ path, reason, before: a ?? null, after: b ?? null });
  }
  return { first, second, rows };
}
