export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) {
      continue;
    }
    if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2), value);
    } else if (key === 'className') {
      node.className = value;
    } else if (key === 'value') {
      node.value = value;
    } else {
      node.setAttribute(key, value === true ? '' : value);
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined) {
      node.append(child);
    }
  }
  return node;
}

export const copy = {
  identical: '原样重建',
  revision: '图集修订',
  legend: '共享图例修订',
  missing: '缺少图集资料',
  mispacked: '案头资料错装',
  extra: '交付目录残留',
  ready: '一致',
  broken: '证据不全',
  approved: '已批准',
  review: '待复核',
  withdrawn: '已撤回',
  'file-missing': '文件缺失',
  'size-mismatch': '长度不符',
  'digest-mismatch': '摘要不符',
  'loose-file': '清单外文件',
  'entry-absent': '缺少入口',
  'invalid-root': '无效页面',
  'undeclared-reference': '未声明依赖',
  'collection-mismatch': '资料集不同',
  'stale-evidence': '证据已变化',
  'needs-review': '缺少批准',
  'earlier-evidence': '先前证据',
  superseded: '已有后续决定',
  current: '当前决定',
  added: '新增',
  removed: '移除',
  content: '内容改变',
  membership: '使用入口改变'
};

export function bytes(size) {
  if (size === null || size === undefined) {
    return '—';
  }
  return new Intl.NumberFormat('zh-CN').format(size) + ' B';
}

export function stamp(value) {
  if (!value) {
    return el('span', { className: 'muted' }, '—');
  }
  return el('code', { title: value }, value.slice(0, 12));
}

export function date(value) {
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'medium'
  }).format(new Date(value));
}

export function badge(state) {
  return el('span', { className: 'badge badge-' + state }, copy[state] ?? state);
}

export function button(caption, run, options = {}) {
  const control = el('button', {
    type: 'button',
    className: options.primary ? 'button primary' : 'button',
    disabled: options.disabled,
    onclick: async () => {
      control.disabled = true;
      try {
        await run();
      } finally {
        control.disabled = Boolean(options.disabled);
      }
    }
  }, caption);
  return control;
}

export function field(title, control, hint) {
  return el('label', { className: 'field' },
    el('span', {}, title),
    control,
    hint ? el('small', {}, hint) : null
  );
}

export function panel(title, ...body) {
  return el('section', { className: 'panel' }, el('h2', {}, title), body);
}

export function empty(message) {
  return el('p', { className: 'empty' }, message);
}

export function header(title, subtitle, actions = []) {
  return el('div', { className: 'page-head' },
    el('div', {},
      el('h1', {}, title),
      subtitle ? el('p', {}, subtitle) : null
    ),
    el('div', { className: 'actions' }, actions)
  );
}

export function table(headers, rows, caption = '') {
  const head = headers.map(title => el('th', { scope: 'col' }, title));
  const body = rows.map(row => el('tr', {}, row.map(value => el('td', {}, value ?? '—'))));
  return el('div', { className: 'table-scroll', tabindex: '0', 'aria-label': caption || headers.join('、') },
    el('table', {},
      caption ? el('caption', {}, caption) : null,
      el('thead', {}, el('tr', {}, head)),
      el('tbody', {}, body)
    )
  );
}

export function facts(rows) {
  return el('dl', { className: 'facts' },
    rows.map(([key, value]) => el('div', {}, el('dt', {}, key), el('dd', {}, value ?? '—')))
  );
}

export function link(label, hash, attrs = {}) {
  return el('a', { href: hash, ...attrs }, label);
}

export function notice(message, error = false) {
  const target = document.querySelector('#notice');
  target.hidden = !message;
  target.dataset.type = error ? 'error' : 'info';
  target.textContent = message;
}

export class ApiError extends Error {
  constructor(body, status) {
    super(body.error ?? '请求失败');
    this.status = status;
    this.code = body.code;
    this.details = body.details;
  }
}

export async function api(endpoint, payload, signal) {
  const options = { signal };
  if (payload !== undefined) {
    Object.assign(options, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }
  const response = await fetch('/api/' + endpoint, options);
  const body = await response.json();
  if (!response.ok) {
    throw new ApiError(body, response.status);
  }
  return body;
}

export function errorMessage(error) {
  const details = Array.isArray(error.details) ? error.details : [];
  const reasons = [...new Set(details.map(item => copy[item.reason] ?? item.reason).filter(Boolean))];
  return [error.message, ...reasons].join(' · ');
}
