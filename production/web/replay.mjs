import { badge, button, copy, el, empty, facts, panel, stamp, table } from './dom.mjs';

function rowDetail(value) {
  if (!value) {
    return '—';
  }
  if (value.sha256) {
    return el('div', { className: 'stack' },
      el('code', {}, value.path ?? value.id),
      stamp(value.sha256),
      el('small', {}, String(value.size) + ' B')
    );
  }
  return value.title + ' · ' + value.root;
}

function renderSide(result) {
  const rows = [
    ...result.entries.map(row => ({ ...row, group: '入口' })),
    ...result.assets.map(row => ({ ...row, group: '声明' })),
    ...result.files.map(row => ({ ...row, group: '实物' }))
  ];
  return el('section', { className: 'inventory' },
    el('h3', {}, result.side === 'reference' ? '参照构建重放' : '候选构建重放'),
    el('p', {}, copy[result.recipe] + ' · ', badge(result.exact ? 'ready' : 'broken')),
    facts([
      ['原清单指纹', stamp(result.original.definition)],
      ['重放清单指纹', stamp(result.replayed.definition)],
      ['原实物指纹', stamp(result.original.inventory)],
      ['重放实物指纹', stamp(result.replayed.inventory)],
      ['原文件数', result.original.paths],
      ['重放文件数', result.replayed.paths]
    ]),
    !result.collectionMatches ? el('p', {}, '资料集声明不一致') : null,
    rows.length ? table(['位置', '对象', '变化', '采集内容', '重放内容'], rows.map(row => [
      row.group, row.id, row.kind === 'changed' ? '有变化' : copy[row.kind],
      rowDetail(row.before), rowDetail(row.after)
    ])) : empty('清单事实和实物字节全部重现。')
  );
}

export function replayPanel(context, audit) {
  const output = el('div', { className: 'flow' });
  const replay = button('独立重建两侧', () => context.perform(async () => {
    const result = await context.read('cases/' + context.id + '/replay');
    const changed = result.pairId !== audit.pairId;
    output.replaceChildren(
      el('p', {}, result.exact ? '两侧均可重现' : '发现构建目录与重放结果不同'),
      changed ? el('p', { className: 'muted' }, '期间采集指纹已改变，可重新载入案卷。') : null,
      el('div', { className: 'split' }, result.sides.map(renderSide))
    );
  }));
  return panel('重现核对', replay, output);
}
