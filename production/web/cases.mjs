import { api, badge, button, bytes, copy, date, el, empty, facts, field, header, link, panel, stamp, table } from './dom.mjs';
import { entryInspection } from './inspect.mjs';
import { reviewPanel, batchPanel } from './review.mjs';
import { replayPanel } from './replay.mjs';
import { jointPanel } from './joint.mjs';

function scenarioSelect(name, scenarios, selected) {
  return el('select', { name }, scenarios.map(id =>
    el('option', { value: id, selected: id === selected }, copy[id])
  ));
}

export async function caseIndex(context) {
  const home = await context.read('home');
  const form = el('form', { className: 'create-case' },
    field('案卷名称', el('input', {
      name: 'name',
      required: true,
      maxlength: 120,
      placeholder: '例如 冬季展览发布复核'
    })),
    field('参照构建', scenarioSelect('reference', home.scenarios, 'identical')),
    field('候选构建', scenarioSelect('candidate', home.scenarios, 'revision')),
    el('button', { className: 'button primary', type: 'submit' }, '生成并比对')
  );
  form.addEventListener('submit', event => {
    event.preventDefault();
    context.perform(async () => {
      const data = Object.fromEntries(new FormData(form));
      const submit = form.querySelector('button');
      submit.disabled = true;
      try {
        const created = await api('cases', data);
        context.go('#cases/' + created.id);
      } finally {
        submit.disabled = false;
      }
    });
  });
  const rows = home.cases.map(spec => [
    link(spec.name, '#cases/' + spec.id),
    copy[spec.reference],
    copy[spec.candidate],
    date(spec.created)
  ]);
  return el('div', { className: 'flow' },
    header('取证案卷', '比对两次馆藏前端构建，从清单追到实际交付文件。'),
    panel('新建案卷', form),
    panel('已采集构建', rows.length
      ? table(['案卷', '参照', '候选', '创建时间'], rows)
      : empty('生成第一对构建后，案卷会出现在这里。'))
  );
}

function inventoryCard(title, side) {
  const { inventory, graph } = side;
  const extras = inventory.extras.map(file => [el('code', {}, file.path), bytes(file.size), stamp(file.sha256)]);
  const shared = graph.shared.map(row => [row.id, row.owners.join('、'), row.incoming.join('、') || '—']);
  return el('section', { className: 'inventory' },
    el('h3', {}, title),
    facts([
      ['文件', inventory.files],
      ['声明', inventory.declared],
      ['核对一致', inventory.good],
      ['缺失', inventory.absent],
      ['不符', inventory.mismatched],
      ['实测体积', bytes(inventory.bytes)],
      ['共用槽位', graph.shared.length],
      ['未引用槽位', graph.unused.length]
    ]),
    el('details', {}, el('summary', {}, '按类型展开'),
      table(['类型', '声明数', '实测'], inventory.byKind.map(group => [
        group.kind, group.count, bytes(group.bytes)
      ]))
    ),
    extras.length ? table(['未登记的路径', '体积', '摘要'], extras) : null,
    shared.length ? el('details', {}, el('summary', {}, '共用槽位'),
      table(['槽位', '使用入口', '直接上游'], shared)
    ) : null,
    graph.unused.length ? el('details', {}, el('summary', {}, '未引用槽位'),
      table(['槽位', '路径', '实物字节'], graph.unused.map(row => [row.id, row.path, bytes(row.size)]))
    ) : null
  );
}

function entryCards(audit, chosen) {
  return el('div', { className: 'entry-grid' }, audit.cards.map(card => {
    const status = audit.reviews.statuses.find(item => item.entry === card.id);
    const url = '#cases/' + audit.spec.id + '/' + card.id;
    return link(el('div', { className: 'entry-inner' },
      el('span', { className: 'entry-label' }, card.title),
      badge(status.state),
      el('small', {}, card.slots.length + ' 槽位 · ' + card.deltas.length + ' 差异 · ' + card.faults.length + ' 异常')
    ), url, {
      className: 'entry-tile',
      'aria-current': card.id === chosen ? 'true' : null
    });
  }));
}

export async function caseDesk(context) {
  const audit = await context.read('cases/' + context.id);
  const chosen = context.entry || audit.cards[0].id;
  const card = audit.cards.find(item => item.id === chosen);
  const status = audit.reviews.statuses.find(item => item.entry === chosen);
  const views = card ? await entryInspection(context, card) : empty('这个案卷没有该入口。');
  return el('div', { className: 'flow' },
    link('← 取证案卷', '#cases', { className: 'breadcrumb' }),
    header(audit.spec.name,
      copy[audit.spec.reference] + ' → ' + copy[audit.spec.candidate],
      button('重新采集', () => context.refresh())
    ),
    panel('双侧清点',
      el('div', { className: 'split' },
        inventoryCard('参照构建', audit.reference),
        inventoryCard('候选构建', audit.candidate)
      )
    ),
    replayPanel(context, audit),
    panel('入口证据', entryCards(audit, chosen)),
    views,
    card ? reviewPanel(context, card, status, audit.joints) : null,
    jointPanel(context, audit),
    batchPanel(context, audit)
  );
}
