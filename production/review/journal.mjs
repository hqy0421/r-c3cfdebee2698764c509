import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { decideChange, reviewStatus } from './decisions.mjs';

export function openJournal(directory) {
  const db = new DatabaseSync(join(directory, 'journal.sqlite'));
  db.exec('PRAGMA foreign_keys=ON');
  db.exec('PRAGMA busy_timeout=5000');
  db.exec('PRAGMA journal_mode=WAL');
  db.exec([
    'CREATE TABLE IF NOT EXISTS reviews (',
    'sequence INTEGER PRIMARY KEY, case_id TEXT NOT NULL, entry TEXT NOT NULL,',
    'stamp TEXT NOT NULL, delta_id TEXT NOT NULL, state TEXT NOT NULL,',
    'body TEXT NOT NULL, recorded TEXT NOT NULL)',
    '; CREATE INDEX IF NOT EXISTS review_scope ON reviews(case_id,entry,stamp,delta_id,sequence)',
    '; CREATE TABLE IF NOT EXISTS issues (',
    'number INTEGER PRIMARY KEY, case_id TEXT NOT NULL, pair_id TEXT NOT NULL,',
    'recorded TEXT NOT NULL, body TEXT NOT NULL)',
    '; CREATE TABLE IF NOT EXISTS objects (digest TEXT PRIMARY KEY, bytes BLOB NOT NULL)',
    '; CREATE TABLE IF NOT EXISTS active_issue (singleton INTEGER PRIMARY KEY CHECK(singleton=1),',
    'number INTEGER NOT NULL REFERENCES issues(number))'
  ].join(' '));
  return db;
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function decode(row) {
  return {
    ...JSON.parse(row.body),
    sequence: row.sequence,
    recorded: row.recorded
  };
}

export function readDecisions(db, caseId) {
  const sql = [
    'SELECT sequence, body, recorded FROM reviews',
    'WHERE case_id=? ORDER BY sequence'
  ].join(' ');
  return db.prepare(sql).all(caseId).map(decode);
}

export function reviewHistory(db, caseId, entry) {
  const sql = [
    'SELECT sequence, body, recorded FROM reviews',
    'WHERE case_id=? AND entry=? ORDER BY sequence DESC'
  ].join(' ');
  return db.prepare(sql).all(caseId, entry).map(decode);
}

export function writeDecision(db, caseId, pair, input) {
  return transaction(db, () => {
    const lookup = [
      'SELECT body, recorded, sequence FROM reviews WHERE case_id=?',
      'AND entry=? AND stamp=? AND delta_id=? ORDER BY sequence DESC LIMIT 1'
    ].join(' ');
    const row = db.prepare(lookup).get(caseId, input.entry, input.stamp, input.deltaId);
    const decision = decideChange(pair, input, row && decode(row));
    const recorded = new Date().toISOString();
    const insert = [
      'INSERT INTO reviews(case_id,entry,stamp,delta_id,state,body,recorded)',
      'VALUES(?,?,?,?,?,?,?)'
    ].join(' ');
    const result = db.prepare(insert).run(
      caseId,
      decision.entry,
      decision.stamp,
      decision.deltaId,
      decision.state,
      JSON.stringify(decision),
      recorded
    );
    return { ...decision, recorded, sequence: Number(result.lastInsertRowid) };
  });
}

export function summarizeReviews(db, caseId, pair) {
  const rows = readDecisions(db, caseId);
  const statuses = [];
  const counts = { ready: 0, broken: 0, approved: 0, review: 0 };
  for (const card of pair.cards.values()) {
    const status = reviewStatus(card, rows);
    statuses.push(status);
    counts[status.state] += 1;
  }
  return { statuses, counts, events: rows.length };
}
