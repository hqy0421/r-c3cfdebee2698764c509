import { api, badge, button, bytes, copy, date, el, empty, field, notice, panel, stamp, table } from './dom.mjs';

function deltaFact(value) {
  if (!value) {
    return '—';
  }
  if (value.path) {
    return el('div', { className: 'stack' },
      el('code', {}, value.path),
      el('span', {}, stamp(value.observed?.sha256)),
      el('small', {}, bytes(value.observed?.size))
    );
  }
  return value.title + ' · ' + value.root;
}

export function reviewPanel(context, card, status, joints) {
  const dialog = el('dialog', {});
  const history = el('div', { className: 'flow' });
  const jointDeltaIds = new Set((joints?.groups ?? []).flatMap(group =>
    group.members.filter(member => member.entry === card.id).map(member => member.deltaId)
  ));
  function openDecision(delta, accepted) {
    const action = accepted ? 'withdraw' : 'approve';
    const form = el('form', { className: 'flow' },
      el('h2', {}, (accepted ? '撤回批准 · ' : '批准差异 · ') + delta.slot),
      field('复核人', el('input', { name: 'reviewer', maxlength: 64, required: true })),
      field('说明', el('textarea', { name: 'note', maxlength: 360, required: true, rows: 3 })),
      el('div', { className: 'actions' },
        button('返回', () => dialog.close()),
        el('button', { className: 'button primary', type: 'submit' }, '保存决定')
      )
    );
    form.addEventListener('submit', event => {
      event.preventDefault();
      context.perform(async () => {
        const submit = form.querySelector('[type=submit]');
        submit.disabled = true;
        try {
          await api('cases/' + context.id + '/decide', {
            ...Object.fromEntries(new FormData(form)),
            entry: card.id,
            stamp: card.stamp,
            deltaId: delta.id,
            action
          });
          dialog.close();
          await context.refresh();
          notice(accepted ? '批准已撤回' : '差异已批准');
        } finally {
          submit.disabled = false;
        }
      });
    });
    dialog.replaceChildren(form);
    dialog.showModal();
  }
  const rows = card.deltas.map(delta => {
    const item = status.changes.find(change => change.deltaId === delta.id);
    const decisionCell = [
      item.decision ? badge(item.decision.state) : badge('review'),
      jointDeltaIds.has(delta.id)
        ? el('small', { className: 'joint-tag' }, item.decision?.jointId
          ? '联席 #' + item.decision.jointId
          : '共享件 · 可联席'
        )
        : null
    ];
    return [
      delta.slot,
      delta.titles.join('、'),
      deltaFact(delta.from),
      deltaFact(delta.to),
      decisionCell,
      button(item.accepted ? '撤回' : '批准', () => openDecision(delta, item.accepted), {
        disabled: !item.accepted && Boolean(card.faults.length)
      })
    ];
  });
  const jointJump = jointDeltaIds.size
    ? button('前往联席批准这组共享变化', () => {
      document.querySelector('[data-joint-panel]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    })
    : null;
  const showHistory = button('读取复核历史', () => context.perform(async () => {
    const rows = await context.read('cases/' + context.id + '/journal/' + card.id);
    history.replaceChildren(rows.length ? table(
      ['记录', '槽位', '决定', '适用性', '复核人', '说明', '时间'],
      rows.map(row => [
        row.sequence, row.slot, badge(row.state), copy[row.relevance],
        row.reviewer, row.note, date(row.recorded)
      ])
    ) : empty('还没有复核决定。'));
  }));
  return panel('差异复核',
    rows.length ? table(['槽位', '变化', '参照', '候选', '决定', '操作'], rows) : empty('无需批准内容变更。'),
    jointJump,
    showHistory,
    history,
    dialog
  );
}

function previewTable(plan) {
  if (!plan.eligible) {
    return table(['入口', '阻断原因', '关联证据'], plan.holds.map(row => [
      row.entry,
      copy[row.reason] ?? row.reason,
      row.detail?.path ?? row.detail?.slot ?? row.slot
    ]));
  }
  return el('div', { className: 'flow' },
    el('p', {}, plan.entries.length + ' 个入口 · ' + plan.files.length + ' 个路径 · ' + bytes(plan.totalBytes)),
    table(['交付路径', '摘要', '体积', '使用入口'], plan.files.map(file => [
      el('code', {}, file.path), stamp(file.digest), bytes(file.size), file.owners.join('、')
    ]))
  );
}

export function batchPanel(context, audit) {
  const view = el('div', { className: 'flow', 'data-plan': '' });
  const operator = el('input', { name: 'operator', maxlength: 64, required: true });
  const choices = el('fieldset', {},
    el('legend', {}, '本批入口'),
    audit.cards.map(card => el('label', { className: 'choice' },
      el('input', { type: 'checkbox', value: card.id }),
      el('span', {}, card.title)
    ))
  );
  let selectionVersion = 0;
  choices.addEventListener('change', () => {
    selectionVersion += 1;
    view.replaceChildren();
  });
  function selection() {
    const entries = [...choices.querySelectorAll(':checked')].map(control => control.value);
    const stamps = Object.fromEntries(audit.cards.filter(card => entries.includes(card.id)).map(card => [card.id, card.stamp]));
    return { entries, stamps };
  }
  async function preview() {
    const input = selection();
    const version = selectionVersion;
    const plan = await api('cases/' + context.id + '/preview', input);
    if (version !== selectionVersion) {
      return;
    }
    const publish = plan.eligible ? button('确认发行', () => context.perform(async () => {
      if (!operator.reportValidity()) {
        return;
      }
      const result = await api('cases/' + context.id + '/publish', {
        ...input,
        previous: plan.previous,
        operator: operator.value
      });
      context.go('#issues/' + result.number);
    }), { primary: true }) : null;
    view.replaceChildren(
      el('h3', {}, plan.eligible ? '可以发行' : '批次阻断'),
      previewTable(plan),
      publish
    );
  }
  return panel('发行批次',
    choices,
    field('操作人', operator),
    el('div', { className: 'actions' },
      button('核对准入', () => context.perform(preview), { primary: true })
    ),
    view
  );
}
