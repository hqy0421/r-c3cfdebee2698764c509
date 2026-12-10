import { digest, canonical, fingerprint, relativeFile, token, label, record, list, mediaTypes, ordered } from '../evidence/contract.mjs';
import { readIssue } from './archive.mjs';
import { DecisionError } from '../review/decisions.mjs';

const hashPattern = /^[a-f0-9]{64}$/;
const objectLimit = 4 * 1024 * 1024;
export const packetLimit = 46 * 1024 * 1024;

export function buildPacket(db, number) {
  const issue = readIssue(db, number);
  if (!issue) {
    return null;
  }
  const read = db.prepare('SELECT bytes FROM objects WHERE digest=?');
  const digests = ordered(new Set(issue.files.map(file => file.digest)));
  const objects = [];
  for (const id of digests) {
    const stored = read.get(id);
    if (!stored || digest(stored.bytes) !== id) {
      throw new DecisionError('archive-incomplete', '有异常实物，无法生成交付包', { digest: id });
    }
    const bytes = Buffer.from(stored.bytes);
    objects.push({ digest: id, payload: bytes.toString('base64') });
  }
  const receipt = {
    issue: number,
    pairId: issue.pairId,
    recorded: issue.recorded,
    files: issue.files,
    entries: issue.entries.map(({ id, page, title, files }) => ({ id, page, title, files }))
  };
  const document = { format: 1, receipt, objects };
  const packet = { ...document, checksum: fingerprint(document) };
  const audit = examinePacket(packet);
  if (!audit.complete) {
    throw new DecisionError('archive-incomplete', '封存清单无法证实这个交付包', audit.faults);
  }
  const result = Buffer.from(canonical(packet) + '\n');
  if (result.length > packetLimit) {
    throw new DecisionError('packet-too-large', '交付包超过本地交换容量');
  }
  return result;
}

function isDigest(value) {
  return typeof value === 'string' && hashPattern.test(value);
}

function scanObjects(input, faults) {
  const objects = new Map();
  let amount = 0;
  for (const item of list(input, 'objects', 1024)) {
    record(item, 'object');
    const id = item.digest;
    if (!isDigest(id) || typeof item.payload !== 'string') {
      faults.push({ code: 'object-shape' });
      continue;
    }
    if (objects.has(id)) {
      faults.push({ code: 'duplicate-object', digest: id });
      continue;
    }
    if (item.payload.length > Math.ceil(objectLimit / 3) * 4) {
      faults.push({ code: 'object-too-large', digest: id });
      continue;
    }
    const bytes = Buffer.from(item.payload, 'base64');
    amount += bytes.length;
    if (amount > 32 * 1024 * 1024) {
      throw new DecisionError('packet-too-large', '交付包超过本地交换容量');
    }
    const verified = bytes.length <= objectLimit && bytes.toString('base64') === item.payload &&
      digest(bytes) === id;
    if (!verified) {
      faults.push({ code: 'object-content', digest: id });
    }
    objects.set(id, { verified, size: bytes.length });
  }
  return { objects, amount };
}

function scanFiles(input, objects, faults) {
  const files = new Map();
  const required = new Set();
  for (const item of list(input, 'files', 1024)) {
    record(item, 'file');
    const path = relativeFile(item.path, 'packet.path');
    if (files.has(path)) {
      faults.push({ code: 'duplicate-path', path });
      continue;
    }
    const owners = list(item.owners, 'packet.owners', 64).map(id => token(id, 'packet.owner'));
    const group = new Set(owners);
    if (group.size !== owners.length || group.size === 0) {
      faults.push({ code: 'path-owner-list', path });
    }
    const known = isDigest(item.digest);
    const object = known && objects.get(item.digest);
    if (known) {
      required.add(item.digest);
    }
    if (!object) {
      faults.push({ code: 'missing-object', path, digest: item.digest });
    } else if (!object.verified || object.size !== item.size) {
      faults.push({ code: 'unverified-object', path, digest: item.digest });
    }
    if (typeof item.kind !== 'string' || !Object.hasOwn(mediaTypes, item.kind)) {
      faults.push({ code: 'path-kind', path });
    }
    files.set(path, { kind: item.kind, owners: group, size: object?.verified ? object.size : 0 });
  }
  for (const id of objects.keys()) {
    if (!required.has(id)) {
      faults.push({ code: 'unclaimed-object', digest: id });
    }
  }
  return files;
}

function scanEntries(input, files, faults) {
  const entries = new Map();
  for (const item of list(input, 'entries', 64)) {
    record(item, 'entry');
    const id = token(item.id, 'packet.entry');
    const title = label(item.title, 'packet.title');
    const page = relativeFile(item.page, 'packet.page');
    if (entries.has(id)) {
      faults.push({ code: 'duplicate-entry', entry: id });
      continue;
    }
    const paths = list(item.files, 'packet.entry.files', 1024).map(path => relativeFile(path, id));
    const distinct = new Set(paths);
    if (paths.length !== distinct.size) {
      faults.push({ code: 'duplicate-entry-path', entry: id });
    }
    if (!distinct.has(page) || files.get(page)?.kind !== 'page') {
      faults.push({ code: 'root-not-page', entry: id, path: page });
    }
    let bytes = 0;
    for (const path of distinct) {
      const file = files.get(path);
      if (!file?.owners.has(id)) {
        faults.push({ code: 'entry-path-unlisted', entry: id, path });
      } else {
        bytes += file.size;
      }
    }
    entries.set(id, { id, title, page, files: distinct, bytes });
  }
  if (!entries.size) {
    faults.push({ code: 'empty-receipt' });
  }
  for (const [path, file] of files) {
    for (const id of file.owners) {
      if (!entries.get(id)?.files.has(path)) {
        faults.push({ code: 'path-owner-unlisted', entry: id, path });
      }
    }
  }
  return entries;
}

export function examinePacket(packet) {
  record(packet, 'packet');
  if (packet.format !== 1) {
    throw new DecisionError('unknown-packet', '不认识此交付包格式');
  }
  const receipt = record(packet.receipt, 'receipt');
  if (!Number.isSafeInteger(receipt.issue) || receipt.issue <= 0 ||
      !isDigest(receipt.pairId) || typeof receipt.recorded !== 'string' ||
      !Number.isFinite(Date.parse(receipt.recorded))) {
    throw new DecisionError('unknown-packet', '交付包没有可读的发行身份');
  }
  const faults = [];
  const checksum = fingerprint({ format: 1, receipt, objects: packet.objects });
  if (checksum !== packet.checksum) {
    faults.push({ code: 'packet-checksum' });
  }
  const { objects, amount } = scanObjects(packet.objects, faults);
  const files = scanFiles(receipt.files, objects, faults);
  const entries = scanEntries(receipt.entries, files, faults);
  return {
    issue: receipt.issue,
    pairId: receipt.pairId,
    recorded: receipt.recorded,
    complete: !faults.length,
    checksum,
    distinctBytes: amount,
    objects: objects.size,
    paths: files.size,
    entries: [...entries.values()].map(({ files, ...item }) => ({ ...item, paths: files.size })),
    faults
  };
}
