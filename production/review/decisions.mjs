import { label } from '../evidence/contract.mjs';

export class DecisionError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'DecisionError';
    this.code = code;
    this.details = details;
  }
}

export function requireCard(pair, id) {
  const card = pair.cards.get(id);
  if (!card) {
    throw new DecisionError('unknown-entry', '没有这个入口');
  }
  return card;
}

export function checkStamp(card, stamp) {
  if (stamp !== card.stamp) {
    throw new DecisionError('stale-evidence', '当前入口证据已变化，请重新核对', {
      entry: card.id,
      current: card.stamp
    });
  }
}

export function decideChange(pair, input, previous) {
  const card = requireCard(pair, input.entry);
  checkStamp(card, input.stamp);
  const delta = card.deltas.find(item => item.id === input.deltaId);
  if (!delta) {
    throw new DecisionError('unknown-change', '差异不属于所选证据');
  }
  if (!['approve', 'withdraw'].includes(input.action)) {
    throw new DecisionError('unknown-action', '未知复核动作');
  }
  if (input.action === 'approve' && card.faults.length) {
    throw new DecisionError('broken-evidence', '证据有缺口，不能批准变更', card.faults);
  }
  const state = input.action === 'approve' ? 'approved' : 'withdrawn';
  if (previous?.state === state) {
    throw new DecisionError('already-recorded', '这个决定已登记');
  }
  if (state === 'withdrawn' && previous?.state !== 'approved') {
    throw new DecisionError('no-approval', '没有可撤回的批准');
  }
  return {
    entry: card.id,
    stamp: card.stamp,
    deltaId: delta.id,
    slot: delta.slot,
    reasons: delta.reasons,
    state,
    reviewer: label(input.reviewer, 'reviewer', 64),
    note: label(input.note, 'note', 360)
  };
}

export function reviewStatus(card, rows) {
  const matches = new Map();
  for (const row of rows) {
    if (row.entry === card.id && row.stamp === card.stamp) {
      matches.set(row.deltaId, row);
    }
  }
  const pending = [];
  const approved = [];
  const changes = [];
  for (const delta of card.deltas) {
    const decision = matches.get(delta.id) ?? null;
    const accepted = decision?.state === 'approved';
    changes.push({ deltaId: delta.id, decision, accepted });
    if (accepted) {
      approved.push(delta.id);
    } else {
      pending.push(delta.id);
    }
  }
  let state = 'ready';
  if (card.faults.length) {
    state = 'broken';
  } else if (pending.length) {
    state = 'review';
  } else if (approved.length) {
    state = 'approved';
  }
  return { entry: card.id, stamp: card.stamp, state, pending, approved, changes };
}
