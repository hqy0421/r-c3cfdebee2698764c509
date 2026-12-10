import { readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, ordered, normalizeManifest, relativeFile } from './contract.mjs';

async function readManifest(directory) {
  const filename = join(directory, 'manifest.json');
  const stat = await lstat(filename);
  if (!stat.isFile() || stat.size > 2 ** 20) {
    throw new Error('清单不是有效的小型文件');
  }
  const bytes = await readFile(filename);
  return normalizeManifest(JSON.parse(bytes.toString('utf8')));
}

async function readInventory(directory) {
  const inventory = new Map();
  const pending = [''];
  let totalBytes = 0;
  const root = join(directory, 'public');
  if (!(await lstat(root)).isDirectory()) {
    throw new Error('产物根目录无效');
  }
  while (pending.length) {
    const prefix = pending.pop();
    const rows = await readdir(join(root, prefix), { withFileTypes: true });
    for (const row of rows) {
      const path = relativeFile(prefix ? prefix + '/' + row.name : row.name, 'public');
      if (row.isDirectory()) {
        pending.push(path);
        continue;
      }
      if (!row.isFile()) {
        throw new Error('采集范围仅含普通文件 ' + path);
      }
      const filename = join(root, path);
      const stat = await lstat(filename);
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) {
        throw new Error('文件超出本地取证范围 ' + path);
      }
      const bytes = await readFile(filename);
      totalBytes += bytes.length;
      if (totalBytes > 32 * 1024 * 1024 || inventory.size >= 1024) {
        throw new Error('采集批次超出本地容量');
      }
      inventory.set(path, {
        path,
        size: bytes.length,
        sha256: digest(bytes),
        bytes
      });
    }
  }
  return inventory;
}

function inspectAsset(asset, file) {
  const issues = [];
  if (!file) {
    issues.push('file-missing');
  } else {
    if (asset.size !== file.size) {
      issues.push('size-mismatch');
    }
    if (asset.sha256 !== file.sha256) {
      issues.push('digest-mismatch');
    }
  }
  return {
    id: asset.id,
    path: asset.path,
    kind: asset.kind,
    refs: asset.refs,
    declared: { size: asset.size, sha256: asset.sha256 },
    observed: file ? { size: file.size, sha256: file.sha256 } : null,
    issues
  };
}

export async function collectBuild(directory) {
  const [manifest, files] = await Promise.all([
    readManifest(directory),
    readInventory(directory)
  ]);
  const facts = new Map();
  for (const id of ordered(manifest.assets.keys())) {
    const asset = manifest.assets.get(id);
    facts.set(id, inspectAsset(asset, files.get(asset.path)));
  }
  const extras = ordered(files.keys()).filter(path => !manifest.paths.has(path));
  return { manifest, files, facts, extras };
}

export function inventorySummary(build) {
  let bytes = 0;
  let good = 0;
  let absent = 0;
  let mismatched = 0;
  const byKind = new Map();
  for (const fact of build.facts.values()) {
    const group = byKind.get(fact.kind) ?? { kind: fact.kind, count: 0, bytes: 0 };
    group.count += 1;
    group.bytes += fact.observed?.size ?? 0;
    byKind.set(fact.kind, group);
    if (!fact.observed) {
      absent += 1;
    } else if (fact.issues.length) {
      mismatched += 1;
    } else {
      good += 1;
    }
  }
  for (const file of build.files.values()) {
    bytes += file.size;
  }
  return {
    collection: build.manifest.collection,
    files: build.files.size,
    declared: build.facts.size,
    entries: build.manifest.entries.size,
    bytes,
    good,
    absent,
    mismatched,
    extras: build.extras.map(path => {
      const { size, sha256 } = build.files.get(path);
      return { path, size, sha256 };
    }),
    byKind: [...byKind.values()].sort((a, b) => a.kind.localeCompare(b.kind))
  };
}
