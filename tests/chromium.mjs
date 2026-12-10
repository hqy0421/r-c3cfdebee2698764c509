import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, mkdir, writeFile, access } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { sandbox, serve } from './fixtures.mjs';

const chromeExe = process.env.CHROME_PATH ??
  'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function until(attempt, message) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const value = await attempt();
    if (value) {
      return value;
    }
    await delay(40);
  }
  throw new Error(message);
}

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.seq = 0;
    this.pending = new Map();
    this.errors = [];
    socket.addEventListener('message', event => {
      const data = JSON.parse(event.data);
      const handler = this.pending.get(data.id);
      if (handler) {
        this.pending.delete(data.id);
        clearTimeout(handler.timer);
        if (data.error) {
          handler.reject(new Error(data.error.message));
        } else {
          handler.resolve(data.result);
        }
      } else if (data.method === 'Runtime.exceptionThrown') {
        this.errors.push(data.params.exceptionDetails);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP timeout: ' + method));
      }, 6000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async page() {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => this.send(method, params, sessionId);
    await send('Page.enable');
    await send('Runtime.enable');
    async function run(fn, ...args) {
      const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
      const response = await send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true
      });
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      }
      return response.result.value;
    }
    return {
      async open(url) {
        const navigation = await send('Page.navigate', { url });
        assert.equal(navigation.errorText, undefined);
        await until(() => run(wanted => location.href === wanted && document.readyState === 'complete', url), 'Navigation timeout ' + url);
      },
      async click(text) {
        const clicked = await run(caption => {
          const match = [...document.querySelectorAll('button, a')]
            .find(node => node.textContent.trim() === caption && !node.disabled && node.getClientRects().length);
          match?.click();
          return Boolean(match);
        }, text);
        assert.ok(clicked, 'missing enabled control: ' + text);
      },
      async fill(field, value) {
        await run((name, content) => {
          const input = document.querySelector('[name=' + name + ']');
          if (!input) {
            throw new Error('Missing input ' + name);
          }
          input.value = content;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }, field, value);
      },
      async wait(fn, ...args) {
        return until(() => run(fn, ...args), 'Page state timed out: ' + fn.toString());
      },
      run
    };
  }
}

async function startChrome(profile) {
  await access(chromeExe);
  const child = spawn(chromeExe, [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
    '--window-size=1440,1050', 'about:blank'
  ], { windowsHide: true, stdio: 'ignore' });
  const stopped = new Promise(resolve => {
    child.once('error', resolve);
    child.once('exit', resolve);
  });
  let socket;
  try {
    const active = join(profile, 'DevToolsActivePort');
    const [port, browserPath] = await until(async () => {
      try {
        const lines = (await readFile(active, 'utf8')).trim().split(/\r?\n/);
        return lines[1] ? lines : null;
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error;
        }
        return null;
      }
    }, 'Chrome did not open DevTools');
    socket = new WebSocket('ws://127.0.0.1:' + port + browserPath);
    await once(socket, 'open', { signal: AbortSignal.timeout(6000) });
    const cdp = new Cdp(socket);
    return {
      cdp,
      async stop() {
        try {
          await cdp.send('Browser.close');
        } catch {
          child.kill();
        } finally {
          socket.close();
          await Promise.race([stopped, delay(5000)]);
          if (child.exitCode === null && child.signalCode === null) {
            child.kill();
            await stopped;
          }
        }
      }
    };
  } catch (error) {
    socket?.close();
    child.kill();
    await stopped;
    throw error;
  }
}

function measurements() {
  const origin = location.origin;
  const navigation = performance.getEntriesByType('navigation')[0];
  const fromEntry = item => ({
    path: item.name.startsWith(origin) ? item.name.slice(origin.length) : item.name,
    initiator: item.initiatorType,
    startMs: item.startTime,
    durationMs: item.duration,
    responseEndMs: item.responseEnd,
    transferredBytes: item.transferSize,
    encodedBytes: item.encodedBodySize,
    status: item.responseStatus
  });
  return {
    userAgent: navigator.userAgent,
    document: fromEntry(navigation),
    domContentLoadedMs: navigation.domContentLoadedEventEnd,
    resources: performance.getEntriesByType('resource').map(fromEntry),
    paint: performance.getEntriesByType('paint').map(item => ({ name: item.name, startMs: item.startTime }))
  };
}

async function openSample(page, origin, id, name) {
  await page.open(origin + '/#cases/' + id);
  await page.wait(expected => document.querySelector('h1')?.textContent === expected, name);
}

async function selectEntries(page, ...entries) {
  await page.run(ids => {
    for (const id of ids) {
      const choice = document.querySelector('[type=checkbox][value=' + id + ']');
      if (!choice.checked) {
        choice.click();
      }
    }
  }, entries);
}

async function checkNegative(page, origin, spec, entry, expected) {
  await openSample(page, origin, spec.id, spec.name);
  await selectEntries(page, entry, 'print');
  await page.click('核对准入');
  const observed = await page.wait(label => {
    const plan = document.querySelector('[data-plan]');
    if (!plan?.textContent.includes('批次阻断') || !plan.textContent.includes(label)) {
      return false;
    }
    return { text: plan.textContent, canPublish: plan.innerText.includes('确认发行') };
  }, expected);
  assert.equal(observed.canPublish, false);
  return { case: spec.name, ...observed };
}

