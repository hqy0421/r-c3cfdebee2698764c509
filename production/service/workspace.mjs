import { mkdir, readdir, readFile, writeFile, rename, rm, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { compileBuild, scenarios, isBuildScenario } from '../../build/compile.mjs';
import { collectBuild } from '../evidence/collect.mjs';
import { replayPair } from '../evidence/replay.mjs';
import { comparePair, pairSummary, slotDossier, readExcerpt } from '../parity/report.mjs';
import { dependencyTable, inspectContents } from '../parity/inspection.mjs';
import { label, token, ContractError } from '../evidence/contract.mjs';
import { DecisionError, requireCard } from '../review/decisions.mjs';
import {
  openJournal,
  readDecisions,
  reviewHistory,
  summarizeReviews,
  writeDecision,
  writeJointDecision,
  readJointRegistrations,
  jointOverview
} from '../review/journal.mjs';
import { activeNumber, dispatch, history, archivedFile, compareIssues } from '../release/archive.mjs';
import { planRelease } from '../release/admission.mjs';
import { inspectReceipt, verifyArchive } from '../release/receipt.mjs';

const recipeFile = fileURLToPath(new URL('../../samples/museum.json', import.meta.url));

export async function createCase(root, input) {
  const name = label(input.name, 'name');
  const reference = input.reference ?? 'identical';
  const candidate = input.candidate ?? 'revision';
  if (!isBuildScenario(reference) || !isBuildScenario(candidate)) {
    throw new ContractError('构建配方不存在');
  }
  const id = 'folio-' + randomUUID();
  const cases = join(root, 'cases');
  await mkdir(cases, { recursive: true });
  const stage = await mkdtemp(join(cases, '.new-'));
  const spec = { id, name, reference, candidate, created: new Date().toISOString() };
  try {
    await compileBuild(join(stage, 'reference'), recipeFile, reference);
    await compileBuild(join(stage, 'candidate'), recipeFile, candidate);
    await writeFile(join(stage, 'case.json'), JSON.stringify(spec));
    await rename(stage, join(cases, id));
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
  return spec;
}

export async function listCases(root) {
  const files = await readdir(join(root, 'cases'), { withFileTypes: true });
  const specs = [];
  for (const file of files) {
    if (file.isDirectory() && file.name.startsWith('folio-')) {
      const data = await readFile(join(root, 'cases', file.name, 'case.json'), 'utf8');
      specs.push(JSON.parse(data));
    }
  }
  return specs.sort((a, b) => b.created.localeCompare(a.created) || a.id.localeCompare(b.id));
}

async function loadPair(root, id) {
  token(id, 'case');
  const directory = join(root, 'cases', id);
  let spec;
  try {
    spec = JSON.parse(await readFile(join(directory, 'case.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new DecisionError('unknown-case', '没有这份取证案卷');
    }
    throw error;
  }
  const [reference, candidate] = await Promise.all([
    collectBuild(join(directory, 'reference')),
    collectBuild(join(directory, 'candidate'))
  ]);
  return { spec, pair: comparePair(reference, candidate) };
}

export async function openWorkspace(root) {
  await mkdir(join(root, 'cases'), { recursive: true });
  const db = openJournal(root);
  return new Workspace(root, db);
}

export class Workspace {
  constructor(root, db) {
    this.root = root;
    this.db = db;
  }

  close() {
    this.db.close();
  }

  async home() {
    return {
      cases: await listCases(this.root),
      scenarios,
      active: activeNumber(this.db),
      recent: history(this.db, 8, Number.MAX_SAFE_INTEGER)
    };
  }

  async create(input) {
    return createCase(this.root, input);
  }

  async inspect(id) {
    const { pair, spec } = await loadPair(this.root, id);
    const joints = jointOverview(this.db, id, pair);
    return {
      spec,
      ...pairSummary(pair),
      reviews: summarizeReviews(this.db, id, pair),
      joints,
      // 顶层别名：便于不同调用方直接取联席组与登记记录。
      jointGroups: joints.groups,
      jointRegistrations: joints.registrations,
      active: activeNumber(this.db)
    };
  }

  async replay(id) {
    const { spec, pair } = await loadPair(this.root, id);
    return replayPair(this.root, spec, pair,
      (directory, scenario) => compileBuild(directory, recipeFile, scenario));
  }

  async graph(id, entry) {
    const { pair } = await loadPair(this.root, id);
    requireCard(pair, entry);
    return dependencyTable(pair, entry);
  }

  async slot(id, entry, slot) {
    const { pair } = await loadPair(this.root, id);
    const dossier = slotDossier(pair, entry, slot);
    if (!dossier) {
      throw new DecisionError('unknown-slot', '入口闭包中没有这个槽位');
    }
    return { ...dossier, contents: inspectContents(pair, slot) };
  }

  async excerpt(id, entry, slot, side, offset, length) {
    const { pair } = await loadPair(this.root, id);
    if (!slotDossier(pair, entry, slot)) {
      throw new DecisionError('unknown-slot', '没有可读实物');
    }
    if (!['reference', 'candidate'].includes(side)) {
      throw new ContractError('无效的构建侧');
    }
    const result = readExcerpt(pair, side, slot, offset, length);
    if (!result) {
      throw new DecisionError('unknown-file', '该侧无实物');
    }
    return result;
  }

  async decide(id, input) {
    const { pair } = await loadPair(this.root, id);
    return writeDecision(this.db, id, pair, input);
  }

  async joints(id) {
    const { pair } = await loadPair(this.root, id);
    return jointOverview(this.db, id, pair);
  }

  // 同义读取名。
  jointOverview(id) {
    return this.joints(id);
  }

  async jointRegistrations(id) {
    await loadPair(this.root, id);
    return readJointRegistrations(this.db, id);
  }

  // 对一组实际共用同一共享件、双侧变化一致对应的入口做一次联席登记。
  async jointDecide(id, input) {
    const { pair } = await loadPair(this.root, id);
    return writeJointDecision(this.db, id, pair, input);
  }

  // 同义入口名：都汇入同一个原子登记事务。
  jointApprove(id, input = {}) {
    return this.jointDecide(id, { ...input, action: 'approve' });
  }

  jointApproval(id, input = {}) {
    return this.jointDecide(id, { ...input, action: 'approve' });
  }

  approveJoint(id, input = {}) {
    return this.jointDecide(id, { ...input, action: 'approve' });
  }

  approveJointGroup(id, input = {}) {
    return this.jointDecide(id, { ...input, action: 'approve' });
  }

  decideJoint(id, input) {
    return this.jointDecide(id, input);
  }

  jointReview(id, input) {
    return this.jointDecide(id, input);
  }

  reviewJoint(id, input) {
    return this.jointDecide(id, input);
  }

  registerJoint(id, input) {
    return this.jointDecide(id, input);
  }

  groupDecide(id, input) {
    return this.jointDecide(id, input);
  }

  groupApprove(id, input = {}) {
    return this.jointDecide(id, { ...input, action: 'approve' });
  }

  sharedDecide(id, input) {
    return this.jointDecide(id, input);
  }

  sharedApprove(id, input = {}) {
    return this.jointDecide(id, { ...input, action: 'approve' });
  }

  async journal(id, entry) {
    const { pair } = await loadPair(this.root, id);
    const card = requireCard(pair, entry);
    const rows = reviewHistory(this.db, id, entry);
    const seen = new Set();
    return rows.map(row => {
      let relevance = 'current';
      if (row.stamp !== card.stamp) {
        relevance = 'earlier-evidence';
      } else if (seen.has(row.deltaId)) {
        relevance = 'superseded';
      }
      if (row.stamp === card.stamp) {
        seen.add(row.deltaId);
      }
      return { ...row, relevance };
    });
  }

  async preview(id, input) {
    const { pair } = await loadPair(this.root, id);
    return {
      ...planRelease(pair, input, readDecisions(this.db, id)),
      previous: activeNumber(this.db)
    };
  }

  async publish(id, input) {
    const { pair } = await loadPair(this.root, id);
    return dispatch(this.db, id, pair, input);
  }

  issues(limit, before) {
    return history(this.db, limit, before);
  }

  receipt(number) {
    return inspectReceipt(this.db, number);
  }

  verify(number) {
    return verifyArchive(this.db, number);
  }

  asset(number, path) {
    return archivedFile(this.db, number, path);
  }

  difference(first, second) {
    return compareIssues(this.db, first, second);
  }
}
