import { createHash } from 'node:crypto';

export class ContractError extends Error {
  constructor(message, field = '') {
    super(field ? field + ' · ' + message : message);
    this.name = 'ContractError';
    this.field = field;
  }
}

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function ordered(values) {
  return [...values].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

export function canonical(value) {
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }
  if (value !== null && typeof value === 'object') {
    const fields = ordered(Object.keys(value));
    return '{' + fields.map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function fingerprint(value) {
  return digest(Buffer.from(canonical(value)));
}

export function record(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ContractError('需要对象', field);
  }
  return value;
}

export function token(value, field) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(value)) {
    throw new ContractError('标识应使用小写字母、数字和短横线', field);
  }
  return value;
}

export function relativeFile(value, field) {
  if (typeof value !== 'string' || value.length > 200) {
    throw new ContractError('无效的产物文件名', field);
  }
  const parts = value.split('/');
  if (parts.some(part => !/^[a-z0-9][a-z0-9_.-]*$/.test(part) || part.endsWith('.'))) {
    throw new ContractError('文件名应为小写相对路径', field);
  }
  return value;
}

export function list(value, field, limit = 512) {
  if (!Array.isArray(value) || value.length > limit) {
    throw new ContractError('清单列表无效或过大', field);
  }
  return value;
}

export function uniqueTokens(input, field) {
  const seen = new Set();
  for (const item of list(input, field)) {
    const id = token(item, field);
    if (seen.has(id)) {
      throw new ContractError('重复标识 ' + id, field);
    }
    seen.add(id);
  }
  return ordered(seen);
}

export function label(value, field, maximum = 120) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum) {
    throw new ContractError('文字长度须在 1 至 ' + maximum + ' 之间', field);
  }
  return value.trim();
}

export function normalizeManifest(raw) {
  record(raw, 'manifest');
  if (raw.format !== 1) {
    throw new ContractError('不支持的清单版本', 'format');
  }
  const collection = token(raw.collection, 'collection');
  const assets = new Map();
  const paths = new Map();
  for (const item of list(raw.assets, 'assets')) {
    record(item, 'asset');
    const id = token(item.id, 'asset.id');
    const path = relativeFile(item.path, id);
    if (assets.has(id) || paths.has(path)) {
      throw new ContractError('同一槽位或路径被声明多次', id);
    }
    if (typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) {
      throw new ContractError('需要 SHA-256 摘要', id);
    }
    if (!Number.isSafeInteger(item.size) || item.size < 0) {
      throw new ContractError('长度应为非负整数字节数', id);
    }
    if (typeof item.kind !== 'string' || !Object.hasOwn(mediaTypes, item.kind)) {
      throw new ContractError('不支持的产物类型', id);
    }
    const asset = {
      id,
      path,
      sha256: item.sha256,
      size: item.size,
      kind: item.kind,
      refs: uniqueTokens(item.refs, id + '.refs')
    };
    assets.set(id, asset);
    paths.set(path, id);
  }
  const entries = new Map();
  for (const item of list(raw.entries, 'entries', 64)) {
    record(item, 'entry');
    const id = token(item.id, 'entry.id');
    if (entries.has(id)) {
      throw new ContractError('入口名称重复', id);
    }
    entries.set(id, {
      id,
      title: label(item.title, id),
      root: token(item.root, id + '.root')
    });
  }
  if (!entries.size) {
    throw new ContractError('至少需要一个入口', 'entries');
  }
  return { collection, assets, entries, paths };
}

export const mediaTypes = Object.freeze({
  page: 'text/html; charset=utf-8',
  data: 'application/json',
  style: 'text/css; charset=utf-8',
  module: 'text/javascript; charset=utf-8',
  text: 'text/plain; charset=utf-8'
});
