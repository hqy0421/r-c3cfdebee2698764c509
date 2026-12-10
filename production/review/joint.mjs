import { fingerprint, token, ContractError } from '../evidence/contract.mjs';
import { DecisionError, requireCard, checkStamp } from './decisions.mjs';

// 一次共享变化的物理对应关系。它刻意不含 entry：同一张图例在不同入口的
// 闭包里出现时，只有这份对应关系完全一致，才是「同一次变化」。
export function correspondenceOf(delta) {
  return {
    slot: delta.slot,
    path: delta.to?.path ?? delta.from?.path ?? null,
    kind: delta.to?.kind ?? delta.from?.kind ?? null,
    reasons: Array.isArray(delta.reasons) ? delta.reasons : [],
    before: delta.from?.observed
      ? { sha256: delta.from.observed.sha256, size: delta.from.observed.size }
      : null,
    after: delta.to?.observed
      ? { sha256: delta.to.observed.sha256, size: delta.to.observed.size }
      : null
  };
}

export function sharedChangeKey(correspondence) {
  return fingerprint({
    slot: correspondence.slot,
    path: correspondence.path,
    kind: correspondence.kind,
    before: correspondence.before,
    after: correspondence.after
  });
}

// 找出「同一槽位、同一双侧实物对应」在至少两个入口卡片上同时出现的变化组。
// 仅单侧存在（added/removed）、实测缺失或内容对应不同的槽位不会成组，
// 因此只拥有同名件或单侧路径的入口无法搭用这一决定。
export function sharedChangeGroups(pair) {
  const groups = new Map();
  for (const card of pair.cards.values()) {
    for (const delta of card.deltas) {
      if (delta.subject !== 'asset') {
        continue;
      }
      const correspondence = correspondenceOf(delta);
      if (!correspondence.before?.sha256 || !correspondence.after?.sha256) {
        continue;
      }
      const key = sharedChangeKey(correspondence);
      let group = groups.get(key);
      if (!group) {
        group = { key, ...correspondence, members: [] };
        groups.set(key, group);
      }
      group.members.push({
        entry: card.id,
        title: card.title,
        stamp: card.stamp,
        deltaId: delta.id
      });
    }
  }
  return [...groups.values()]
    .filter(group => group.members.length >= 2)
    .map(group => ({
      ...group,
      members: group.members.sort((a, b) =>
        a.entry < b.entry ? -1 : a.entry > b.entry ? 1 : 0)
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// 兼容三种请求形状：
//  { entries: ['atlas','desk'], stamps: { atlas: '…', desk: '…' } }
//  { members: [{ entry: 'atlas', stamp: '…' }, …] }
//  { group: [...], stamps: {...} }
export function normalizeJointMembers(input) {
  const raw = [];
  if (Array.isArray(input.members)) {
    for (const item of input.members) {
      if (typeof item === 'string') {
        raw.push({ id: item, stamp: input.stamps?.[item] ?? input.stamp ?? null });
      } else if (item && typeof item === 'object') {
        raw.push({
          id: item.entry ?? item.id,
          stamp: item.stamp ?? item.stampValue ?? input.stamp ?? null
        });
      } else {
        throw new ContractError('联席参与入口格式无效', 'members');
      }
    }
  } else {
    const ids = Array.isArray(input.entries)
      ? input.entries
      : Array.isArray(input.group)
        ? input.group
        : Array.isArray(input.selected)
          ? input.selected
          : Array.isArray(input.ids)
            ? input.ids
            : Array.isArray(input.participants)
              ? input.participants
              : typeof input.entry === 'string'
                ? [input.entry]
                : [];
    const stamps = input.stamps && typeof input.stamps === 'object' ? input.stamps : {};
    for (const item of ids) {
      if (typeof item === 'string') {
        raw.push({ id: item, stamp: stamps[item] ?? input.stamp ?? null });
      } else if (item && typeof item === 'object') {
        const id = item.entry ?? item.id;
        raw.push({
          id,
          stamp: item.stamp ?? item.stampValue ?? stamps[id] ?? input.stamp ?? null
        });
      } else {
        throw new ContractError('联席参与入口格式无效', 'entries');
      }
    }
  }
  const seen = new Set();
  return raw.map(item => {
    const id = token(item.id, 'joint-entry');
    if (seen.has(id)) {
      throw new ContractError('联席名单中入口重复 ' + id, 'entries');
    }
    seen.add(id);
    if (typeof item.stamp !== 'string' || !/^[a-f0-9]{64}$/.test(item.stamp)) {
      throw new DecisionError('stale-evidence', '联席登记需要每个入口当前的证据指纹', {
        entry: id
      });
    }
    return { id, stamp: item.stamp };
  });
}

// 按 changeKey / 某入口的 deltaId / slot 定位共享变化组；
// 案卷里只有唯一一组共享变化时允许省略锚点。
export function resolveJointAnchor(pair, input) {
  const groups = sharedChangeGroups(pair);
  let group = null;
  const changeKey = input.changeKey ?? input.jointKey ?? input.key;
  if (changeKey) {
    group = groups.find(item => item.key === changeKey) ?? null;
  } else if (input.deltaId) {
    group = groups.find(item => item.members.some(member => member.deltaId === input.deltaId)) ?? null;
  } else if (input.slot) {
    const matches = groups.filter(item => item.slot === input.slot);
    if (matches.length > 1) {
      throw new DecisionError('joint-anchor-ambiguous', '同一槽位存在多组共享变化，请指定变化标识');
    }
    group = matches[0] ?? null;
  } else if (groups.length === 1) {
    group = groups[0];
  }
  if (!group) {
    throw new DecisionError(
      'joint-change-not-shared',
      '没有找到所选的双侧一致共享变化；只拥有同名件或单侧路径的入口不能搭用联席决定'
    );
  }
  return group;
}

// 登记前对全部参与入口做同一轮校验：指纹必须仍是当前证据、
// 必须确实是该共享变化的一致参与方、卡片证据不得有缺口。
// 任一不满足都在写入前抛出，由事务整体回滚，不留部分批准。
export function validateJointMembers(pair, group, members) {
  return members.map(member => {
    const card = requireCard(pair, member.id);
    checkStamp(card, member.stamp);
    const peer = group.members.find(item => item.entry === card.id);
    if (!peer) {
      throw new DecisionError(
        'joint-member-not-shared',
        '入口「' + card.title + '」未在双侧闭包中实际使用这份共享件的同一次变化，不能搭用联席决定',
        { entry: card.id, slot: group.slot, changeKey: group.key }
      );
    }
    if (card.faults.length) {
      throw new DecisionError('broken-evidence', '参与入口的关联实物存在缺口，不能联席批准', card.faults);
    }
    return { card, peer };
  });
}
