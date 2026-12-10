import { api, el, errorMessage, link, notice, empty } from './dom.mjs';
import { caseIndex, caseDesk } from './cases.mjs';
import { issueIndex, issueDesk } from './releases.mjs';

const screen = document.querySelector('#screen');
const banner = document.querySelector('#active-issue');
let controller;

function readLocation() {
  const [tab = 'cases', id = '', entry = ''] = location.hash.slice(1).split('/');
  return {
    tab: tab === 'issues' ? 'issues' : 'cases',
    id: encodeURIComponent(id),
    entry: encodeURIComponent(entry)
  };
}

function setTab(tab) {
  for (const item of document.querySelectorAll('[data-tab]')) {
    if (item.dataset.tab === tab) {
      item.setAttribute('aria-current', 'page');
    } else {
      item.removeAttribute('aria-current');
    }
  }
}

async function render(event) {
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  const route = readLocation();
  setTab(route.tab);
  screen.setAttribute('aria-busy', 'true');
  if (event) {
    notice('');
    screen.replaceChildren(empty('正在读取工作区…'));
  }
  const read = endpoint => api(endpoint, undefined, signal);
  const context = {
    ...route,
    read,
    refresh: () => render(),
    go: hash => { location.hash = hash; },
    perform: async operation => {
      notice('');
      try {
        return await operation();
      } catch (error) {
        if (error.name !== 'AbortError') {
          notice(errorMessage(error), true);
        }
        return null;
      }
    }
  };
  try {
    const [home, view] = await Promise.all([
      read('home'),
      route.tab === 'cases'
        ? route.id ? caseDesk(context) : caseIndex(context)
        : route.id ? issueDesk(context) : issueIndex(context)
    ]);
    if (signal.aborted) {
      return;
    }
    banner.replaceChildren(home.active === null
      ? '尚无活动发行'
      : link('活动发行 #' + home.active, '#issues/' + home.active));
    screen.replaceChildren(view);
    if (event) {
      document.querySelector('#workspace').focus();
    }
  } catch (error) {
    if (!signal.aborted) {
      screen.replaceChildren(el('div', { className: 'panel' },
        el('h1', {}, '无法打开记录'),
        el('p', {}, errorMessage(error)),
        link('返回取证案卷', '#cases')
      ));
    }
  } finally {
    if (!signal.aborted) {
      screen.removeAttribute('aria-busy');
    }
  }
}

addEventListener('hashchange', render);
render();
