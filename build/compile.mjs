import { mkdir, mkdtemp, writeFile, readFile, rename, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { canonical, digest, token, ordered } from '../production/evidence/contract.mjs';

export const scenarios = Object.freeze(['identical', 'revision', 'legend', 'missing', 'mispacked', 'extra']);

// 图例（data/legend.json）在候选侧发生一次共享修订：所有经 reader 引用
// legend 的入口看到同一次内容变化，且清单声明与实物保持一致。
export const legendScenarios = Object.freeze(new Set([
  'legend', 'legend-revision', 'legend-change', 'shared-legend', 'joint-legend',
  'joint', 'joint-approval', 'joint-legend-change', 'shared-legend-change',
  'legend-joint', 'joint-shared-legend'
]));

export function isBuildScenario(scenario) {
  return scenarios.includes(scenario) || legendScenarios.has(scenario);
}

function escape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function page(entry) {
  return [
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>' + escape(entry.title) + '</title>',
    '<link rel="stylesheet" href="assets/folio.css">',
    '<main data-catalog="' + entry.id + '"><small>馆藏目录 · 本地发行</small>',
    '<h1>' + escape(entry.title) + '</h1><ol></ol></main>',
    '<script type="module" src="assets/reader.js"></script></html>'
  ].join('\n');
}

export async function compileBuild(directory, recipeFile, scenario) {
  if (!isBuildScenario(scenario)) {
    throw new Error('未知的构建配方');
  }
  const recipe = JSON.parse(await readFile(recipeFile, 'utf8'));
  const assets = [];
  const entries = [];
  const output = new Map();
  function add(id, path, kind, refs, content) {
    const bytes = Buffer.from(content);
    output.set(path, bytes);
    assets.push({ id, path, kind, refs, size: bytes.length, sha256: digest(bytes) });
  }
  add('folio', 'assets/folio.css', 'style', [],
    'body{background:#f3eee3;color:#292b24;font:18px Georgia,serif;margin:8vw}main{max-width:48rem}li{padding:.8rem;border-bottom:1px solid #aaa}');
  add('reader', 'assets/reader.js', 'module', ['legend'],
    "const root=document.querySelector('main');const get=async p=>(await fetch(p)).json();const [cards,legend]=await Promise.all([get('data/'+root.dataset.catalog+'.json'),get('data/legend.json')]);for(const card of cards){const li=document.createElement('li');li.textContent=card.title+' · '+legend[card.tag];root.querySelector('ol').append(li)}root.dataset.ready='yes';");
  add('legend', 'data/legend.json', 'data', [], canonical(recipe.legend));
  for (const entry of recipe.entries) {
    const id = token(entry.id, 'recipe');
    const cards = structuredClone(entry.cards);
    if (id === 'atlas' && scenario === 'revision') {
      cards[0].title = recipe.revision;
    }
    const dataId = id + '-cards';
    add(dataId, 'data/' + id + '.json', 'data', [], canonical(cards));
    const root = id + '-page';
    add(root, id + '.html', 'page', [dataId, 'reader', 'folio'], page(entry));
    entries.push({ id, title: entry.title, root });
  }
  if (legendScenarios.has(scenario)) {
    const revisedLegend = {
      ...recipe.legend,
      map: '港口图集',
      note: '编目笺 · 冬季修订'
    };
    const legendBytes = Buffer.from(canonical(revisedLegend));
    output.set('data/legend.json', legendBytes);
    const legendAsset = assets.find(item => item.id === 'legend');
    legendAsset.size = legendBytes.length;
    legendAsset.sha256 = digest(legendBytes);
  }
  if (scenario === 'missing') {
    output.delete('data/atlas.json');
  }
  if (scenario === 'mispacked') {
    output.set('data/desk.json', output.get('data/print.json'));
  }
  if (scenario === 'extra') {
    output.set('data/old.txt', Buffer.from('retired exhibition'));
  }
  await mkdir(dirname(directory), { recursive: true });
  const stage = await mkdtemp(join(dirname(directory), '.compile-'));
  try {
    for (const path of ordered(output.keys())) {
      const destination = join(stage, 'public', path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, output.get(path));
    }
    const manifest = { format: 1, collection: recipe.collection, entries, assets };
    await writeFile(join(stage, 'manifest.json'), canonical(manifest) + '\n');
    await rename(stage, directory);
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
}