async function renderPublished(page, origin, issue, entry, expected) {
  await page.open(origin + '/issues/' + issue + '/' + entry + '.html');
  const catalog = await page.wait(() => {
    const root = document.querySelector('main[data-ready=yes]');
    return root && {
      entry: root.dataset.catalog,
      items: [...root.querySelectorAll('li')].map(node => node.textContent)
    };
  });
  assert.equal(catalog.entry, entry);
  assert.match(catalog.items[0], expected);
  const metrics = await page.run(measurements);
  for (const relative of ['assets/folio.css', 'assets/reader.js', 'data/legend.json', 'data/' + entry + '.json']) {
    const path = '/issues/' + issue + '/' + relative;
    const item = metrics.resources.find(row => row.path === path);
    assert.ok(item, 'Chromium fetched ' + path);
    assert.equal(item.status, 200);
    assert.ok(item.transferredBytes > 0);
    assert.ok(item.responseEndMs >= item.startMs);
  }
  return { ...catalog, ...metrics };
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--evidence')) {
  throw new Error('usage: npm run test:browser -- [--evidence output.json]');
}

const { root, clean } = await sandbox('.browser-runs');
let service;
let browser;
try {
  service = await serve(root);
  browser = await startChrome(join(root, 'profile'));
  const { cdp } = browser;
  const version = await cdp.send('Browser.getVersion');
  const page = await cdp.page();
  const { origin, workspace } = service;
  const missing = await workspace.create({ name: '图集缺件核对', candidate: 'missing' });
  const mispacked = await workspace.create({ name: '案头错装核对', candidate: 'mispacked' });
  const faults = [
    await checkNegative(page, origin, missing, 'atlas', '文件缺失'),
    await checkNegative(page, origin, mispacked, 'desk', '摘要不符')
  ];
  await page.open(origin + '/#cases');
  await page.wait(() => document.querySelector('h1')?.textContent === '取证案卷');
  await page.fill('name', 'Chromium 馆藏修订');
  await page.click('生成并比对');
  await page.wait(() => document.querySelector('h1')?.textContent === 'Chromium 馆藏修订');
  await page.click('独立重建两侧');
  await page.wait(() => document.querySelector('#screen')?.textContent.includes('两侧均可重现'));
  await page.click('atlas-cards');
  await page.wait(() => document.querySelector('.slot-detail')?.textContent.includes('冬季修订'));
  await page.click('批准');
  await page.fill('reviewer', '浏览器复核员');
  await page.fill('note', '核对修订目录的原件与候选证据');
  await page.click('保存决定');
  await page.wait(() => document.querySelector('#notice')?.textContent === '差异已批准');
  await selectEntries(page, 'atlas', 'desk');
  await page.fill('operator', '浏览器发行员');
  await page.click('核对准入');
  await page.wait(() => document.querySelector('[data-plan]')?.textContent.includes('可以发行'));
  const workbench = await page.run(measurements);
  assert.ok(workbench.resources.some(row => row.path === '/theme.css' && row.status === 200));
  assert.ok(workbench.resources.some(row => row.path.endsWith('/replay') && row.status === 200));
  assert.ok(workbench.resources.some(row => row.path.endsWith('/preview') && row.status === 200));
  await page.click('确认发行');
  const issue = await page.wait(() => Number(document.querySelector('h1')?.textContent.match(/^发行 #(\d+)$/)?.[1]));
  await page.click('校验封存摘要');
  await page.wait(() => document.querySelector('#screen')?.textContent.includes('封存完整'));
  const receipt = workspace.receipt(issue);
  assert.deepEqual(receipt.entries.map(entry => entry.id), ['atlas', 'desk']);
  const published = [
    await renderPublished(page, origin, issue, 'atlas', /冬季修订/),
    await renderPublished(page, origin, issue, 'desk', /冬季入藏簿/)
  ];
  const live = await fetch(origin + '/current/atlas', { redirect: 'manual' });
  assert.equal(live.status, 302);
  assert.equal(live.headers.get('location'), '/issues/' + issue + '/atlas.html');
  assert.equal((await fetch(origin + '/current/print')).status, 404);
  assert.equal(cdp.errors.length, 0, JSON.stringify(cdp.errors));
  const evidence = {
    recorded: new Date().toISOString(),
    browser: version.product,
    protocol: version.protocolVersion,
    loopback: origin,
    faults,
    workbench,
    issue: {
      number: issue,
      entries: receipt.entries.map(entry => entry.id),
      files: receipt.files.length,
      approvals: receipt.decisions.length,
      archiveComplete: workspace.verify(issue).complete,
      unselectedCurrentStatus: 404
    },
    published,
    unhandledPageExceptions: cdp.errors.length
  };
  if (args.length) {
    const path = resolve(args[1]);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(evidence, null, 2) + '\n');
  }
  console.log(JSON.stringify({
    browser: evidence.browser,
    scenarios: evidence.faults.length + 1,
    issue: evidence.issue,
    resourceCounts: evidence.published.map(entry => entry.resources.length),
    unhandledPageExceptions: evidence.unhandledPageExceptions
  }));
} finally {
  try {
    await browser?.stop();
  } finally {
    try {
      await service?.stop();
    } finally {
      await clean();
    }
  }
}
