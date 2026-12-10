import { badge, button, bytes, copy, date, el, empty, facts, field, header, link, panel, stamp, table } from './dom.mjs';
import { packetInspector, packetDownloadLink } from './packets.mjs';

function issueRows(rows) {
  return rows.map(row => [
    link('#' + row.number, '#issues/' + row.number),
    row.active ? '活动' : '历史',
    row.entries.join('、'),
    row.files,
    bytes(row.totalBytes),
    row.operator,
    date(row.recorded)
  ]);
}

export async function issueIndex(context) {
  const [rows, current] = await Promise.all([context.read('issues'), context.read('current')]);
  const list = el('div', { className: 'flow' });
  function draw(current, more) {
    const next = current.at(-1)?.number;
    const controls = button('查看更早发行', () => context.perform(async () => {
      const older = await context.read('issues?before=' + next);
      draw([...current, ...older], older.length === 16);
    }));
    list.replaceChildren(current.length ? table(
      ['发行号', '状态', '入口', '路径', '体积', '操作人', '时间'],
      issueRows(current)
    ) : empty('准入成功后可查发行档案。'),
    more ? controls : null);
  }
  draw(rows, rows.length === 16);
  return el('div', { className: 'flow' },
    header('发行档案', '从封存清单打开发布页，或复核保存的字节。'),
    panel('活动发布入口', current.entries.length ? table(
      ['入口', '交付文件', '固定发布地址', '本次快照'],
      current.entries.map(item => [
        item.title, item.dependencies, link(item.address, item.address), link(item.snapshot, item.snapshot)
      ])
    ) : empty('当前没有可打开的发布页。')),
    panel('发行记录', list),
    packetInspector(context)
  );
}

function integrityPanel(context, issue) {
  const output = el('div', { className: 'flow' });
  return panel('实物复验',
    button('校验封存摘要', () => context.perform(async () => {
      const result = await context.read('issues/' + issue.number + '/integrity');
      output.replaceChildren(
        facts([
          ['结果', result.complete ? '封存完整' : '发现异常'],
          ['对象数', result.checkedObjects],
          ['路径数', result.paths],
          ['读取体积', bytes(result.checkedBytes)]
        ]),
        table(['入口', '完整性', '异常路径'], result.entries.map(row => [
          row.id, badge(row.complete ? 'ready' : 'broken'), row.missingOrChanged.join('、') || '—'
        ])),
        result.faults.length ? table(['路径', '期望摘要', '实测摘要'], result.faults.map(row => [
          row.path, stamp(row.expected.digest), stamp(row.observed?.digest)
        ])) : null
      );
    })),
    output
  );
}

function comparePanel(context, issue) {
  const target = el('input', { type: 'number', min: '1', step: '1', value: issue.previous });
  const box = el('div', { className: 'flow' });
  return panel('与另一发行比对',
    el('div', { className: 'toolbar' },
      field('参照发行号', target),
      button('比对路径', () => context.perform(async () => {
        if (!target.value || !target.reportValidity()) {
          return;
        }
        const data = await context.read('issues/' + target.value + '/compare/' + issue.number);
        box.replaceChildren(data.rows.length ? table(
          ['路径', '变化', '参照摘要', '本次摘要', '参照入口', '本次入口'],
          data.rows.map(row => [
            row.path, copy[row.reason], stamp(row.before?.digest), stamp(row.after?.digest),
            row.before?.owners.join('、'), row.after?.owners.join('、')
          ])
        ) : empty('这两次发行的路径、内容及入口一致。'));
      }))
    ),
    box
  );
}

function fileList(issue) {
  const owner = el('select', { 'aria-label': '筛选入口' },
    el('option', { value: '' }, '所有入口'),
    issue.entries.map(entry => el('option', { value: entry.id }, entry.title))
  );
  const query = el('input', { type: 'search', placeholder: '按路径检索', 'aria-label': '按路径检索' });
  const output = el('div', { className: 'flow' });
  function filter() {
    const pattern = query.value.trim().toLowerCase();
    const rows = issue.files.filter(file => file.path.includes(pattern) &&
      (!owner.value || file.owners.includes(owner.value)));
    output.replaceChildren(rows.length ? table(['路径', '槽位', '摘要', '体积', '使用入口'], rows.map(file => [
      el('code', {}, file.path), file.slot, stamp(file.digest), bytes(file.size), file.owners.join('、')
    ])) : empty('没有匹配的封存文件。'));
  }
  query.addEventListener('input', filter);
  owner.addEventListener('change', filter);
  filter();
  return panel('封存清单', el('div', { className: 'toolbar' }, query, owner), output);
}

export async function issueDesk(context) {
  const issue = await context.read('issues/' + context.id);
  const entries = issue.entries.map(entry => [
    entry.title,
    badge(entry.state),
    entry.objectCount,
    bytes(entry.privateBytes),
    bytes(entry.sharedBytes),
    link('打开发布页', entry.url, { target: '_blank', rel: 'noopener' })
  ]);
  return el('div', { className: 'flow' },
    link('← 发行档案', '#issues', { className: 'breadcrumb' }),
    header('发行 #' + issue.number, (issue.active ? '活动发行' : '历史发行') + ' · ' + date(issue.recorded),
      packetDownloadLink(issue)),
    panel('交付回执',
      facts([
        ['操作人', issue.operator],
        ['比对指纹', stamp(issue.pairId)],
        ['总路径', issue.files.length],
        ['总体积', bytes(issue.totalBytes)],
        ['前一发行', issue.previous ? link('#' + issue.previous, '#issues/' + issue.previous) : '—']
      ]),
      table(['入口', '准入状态', '对象', '独占体积', '共享体积', '发布页'], entries)
    ),
    fileList(issue),
    panel('放行所用决定', issue.decisions.length ? table(
      ['记录', '入口', '槽位', '复核人', '批准说明', '时间'],
      issue.decisions.map(row => [
        [
          el('code', {}, String(row.sequence)),
          row.jointId ? el('span', { className: 'badge badge-approved joint-tag' }, '联席 #' + row.jointId) : null
        ],
        row.entry, row.slot, row.reviewer, row.note,
        row.missing ? '记录缺失' : date(row.recorded)
      ])
    ) : empty('该批次的证据一致，无需例外批准。')),
    integrityPanel(context, issue),
    comparePanel(context, issue)
  );
}
