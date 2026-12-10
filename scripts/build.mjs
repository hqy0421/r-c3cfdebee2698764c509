import { resolve } from 'node:path';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createCase } from '../production/service/workspace.mjs';
const root = resolve(process.argv[2] ?? '.local');
await mkdir(root, { recursive: true });
const target = await mkdtemp(resolve(root, 'build-'));
const sample = await createCase(target, {
  name: '馆藏发布样本',
  reference: 'identical',
  candidate: process.argv[3] ?? 'revision'
});
console.log(JSON.stringify({ directory: resolve(target, 'cases', sample.id), ...sample }, null, 2));
