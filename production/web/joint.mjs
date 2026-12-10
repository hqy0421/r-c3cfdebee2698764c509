import { api, badge, bytes, date, el, empty, field, notice, panel, stamp, table } from './dom.mjs';

function memberLine(member) {
  const state = member.review?.state ?? 'review';
  return el('span', { className: 'joint-member-line' },
    el('strong', {}, member.title),
    el('code', { className: 'muted' }, member.entry),
    badge(state),
    member.review?.jointId ? el('small', { className: 'joint-tag' }, '联席 #' + member.review.jointId) : null
  );
}

function registrationTable(registrations) {
  if (!registrations.length) {
    return empty('还没有联席登记。对共享变化完成一次登记后，整组受益入口会同时获准。');
  }
  const rows = [...registrations].reverse().map(row => [
    el('code', {}, '#' + row.sequence),
    row.anchor.slot,
    row.members.map(member => member.entry + (member.reviewSequence ? '（决定 #' + member.reviewSequence + '）' : '')).join('、'),
    badge(row.state),
    row.reviewer,
    row.note,
    date(row.recorded)
  ]);
  return table(['联席登记', '共享槽位', '受益入口', '状态', '复核人', '说明', '时间'], rows);
}

function groupCard(context, group) {
  const checks = group.members.map(member => {
    const control = el('input', {
      type: 'checkbox',
      name: 'joint-entry',
      value: member.entry,
      checked: true,
      'aria-label': '联席参与入口 ' + member.entry
    });
    return el('label', { className: 'choice joint-choice' }, control, memberLine(member));
  });
  const reviewer = el('input', { name: 'joint-reviewer', maxlength: 64, required: true, placeholder: '本地复核员' });
  const note = el('textarea', {
    name: 'joint-note',
    maxlength: 360,
    required: true,
    rows: 2,
    placeholder: '说明双侧字节核对与共同批准的依据'
  });

  async function submit(action) {
    const selected = [...form.querySelectorAll('input[name=joint-entry]:checked')].map(control => control.value);
    if (!selected.length) {
      notice('请至少勾选一个实际使用该共享件的入口', true);
      return;
    }
    if (!reviewer.value.trim() || !note.value.trim()) {
      reviewer.reportValidity();
      note.reportValidity();
      return;
    }
    const stamps = Object.fromEntries(
      group.members.filter(member => selected.includes(member.entry)).map(member => [member.entry, member.stamp])
    );
    const result = await context.perform(() => api('cases/' + context.id + '/joint-decide', {
      changeKey: group.key,
      slot: group.slot,
      entries: selected,
      stamps,
      reviewer: reviewer.value,
      note: note.value,
      action
    }));
    if (result) {
      await context.refresh();
      notice(action === 'approve'
        ? '联席登记 #' + result.sequence + ' 已保存，' + selected.length + ' 个受益入口获准'
        : '联席登记 #' + result.sequence + ' 已撤回，相关入口恢复待复核');
    }
  }

  const form = el('form', { className: 'flow joint-form' },
    el('h3', {}, '共享变化 · ' + group.slot),
    el('p', { className: 'toolbar joint-evidence' },
      el('code', {}, group.path),
      stamp(group.before?.sha256),
      el('span', { 'aria-hidden': 'true' }, '→'),
      stamp(group.after?.sha256),
      el('small', { className: 'muted' }, bytes(group.before?.size) + ' → ' + bytes(group.after?.size) + ' B')
    ),
    el('fieldset', { className: 'joint-members' },
      el('legend', {}, '共同批准的入口（须全部实际使用这份共享件且双侧对应一致）'),
      checks
    ),
    field('复核人', reviewer),
    field('联席说明', note),
    el('div', { className: 'actions' },
      el('button', { className: 'button primary', type: 'submit' }, '一次登记 · 联席批准'),
      el('button', {
        className: 'button',
        type: 'button',
        onclick: () => submit('withdraw')
      }, '撤回该组联席登记')
    )
  );
  form.addEventListener('submit', event => {
    event.preventDefault();
    submit('approve');
  });
  return el('section', { className: 'joint-group', 'data-joint-group': group.key }, form);
}

export function jointPanel(context, audit) {
  const joints = audit.joints ?? { groups: [], registrations: [] };
  const rules = el('p', { className: 'muted joint-rules' },
    '同一图例等共享槽位在两个及以上入口的双侧闭包中发生同一次变化时，勾选真正使用该共享件的入口即可一次登记共同批准；' +
    '只拥有同名件或仅单侧路径的入口不能搭用决定；任一参与入口的证据在登记前变化都会整组拒绝、不留部分批准；' +
    '登记后才新引用该共享件的入口仍须自行复核。联席批准只让勾选的受益入口获准。'
  );
  const groups = joints.groups.length
    ? joints.groups.map(group => groupCard(context, group))
    : [empty('当前没有可联席登记的共享变化：需要同一槽位在至少两个入口的参照与候选两侧都出现一致的内容对应。')];
  const view = panel('联席批准 · 共享图例',
    rules,
    ...groups,
    el('h3', {}, '联席登记记录'),
    registrationTable(joints.registrations)
  );
  view.setAttribute('data-joint-panel', '');
  return view;
}
