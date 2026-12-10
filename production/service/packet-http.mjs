import { ContractError } from '../evidence/contract.mjs';
import { buildPacket, examinePacket, packetLimit } from '../release/packet.mjs';

export function packetDownload(workspace, response, number, send, json) {
  const bytes = buildPacket(workspace.db, number);
  if (!bytes) {
    return json(response, 404, { error: '发行记录不存在' });
  }
  return send(response, 200, 'application/json; charset=utf-8', bytes, {
    'Content-Disposition': 'attachment; filename="manifest-parity-' + number + '.json"'
  });
}

export async function packetInspection(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new ContractError('请选择 JSON 交付包');
  }
  if (Number(request.headers['content-length']) > packetLimit) {
    throw new ContractError('交付包超出本机容量');
  }
  const chunks = [];
  let size = 0;
  for await (const bytes of request) {
    size += bytes.length;
    if (size > packetLimit) {
      throw new ContractError('交付包超出本机容量');
    }
    chunks.push(bytes);
  }
  let document;
  try {
    document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new ContractError('交付包需要有效的 UTF-8 JSON');
  }
  return examinePacket(document);
}
