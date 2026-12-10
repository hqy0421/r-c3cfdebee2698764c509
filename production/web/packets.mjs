import { ApiError, badge, bytes, date, el, field, link, panel, stamp, table } from './dom.mjs';

const problemText = {
  'packet-checksum': '包目录摘要不符',
  'object-shape': '对象缺少摘要或内容',
  'duplicate-object': '对象重复出现',
  'object-too-large': '对象超过本地容量',
  'object-content': '对象内容与摘要不符',
  'duplicate-path': '路径重复出现',
  'path-owner-list': '使用入口清单不完整',
  'missing-object': '路径缺少对应实物',
  'unverified-object': '路径的字节证据不完整',
  'path-kind': '路径类型无法识别',
  'unclaimed-object': '对象未被任何路径采用',
  'duplicate-entry': '入口重复出现',
  'duplicate-entry-path': '入口路径重复出现',
  'root-not-page': '入口缺少有效页面',
  'entry-path-unlisted': '入口记录的路径未登记此入口',
  'empty-receipt': '交付回执没有入口',
  'path-owner-unlisted': '路径记录的入口未登记此路径'
};

function inspectionSummary(result) {
  const entries = result.entries.map(row => [
    row.title,
    el('code', {}, row.page),
    row.paths,
    bytes(row.bytes)
  ]);
  const faults = result.faults.map(row => [
    problemText[row.code],
    row.entry,
    row.path,
    row.digest ? stamp(row.digest) : '—'
  ]);
  return [
    el('p', { className: 'toolbar' },
      badge(result.complete ? 'ready' : 'broken'),
      '发行 #' + result.issue + ' · ' + date(result.recorded)
    ),
    el('p', {}, result.objects + ' 对象 · ' + result.paths + ' 路径 · ' + bytes(result.distinctBytes)),
    table(['入口', '根页面', '路径数', '入口体积'], entries),
    faults.length ? table(['证据问题', '入口', '路径', '对象摘要'], faults) : null
  ];
}

export function packetInspector(context) {
  const output = el('div', { className: 'flow' });
  const picker = el('input', { type: 'file', name: 'packet', accept: '.json,application/json', required: true });
  const submit = el('button', { className: 'button primary', type: 'submit' }, '核对交付包');
  const form = el('form', { className: 'toolbar' }, field('本地交付包', picker), submit);
  picker.addEventListener('change', () => output.replaceChildren());
  form.addEventListener('submit', event => {
    event.preventDefault();
    context.perform(async () => {
      const packet = picker.files[0];
      if (!packet) {
        return;
      }
      submit.disabled = true;
      try {
        const response = await fetch('/api/packet-inspection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: packet
        });
        const result = await response.json();
        if (!response.ok) {
          throw new ApiError(result, response.status);
        }
        if (picker.files[0] === packet) {
          output.replaceChildren(...inspectionSummary(result).filter(Boolean));
        }
      } finally {
        submit.disabled = false;
      }
    });
  });
  return panel('核对离线交付包', form, output);
}

export function packetDownloadLink(issue) {
  return link('下载交付包', '/api/issues/' + issue.number + '/packet', {
    download: 'manifest-parity-' + issue.number + '.json'
  });
}
