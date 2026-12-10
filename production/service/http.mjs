import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { ContractError, relativeFile, mediaTypes, record } from '../evidence/contract.mjs';
import { DecisionError } from '../review/decisions.mjs';
import { packetDownload, packetInspection } from './packet-http.mjs';
import { currentPublication, openActiveEntry } from '../release/publication.mjs';

const web = new URL('../web/', import.meta.url);
const assets = new Set([
  'index.html', 'app.mjs', 'dom.mjs', 'cases.mjs', 'inspect.mjs',
  'review.mjs', 'joint.mjs', 'releases.mjs', 'packets.mjs', 'replay.mjs', 'theme.css'
]);
const contentTypes = {
  '.html': mediaTypes.page,
  '.mjs': mediaTypes.module,
  '.css': mediaTypes.style
};

function send(response, status, type, bytes, extra = {}) {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Length': bytes.length,
    'X-Content-Type-Options': 'nosniff',
    ...extra
  });
  response.end(bytes);
}

function json(response, status, result) {
  const bytes = Buffer.from(JSON.stringify(result));
  send(response, status, 'application/json; charset=utf-8', bytes);
}

async function input(request) {
  const parts = [];
  let size = 0;
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new ContractError('操作请求须使用 JSON');
  }
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 48 * 1024) {
      throw new ContractError('请求数据过大');
    }
    parts.push(chunk);
  }
  try {
    return record(JSON.parse(Buffer.concat(parts)), 'body');
  } catch {
    throw new ContractError('无法读取请求对象');
  }
}

function number(value, field, max = Number.MAX_SAFE_INTEGER, min = 1) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new ContractError('需要整数字段', field);
  }
  const parsed = Number(value);
  if (parsed < min || parsed > max) {
    throw new ContractError('数值超出范围', field);
  }
  return parsed;
}

function result(response, data) {
  if (data === null) {
    json(response, 404, { error: '记录不存在' });
  } else {
    json(response, 200, data);
  }
}

async function readApi(workspace, response, parts, query) {
  const [, group, id, operation, entry, slot] = parts;
  if (group === 'home' && parts.length === 2) {
    return result(response, await workspace.home());
  }
  if (group === 'current' && parts.length === 2) {
    return result(response, currentPublication(workspace.db));
  }
  if (group === 'issues') {
    if (parts.length === 2) {
      const limit = number(query.get('limit') ?? '16', 'limit', 64);
      const before = number(query.get('before') ?? String(Number.MAX_SAFE_INTEGER), 'before');
      return result(response, workspace.issues(limit, before));
    }
    const issue = number(id, 'issue');
    if (parts.length === 3) {
      return result(response, workspace.receipt(issue));
    }
    if (operation === 'packet' && parts.length === 4) {
      return packetDownload(workspace, response, issue, send, json);
    }
    if (operation === 'integrity' && parts.length === 4) {
      return result(response, workspace.verify(issue));
    }
    if (operation === 'compare' && parts.length === 5) {
      return result(response, workspace.difference(issue, number(entry, 'second')));
    }
  }
  if (group === 'cases' && id) {
    if (parts.length === 3) {
      return result(response, await workspace.inspect(id));
    }
    if ((operation === 'joints' || operation === 'joint' || operation.startsWith('joint-')) && parts.length === 4) {
      return result(response, await workspace.joints(id));
    }
    if (operation === 'replay' && parts.length === 4) {
      return result(response, await workspace.replay(id));
    }
    if (operation === 'graph' && parts.length === 5) {
      return result(response, await workspace.graph(id, entry));
    }
    if (operation === 'journal' && parts.length === 5) {
      return result(response, await workspace.journal(id, entry));
    }
    if (operation === 'slot' && parts.length === 6) {
      return result(response, await workspace.slot(id, entry, slot));
    }
    if (operation === 'bytes' && parts.length === 6) {
      const offset = number(query.get('offset') ?? '0', 'offset', 4 * 1024 * 1024, 0);
      const length = number(query.get('length') ?? '128', 'length', 1024);
      const side = query.get('side') ?? 'candidate';
      return result(response, await workspace.excerpt(id, entry, slot, side, offset, length));
    }
  }
  return json(response, 404, { error: '未知读取入口' });
}

async function writeApi(workspace, request, response, parts) {
  const [, group, id, operation] = parts;
  if (group !== 'cases') {
    return json(response, 404, { error: '未知操作入口' });
  }
  const data = await input(request);
  if (parts.length === 2) {
    return json(response, 201, await workspace.create(data));
  }
  if (parts.length === 4) {
    if (operation === 'decide') {
      return json(response, 201, await workspace.decide(id, data));
    }
    if (JOINT_OPERATIONS.has(operation) || operation.startsWith('joint')) {
      return json(response, 201, await workspace.jointDecide(id, data));
    }
    if (operation === 'preview') {
      return result(response, await workspace.preview(id, data));
    }
    if (operation === 'publish') {
      return json(response, 201, await workspace.publish(id, data));
    }
  }
  return json(response, 404, { error: '未知操作入口' });
}

const JOINT_OPERATIONS = new Set([
  'joint-decide', 'joint', 'joint-approve', 'joint-approval', 'joint-review',
  'decide-joint', 'approve-joint', 'joint-group-decide',
  'group-decide', 'group-approve', 'shared-decide', 'shared-approve'
]);

export function localServer(workspace) {
  return createServer(async (request, response) => {
    try {
      const origin = 'http://127.0.0.1:' + request.socket.localPort;
      if (request.headers.host !== new URL(origin).host ||
          (request.headers.origin && request.headers.origin !== origin)) {
        return json(response, 403, { error: '仅接受本机工作台操作' });
      }
      const url = new URL(request.url, origin);
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'api') {
        if (request.method === 'POST' && url.pathname === '/api/packet-inspection') {
          return result(response, await packetInspection(request));
        }
        if (request.method === 'GET') {
          return await readApi(workspace, response, parts, url.searchParams);
        }
        if (request.method === 'POST') {
          return await writeApi(workspace, request, response, parts);
        }
      } else if (request.method === 'GET') {
        if (parts[0] === 'current' && parts.length === 2) {
          const entry = openActiveEntry(workspace.db, parts[1]);
          if (!entry) {
            return json(response, 404, { error: '当前发行没有这个入口' });
          }
          return send(response, 302, mediaTypes.text, Buffer.alloc(0), { Location: entry.url });
        }
        if (parts[0] === 'issues' && parts.length >= 3) {
          const path = relativeFile(parts.slice(2).join('/'), 'issue.path');
          const file = workspace.asset(number(parts[1], 'issue'), path);
          if (!file) {
            return json(response, 404, { error: '发行中未封存此文件' });
          }
          return send(response, 200, mediaTypes[file.kind], file.bytes, {
            ETag: '"' + file.digest + '"'
          });
        }
        const name = parts.join('/') || 'index.html';
        if (assets.has(name)) {
          const bytes = await readFile(new URL(name, web));
          return send(response, 200, contentTypes[extname(name)], bytes);
        }
      }
      json(response, 404, { error: '找不到资源' });
    } catch (error) {
      if (error instanceof DecisionError) {
        const status = error.code.startsWith('unknown-') ? 404 : 409;
        json(response, status, { error: error.message, code: error.code, details: error.details });
      } else if (error instanceof ContractError || error instanceof SyntaxError) {
        json(response, 400, { error: error.message });
      } else {
        json(response, 500, { error: '本地证据读取失败', detail: error.message });
      }
    }
  });
}
