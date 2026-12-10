import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { label } from '../evidence/contract.mjs';
import { decideChange, reviewStatus, DecisionError } from './decisions.mjs';
import {
  sharedChangeGroups,
  normalizeJointMembers,
  resolveJointAnchor,
  validateJointMembers
} from './joint.mjs';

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
    '; CREATE TABLE IF NOT EXISTS joint_registrations (',
    'sequence INTEGER PRIMARY KEY, case_id TEXT NOT NULL, anchor_key TEXT NOT NULL,',
    'slot TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL, recorded TEXT NOT NULL)',
    '; CREATE INDEX IF NOT EXISTS joint_scope ON joint_registrations(case_id,anchor_key,sequence)',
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

export function readJointRegistrations(db, caseId) {
  const rows = db.prepare([
    'SELECT sequence, body, recorded FROM joint_registrations',
    'WHERE case_id=? ORDER BY sequence'
  ].join(' ')).all(caseId);
  return rows.map(row => ({
    ...JSON.parse(row.body),
    sequence: row.sequence,
    recorded: row.recorded
  }));
}

function latestReviewRow(db, caseId, entry, stamp, deltaId) {
  const lookup = [
    'SELECT body, recorded, sequence FROM reviews WHERE case_id=?',
    'AND entry=? AND stamp=? AND delta_id=? ORDER BY sequence DESC LIMIT 1'
  ].join(' ');
  const row = db.prepare(lookup).get(caseId, entry, stamp, deltaId);
  return row ? decode(row) : null;
}

const insertReviewSql = [
  'INSERT INTO reviews(case_id,entry,stamp,delta_id,state,body,recorded)',
  'VALUES(?,?,?,?,?,?,?)'
].join(' ');

// 一次联席登记：先在同一事务内完成全部参与入口的校验，再写一条联席登记
// 记录和每个受益入口各自的决定行（携带 jointId 互相牵连）。任一校验失败
// 整体回滚，绝不会留下只批准一部分入口的登记。
export function writeJointDecision(db, caseId, pair, input) {
  const action = input.action === undefined || input.action === null ? 'approve' : input.action;
  if (action !== 'approve' && action !== 'withdraw') {
    throw new DecisionError('unknown-action', '未知复核动作');
  }
  const reviewer = label(input.reviewer, 'reviewer', 64);
  const note = label(input.note, 'note', 360);
  const members = normalizeJointMembers(input);
  if (!members.length) {
    throw new DecisionError('empty-batch', '请选择至少一个参与入口');
  }
  const group = resolveJointAnchor(pair, input);
  const checked = validateJointMembers(pair, group, members);

  return transaction(db, () => {
    const recorded = new Date().toISOString();
    const state = action === 'approve' ? 'approved' : 'withdrawn';
    if (action === 'withdraw') {
      for (const { card, peer } of checked) {
        const previous = latestReviewRow(db, caseId, card.id, card.stamp, peer.deltaId);
        if (previous?.state !== 'approved') {
          throw new DecisionError('no-approval', '该共享变化在这些入口上没有可撤回的批准', {
            entry: card.id,
            slot: group.slot
          });
        }
      }
    }
    const registration = {
      caseId,
      kind: 'joint',
      action,
      state,
      anchor: {
        key: group.key,
        slot: group.slot,
        path: group.path,
        kind: group.kind,
        reasons: group.reasons,
        before: group.before,
        after: group.after
      },
      reviewer,
      note,
      recorded,
      members: checked.map(({ card, peer }) => ({
        entry: card.id,
        title: card.title,
        stamp: card.stamp,
        deltaId: peer.deltaId
      }))
    };
    const jointResult = db.prepare([
      'INSERT INTO joint_registrations(case_id,anchor_key,slot,state,body,recorded)',
      'VALUES(?,?,?,?,?,?)'
    ].join(' ')).run(caseId, group.key, group.slot, state, JSON.stringify(registration), recorded);
    const jointSequence = Number(jointResult.lastInsertRowid);

    const decisions = [];
    for (const { card, peer } of checked) {
      const decision = {
        entry: card.id,
        stamp: card.stamp,
        deltaId: peer.deltaId,
        slot: group.slot,
        reasons: group.reasons,
        state,
        reviewer,
        note,
        jointId: jointSequence,
        jointKey: group.key
      };
      const result = db.prepare(insertReviewSql).run(
        caseId,
        decision.entry,
        decision.stamp,
        decision.deltaId,
        state,
        JSON.stringify(decision),
        recorded
      );
      const sequence = Number(result.lastInsertRowid);
      registration.members.find(member => member.entry === card.id).reviewSequence = sequence;
      decisions.push({ ...decision, sequence, recorded });
    }

    const body = { sequence: jointSequence, ...registration };
    db.prepare('UPDATE joint_registrations SET body=? WHERE sequence=?')
      .run(JSON.stringify(body), jointSequence);
    return { ...body, decisions };
  });
}

// 案卷级联席视图：共享变化组 + 每个成员在「当前证据指纹」下的最新决定，
// 以及全部联席登记历史。证据变化后旧联席行因指纹不匹配而自然失效。
export function jointOverview(db, caseId, pair) {
  const rows = readDecisions(db, caseId);
  const registrations = readJointRegistrations(db, caseId);
  const groups = sharedChangeGroups(pair).map(group => ({
    ...group,
    members: group.members.map(member => {
      let latest = null;
      for (const row of rows) {
        if (row.entry === member.entry && row.stamp === member.stamp && row.deltaId === member.deltaId) {
          latest = row;
        }
      }
      return {
        ...member,
        review: latest
          ? { sequence: latest.sequence, state: latest.state, jointId: latest.jointId ?? null }
          : null
      };
    })
  }));
  return { pairId: pair.pairId, groups, registrations };
}
