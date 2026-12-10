import { badge, button, bytes, el, empty, facts, panel, stamp, table } from './dom.mjs';

function chain(value) {
  return value?.join(' → ') ?? '—';
}

function faultTable(card) {
  return card.faults.length ? table(
    ['证据侧', '现象', '槽位', '路径', '引用链'],
    card.faults.map(item => [
      item.side === 'reference' ? '参照' : item.side === 'candidate' ? '候选' : '两侧',
      item.title,
      item.slot,
      item.path ? el('code', {}, item.path) : null,
      chain(item.route)
    ])
  ) : empty('所需槽位的声明、引用和磁盘实物均可核对。');
}

function sideFacts(title, side) {
  if (!side) {
    return el('section', {}, el('h3', {}, title), empty('本侧没有该槽位。'));
  }
  const fact = side.fact;
  return el('section', { className: 'slot-side' },
    el('h3', {}, title),
    facts([
      ['路径', fact ? el('code', {}, fact.path) : null],
      ['类型', fact?.kind],
      ['声明摘要', stamp(fact?.declared.sha256)],
      ['实测摘要', stamp(fact?.observed?.sha256)],
      ['声明体积', bytes(fact?.declared.size)],
      ['实测体积', bytes(fact?.observed?.size)],
      ['入口链', chain(side.route?.chain)],
      ['引用方', side.parents.join('、') || '—'],
      ['使用入口', side.owners.join('、') || '—']
    ])
  );
}

function renderContents(contents) {
  const block = contents.overlap;
  const detail = block ? facts([
    ['共同前缀', bytes(block.prefix)],
    ['共同后缀', bytes(block.suffix)],
    ['参照差异区间', block.before.join(' 至 ')],
    ['候选差异区间', block.after.join(' 至 ')]
  ]) : empty('双侧实物都存在时可对照字节区间。');
  const rows = contents.lines?.filter(line => line.kind !== 'equal') ?? [];
  const matches = contents.matches.map(row => [
    row.side === 'reference' ? '参照' : '候选', row.slot, el('code', {}, row.path)
  ]);
  return el('div', { className: 'flow' },
    detail,
    rows.length ? table(['参照行', '候选行', '文字'], rows.map(line => [
      line.original, line.revised, el('code', { className: 'literal ' + line.kind }, line.text)
    ])) : null,
    matches.length ? table(['同内容侧', '其他槽位', '路径'], matches) : null
  );
}

function byteReader(context, card, slot) {
  const page = el('div', { className: 'flow' });
  const side = el('select', { 'aria-label': '字节证据侧' },
    el('option', { value: 'candidate' }, '候选'),
    el('option', { value: 'reference' }, '参照')
  );
  const offset = el('input', {
    type: 'number', value: '0', min: '0', max: String(4 * 1024 * 1024),
    step: '1', 'aria-label': '字节起点'
  });
  async function renderBytes() {
    if (!offset.reportValidity()) {
      return;
    }
    const query = new URLSearchParams({ side: side.value, offset: offset.value || '0', length: '128' });
    const data = await context.read('cases/' + context.id + '/bytes/' + card.id + '/' + slot + '?' + query);
    page.replaceChildren(
      el('p', { className: 'muted' }, data.path + ' · ' + data.start + '–' + data.stop + ' / ' + data.size + ' B'),
      data.lines.length ? table(['偏移', '十六进制', 'ASCII'], data.lines.map(line => [
        line.offset,
        el('code', {}, line.hex),
        el('code', {}, line.text)
      ])) : empty('此处没有后续字节。'),
      data.more ? button('下一段', () => context.perform(async () => {
        offset.value = String(data.stop);
        await renderBytes();
      })) : null
    );
  }
  return el('details', {},
    el('summary', {}, '读取实物字节'),
    el('div', { className: 'toolbar' }, side, offset, button('读取', () => context.perform(renderBytes))),
    page
  );
}

async function loadSlot(context, card, slot, container, current) {
  container.replaceChildren(empty('正在核对槽位 ' + slot + '…'));
  const data = await context.read('cases/' + context.id + '/slot/' + card.id + '/' + slot);
  if (current() !== slot) {
    return;
  }
  container.replaceChildren(
    el('h3', {}, data.slot),
    el('div', { className: 'split' },
      sideFacts('参照实物', data.reference), sideFacts('候选实物', data.candidate)),
    renderContents(data.contents),
    byteReader(context, card, slot)
  );
}

export async function entryInspection(context, card) {
  const graph = await context.read('cases/' + context.id + '/graph/' + card.id);
  const slotPane = el('section', { className: 'slot-detail' },
    empty('选择一个槽位，展开两侧声明、实物和字节对照。'));
  let selected = '';
  const rows = graph.rows.map(row => [
    button(row.slot, () => context.perform(async () => {
      selected = row.slot;
      await loadSlot(context, card, row.slot, slotPane, () => selected);
    })),
    row.path ? el('code', {}, row.path) : null,
    badge(row.status === 'same' ? 'ready' : row.status === 'changed' ? 'review' : 'broken'),
    chain(row.before),
    chain(row.after),
    row.owners.join('、') || '—'
  ]);
  return panel(card.title,
    facts([
      ['参照指纹', stamp(card.before)],
      ['候选指纹', stamp(card.after)],
      ['证据指纹', stamp(card.stamp)],
      ['候选根', card.root]
    ]),
    faultTable(card),
    el('h3', {}, '依赖闭包'),
    rows.length ? table(['槽位', '交付路径', '状态', '参照链', '候选链', '候选入口'], rows) : empty('没有可展开的槽位。'),
    slotPane
  );
}
