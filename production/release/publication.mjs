import { digest, token } from '../evidence/contract.mjs';
import { activeNumber, readIssue } from './archive.mjs';
import { DecisionError } from '../review/decisions.mjs';

function publicationUrl(number, page) {
  return '/issues/' + number + '/' + page;
}

export function publicationLinks(issue) {
  return issue.entries.map(item => ({
    id: item.id,
    title: item.title,
    address: '/current/' + item.id,
    snapshot: publicationUrl(issue.number, item.page),
    dependencies: item.files.length
  }));
}

export function currentPublication(db) {
  const number = activeNumber(db);
  if (number === null) {
    return { number: null, recorded: null, entries: [] };
  }
  const issue = readIssue(db, number);
  if (!issue) {
    throw new DecisionError('archive-incomplete', '活动发行的封存记录缺失');
  }
  return {
    number,
    recorded: issue.recorded,
    entries: publicationLinks(issue)
  };
}

function verifyPublicEntry(db, issue, entry) {
  const files = new Map(issue.files.map(file => [file.path, file]));
  const root = files.get(entry.page);
  if (!root || root.kind !== 'page' || !entry.files.includes(root.path)) {
    throw new DecisionError('archive-incomplete', '活动发行缺少有效入口页面');
  }
  const verified = new Map();
  const read = db.prepare('SELECT bytes FROM objects WHERE digest=?');
  for (const path of entry.files) {
    const item = files.get(path);
    if (!item?.owners.includes(entry.id)) {
      throw new DecisionError('archive-incomplete', '活动入口的封存清单不完整', { path });
    }
    if (!verified.has(item.digest)) {
      const stored = read.get(item.digest)?.bytes;
      verified.set(item.digest, stored && digest(stored) === item.digest ? stored.length : -1);
    }
    if (verified.get(item.digest) !== item.size) {
      throw new DecisionError('archive-incomplete', '活动入口所需实物未通过复验', { path });
    }
  }
}

export function openActiveEntry(db, id) {
  token(id, 'entry');
  const number = activeNumber(db);
  const issue = number === null ? null : readIssue(db, number);
  const entry = issue?.entries.find(item => item.id === id);
  if (!entry) {
    return null;
  }
  verifyPublicEntry(db, issue, entry);
  return {
    issue: number,
    url: publicationUrl(number, entry.page)
  };
}
