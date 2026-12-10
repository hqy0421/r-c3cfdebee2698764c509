import { digest, ordered } from '../evidence/contract.mjs';
import { activeNumber, readIssue } from './archive.mjs';

export function inspectReceipt(db, number) {
  const issue = readIssue(db, number);
  if (!issue) {
    return null;
  }
  const approvals = new Map();
  const read = db.prepare('SELECT body,recorded FROM reviews WHERE sequence=?');
  const entries = issue.entries.map(entry => {
    for (const sequence of entry.approvals) {
      if (!approvals.has(sequence)) {
        const row = read.get(sequence);
        approvals.set(sequence, row ? {
          sequence,
          recorded: row.recorded,
          ...JSON.parse(row.body)
        } : { sequence, missing: true });
      }
    }
    const files = issue.files.filter(file => file.owners.includes(entry.id));
    const privateBytes = files.filter(file => file.owners.length === 1)
      .reduce((sum, file) => sum + file.size, 0);
    const sharedBytes = files.filter(file => file.owners.length > 1)
      .reduce((sum, file) => sum + file.size, 0);
    return {
      ...entry,
      privateBytes,
      sharedBytes,
      objectCount: new Set(files.map(file => file.digest)).size,
      url: '/issues/' + number + '/' + entry.page
    };
  });
  return {
    ...issue,
    active: activeNumber(db) === number,
    entries,
    decisions: [...approvals.values()]
  };
}

export function verifyArchive(db, number) {
  const issue = readIssue(db, number);
  if (!issue) {
    return null;
  }
  const objects = new Map();
  const read = db.prepare('SELECT bytes FROM objects WHERE digest=?');
  const faults = [];
  let checkedBytes = 0;
  for (const file of issue.files) {
    if (!objects.has(file.digest)) {
      const data = read.get(file.digest);
      objects.set(file.digest, data ? {
        size: data.bytes.length,
        digest: digest(data.bytes)
      } : null);
      checkedBytes += data?.bytes.length ?? 0;
    }
    const observed = objects.get(file.digest);
    if (!observed || observed.digest !== file.digest || observed.size !== file.size) {
      faults.push({
        path: file.path,
        owners: file.owners,
        expected: { size: file.size, digest: file.digest },
        observed
      });
    }
  }
  const entries = issue.entries.map(entry => {
    const affected = faults.filter(fault => fault.owners.includes(entry.id));
    return {
      id: entry.id,
      complete: !affected.length,
      missingOrChanged: ordered(affected.map(fault => fault.path))
    };
  });
  return {
    number,
    complete: !faults.length,
    checkedObjects: objects.size,
    checkedBytes,
    paths: issue.files.length,
    faults,
    entries
  };
}
