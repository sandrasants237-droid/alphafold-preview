/* global chrome */
const afSite = (() => {
  const SEARCH = 'input[aria-label="Search History"], input[placeholder="Search History"]';
  const DIALOG = '[role="dialog"], mat-dialog-container';
  const ROW = 'table tbody tr';
  const CHECKBOX = '.mat-column-selected input[type="checkbox"]';
  const RANGE = '.mat-mdc-paginator-range-label';
  const MAX_SEED = 4294967295;
  const statusActions = new Map([['edit_document', 'Open draft'], ['check_circle', 'Clone and reuse']]);
  const clean = (value) => (value || '').trim().replace(/\s+/g, ' ');
  const text = (element) => clean(element?.innerText ?? element?.textContent);
  const visible = (element) => Boolean(element?.getClientRects().length) &&
    getComputedStyle(element).visibility === 'visible';
  const enabled = (element) => visible(element) && !element.matches(':disabled, [aria-disabled="true"]');
  const unique = (root, selector, predicate) => {
    const matches = [...root.querySelectorAll(selector)].filter(predicate);
    return matches.length === 1 ? matches[0] : null;
  };
  const historyRows = () => [...document.querySelectorAll(ROW)].filter((row) =>
    visible(row) && row.querySelector('.mat-column-status') && row.querySelector('.mat-column-name'));
  const identity = (row) => ({
    name: row.querySelector('.mat-column-name')?.textContent.trim() ?? '',
    modified: text(row.querySelector('.mat-column-date')),
    status: text(row.querySelector('.mat-column-status mat-icon')),
  });
  const nameKey = (job) => JSON.stringify([job.status, job.name]);
  const key = (job) => JSON.stringify([job.status, job.name, job.modified]);
  const shownDialogs = () => [...document.querySelectorAll(DIALOG)].filter((dialog) =>
    visible(dialog) && ![...dialog.querySelectorAll(DIALOG)].some(visible));
  const applyPreview = () => unique(document, 'button.create-request', (button) =>
    enabled(button) && text(button) === 'Continue and preview job');
  const editorControls = () => [...document.querySelectorAll('.sequence-list mat-select')].filter(visible);
  const visibleJobActions = (root) => [...root.querySelectorAll('button')].filter(visible);

  function selected() {
    const rows = historyRows();
    const picked = rows.filter((row) => row.querySelector(CHECKBOX)?.checked);
    const counts = new Map();
    const jobs = [];
    for (const row of rows) {
      const id = nameKey(identity(row));
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    for (const row of picked) {
      const job = identity(row);
      if (statusActions.has(job.status) && job.name && job.modified && counts.get(nameKey(job)) === 1) jobs.push(job);
    }
    return { jobs, skipped: picked.length - jobs.length };
  }

  async function selectPage() {
    const checkboxes = () => historyRows().map((row) => row.querySelector(CHECKBOX)).filter(enabled);
    const pageKey = () => JSON.stringify([text(document.querySelector(RANGE)), ...historyRows().map((row) => key(identity(row)))]);
    const rows = checkboxes();
    if (!rows.length) throw new Error('本页没有可勾选的任务。');
    if (rows.every((input) => input.checked)) return selected();
    const head = unique(document, `table thead ${CHECKBOX}`, enabled);
    if (!head) throw new Error('未找到官网表头的全选复选框。');
    const page = pageKey();
    head.click();
    return waitFor(() => {
      if (pageKey() !== page) throw new Error('History 页面已变化，未收集；请在目标页重新操作。');
      const current = checkboxes();
      return current.length === rows.length && current.every((input) => input.checked) ? selected() : null;
    }, new AbortController().signal, '未能确认官网已全选本页。也可手动勾选后收集。', 3000);
  }

  function selectionTotal(root) {
    const pattern = /^(\d+) selected$/i;
    const values = new Set();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!/\bselected\b/i.test(node.nodeValue)) continue;
      const parent = node.parentElement;
      if (!visible(parent) || parent.closest('table')) continue;
      const direct = pattern.exec(clean(node.nodeValue));
      if (direct) values.add(Number(direct[1]));
      for (const element of [node.parentElement, node.parentElement?.parentElement]) {
        const match = visible(element) && pattern.exec(text(element));
        if (match) values.add(Number(match[1]));
      }
    }
    return values.size === 1 ? [...values][0] : null;
  }

  function pagedRows() {
    const range = unique(document, RANGE, visible);
    const match = /^(\d+)\s*[–\x2d]\s*(\d+) of (\d+)$/.exec(text(range));
    if (!match) return null;
    const [start, end, total] = match.slice(1).map(Number);
    const rows = historyRows();
    if (start < 1 || end < start || end > total || rows.length !== end - start + 1) return null;
    const jobs = rows.map((row) => ({ ...identity(row), checked: !!row.querySelector(CHECKBOX)?.checked }));
    return { start, end, total, jobs, signature: JSON.stringify(jobs.map(key)) };
  }

  async function collectAllChecked(signal, progress) {
    const search = unique(document, SEARCH, enabled);
    const origin = pagedRows();
    if (!search || !origin || shownDialogs().length) throw new Error('请先打开包含任务的 History 列表。');
    const range = unique(document, RANGE, visible);
    let root = search.parentElement;
    while (root && !root.contains(range)) root = root.parentElement;
    if (!root) throw new Error('未能定位官网 History 分页。');
    const expected = selectionTotal(root);
    if (!Number.isSafeInteger(expected) || expected < 1) throw new Error('未找到官网选中总数，请先勾选任务。');

    const filters = () => JSON.stringify([search.value, ...Array.from(root.querySelectorAll('mat-chip-option [role="option"]'),
      (option) => [text(option), option.getAttribute('aria-selected')])]);
    const originalFilters = filters();
    const sameView = () => search.isConnected && filters() === originalFilters;
    const navigationSignal = new AbortController().signal;
    let page = origin;
    let moved = false;
    let selectionEdited = false;
    const allRows = [];
    const picked = [];
    const onChange = (event) => { if (event.target.matches?.(`table ${CHECKBOX}`)) selectionEdited = true; };
    const check = () => {
      if (!sameView() || selectionEdited || selectionTotal(root) !== expected) throw new Error('搜索、筛选或勾选已变化，未更新清单。');
    };

    async function move(label, target) {
      const button = unique(root, `button[aria-label="${label}"]`, enabled);
      if (!button) throw new Error('找不到官网分页按钮，未更新清单。');
      let previous = '';
      let stableSince = 0;
      button.click();
      moved = true;
      page = await waitFor(() => {
        if (!sameView()) throw new Error('搜索或筛选已变化，未更新清单。');
        const candidate = pagedRows();
        if (!candidate || candidate.total !== origin.total || !target(candidate) || candidate.signature === page.signature) return null;
        const snapshot = JSON.stringify(candidate);
        if (previous !== snapshot) { previous = snapshot; stableSince = Date.now(); }
        return Date.now() - stableSince >= 180 ? candidate : null;
      }, navigationSignal, '官网分页未稳定，未更新清单。', 5000);
    }

    root.addEventListener('change', onChange, true);
    try {
      signal.throwIfAborted();
      if (page.start !== 1 && page.jobs.filter((job) => job.checked).length !== expected) {
        await move('First page', (candidate) => candidate.start === 1);
      }
      while (true) {
        signal.throwIfAborted();
        check();
        allRows.push(...page.jobs);
        picked.push(...page.jobs.filter((job) => job.checked));
        progress?.(picked.length, expected);
        if (picked.length >= expected || page.end === page.total) break;
        const nextStart = page.end + 1;
        await move('Next page', (candidate) => candidate.start === nextStart);
      }
      if (picked.length !== expected) {
        throw new Error(`官网已勾选 ${expected} 项，当前筛选下找到 ${picked.length} 项。请清空搜索并检查状态筛选，再重新收集。`);
      }
    } finally {
      try {
        if (moved && sameView()) {
          page = pagedRows() || page;
          while (page.start !== origin.start) {
            const backwards = page.start > origin.start;
            const edge = backwards ? page.start - 1 : page.end + 1;
            await move(backwards ? 'Previous page' : 'Next page', (candidate) =>
              (backwards ? candidate.end : candidate.start) === edge);
          }
        }
      } finally {
        root.removeEventListener('change', onChange, true);
      }
    }
    signal.throwIfAborted();
    check();
    const counts = new Map();
    for (const job of allRows) counts.set(nameKey(job), (counts.get(nameKey(job)) || 0) + 1);
    const jobs = picked.filter((job) => statusActions.has(job.status) && job.name && job.modified && counts.get(nameKey(job)) === 1)
      .map(({ name, modified, status }) => ({ name, modified, status }));
    return { jobs, total: expected, skipped: expected - jobs.length };
  }

  function siteWarning() {
    const surfaces = [...document.querySelectorAll('[role="alert"], mat-snack-bar-container, [role="alertdialog"]')];
    if (surfaces.some((surface) => visible(surface) && /too many requests|rate limit|try again later|quota exceeded/i.test(text(surface)))) {
      throw Object.assign(new Error('官网提示暂时无法继续，请查看该标签。'), { code: 'SERVER_LIMIT' });
    }
  }

  async function waitFor(read, signal, message, timeout = 15000) {
    const end = Date.now() + timeout;
    while (true) {
      signal.throwIfAborted();
      siteWarning();
      const result = read();
      if (result) return result;
      if (Date.now() >= end) break;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    signal.throwIfAborted();
    throw Object.assign(new Error(message), { code: 'WAIT_TIMEOUT' });
  }

  function allResultsVisible() {
    const range = text(document.querySelector(RANGE));
    const parts = /^(\d+)\s*[–\x2d]\s*(\d+) of (\d+)$/.exec(range);
    return parts && Number(parts[1]) === 1 && Number(parts[2]) === Number(parts[3]) &&
      historyRows().length === Number(parts[3]);
  }

  function previewDialog() {
    const dialogs = shownDialogs().filter((dialog) =>
      visibleJobActions(dialog).some((button) => text(button) === 'Go back and edit this job'));
    return dialogs.length === 1 ? dialogs[0] : null;
  }

  function previewNameField(dialog) {
    return unique(dialog, 'input', (input) => {
      if (input.type !== 'text' || !visible(input)) return false;
      const labelledBy = clean(input.getAttribute('aria-labelledby')).split(' ').filter(Boolean)
        .map((id) => text(document.getElementById(id))).join(' ');
      const name = labelledBy || input.getAttribute('aria-label') || Array.from(input.labels || [], text).join(' ') ||
        text(input.closest('mat-form-field')?.querySelector('mat-label'));
      return /^job name\s*\*?$/i.test(clean(name));
    });
  }

  async function verifiedPreview(button, job, signal) {
    let observed;
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      button.click();
      const dialog = await waitFor(previewDialog, signal, '未找到预览窗口。');
      observed = undefined;
      try {
        return await waitFor(() => {
          if (!dialog.isConnected) throw new Error('预览窗口已关闭，未能核对任务。');
          observed = previewNameField(dialog)?.value.trim();
          return observed === job.name ? dialog : null;
        }, signal, '等待预览任务名超时。', 4500);
      } catch (error) {
        if (error.code !== 'WAIT_TIMEOUT') throw error;
      }

      const back = unique(dialog, 'button', (item) => enabled(item) && text(item) === 'Go back and edit this job');
      if (!back) throw new Error('无法核对任务名或关闭预览。请核对该标签，不要提交。');
      back.click();
      await waitFor(() => !dialog.isConnected, signal, '未能确认错误预览已关闭，请查看该标签。', 4500);
      if (attempt === 0) {
        // Reopen at most once, after the stale preview has closed, without reloading the draft.
        button = await waitFor(() => !shownDialogs().length && applyPreview(), signal,
          '第一次预览未通过核对，无法重新打开。', 4500);
      }
    }
    throw new Error(observed ? `预览中的任务名不匹配（官网显示：${observed}），已退出预览。` :
      '预览中的 Job name 为空或无法读取，已退出预览。');
  }

  function seedSwitch(dialog) {
    return unique(dialog, '[role="switch"], mat-slide-toggle input[type="checkbox"]', (element) => {
      const names = [element.getAttribute('aria-label'), ...Array.from(element.labels || [], text),
        text(element.closest('mat-slide-toggle')?.querySelector('label'))];
      const ids = clean(element.getAttribute('aria-labelledby')).split(' ').filter(Boolean);
      names.push(ids.map((id) => text(document.getElementById(id))).join(' '));
      return visible(element) && names.some((name) => /^seed$/i.test(clean(name)));
    });
  }

  function autoSeed(dialog) {
    const control = seedSwitch(dialog);
    const state = control?.type === 'checkbox' ? control.checked : control?.getAttribute('aria-checked');
    const fields = [...dialog.querySelectorAll('input')].flatMap((input) =>
      visible(input) ? [input.value, input.placeholder, input.getAttribute('aria-label')] : []);
    const autoLabel = fields.some((value) => /^seed\s*:\s*auto$/i.test(clean(value))) ||
      /(?:^|\s)seed\s*:\s*auto(?:\s|$)/i.test(text(dialog));
    return autoLabel && state !== true && state !== 'true';
  }

  function quota(root) {
    const values = Array.from(text(root).matchAll(/\bRemaining jobs:\s*(\d+)(?![\d,.])/g), (match) => Number(match[1]));
    return values.length && values.every(Number.isSafeInteger) ? Math.min(...values) : null;
  }

  const manualSeedOn = (control) => control.type === 'checkbox' ? control.checked : control.getAttribute('aria-checked') === 'true';
  const otherStates = new Set(['edit_document', 'rocket_launch', 'error', 'error_outline', 'warning']);
  const provedRun = (item) => ['progress_activity', 'check_circle'].includes(item.status) || item.running;

  function namedHistory(name) {
    return historyRows().map((row) => {
      const cell = row.querySelector('.mat-column-status');
      return { ...identity(row), running: !!cell.querySelector('mat-progress-spinner, mat-spinner, [role="progressbar"]') };
    }).filter((row) => row.name === name && row.modified);
  }

  function historyRunFilters() {
    const keep = new Set(['Completed', 'In progress']);
    const expected = [...keep, 'Saved draft', 'Examples', 'Failed'];
    const options = [...document.querySelectorAll('mat-chip-option [role="option"]')].filter(visible);
    const choices = expected.map((label) => {
      const matches = options.filter((option) => option.innerText.trim().split('\n').at(-1).trim() === label);
      if (matches.length !== 1 || !['true', 'false'].includes(matches[0].getAttribute('aria-selected'))) return null;
      return { option: matches[0], value: String(keep.has(label)) };
    });
    if (choices.some((choice) => !choice)) return null;
    for (const { option, value } of choices) if (option.getAttribute('aria-selected') !== value) option.click();
    return () => choices.every(({ option, value }) => option.getAttribute('aria-selected') === value) &&
      ![...document.querySelectorAll('gdm-af-history [role="progressbar"], gdm-af-history mat-progress-bar')]
        .some((indicator) => !indicator.closest('table') && visible(indicator));
  }

  async function submissionReceipt(dialog, job, remaining, before, signal) {
    function readReceipt() {
      if (dialog.isConnected) return null;
      const after = quota(document.body);
      if (after === null || after >= remaining) return null;
      const unmatched = new Map(before);
      const newRows = namedHistory(job.name).filter((row) => {
        if (otherStates.has(row.status)) return false;
        const count = unmatched.get(row.modified) || 0;
        if (count) unmatched.set(row.modified, count - 1);
        return !count;
      });
      return newRows.length ? { after, newRows } : null;
    }
    const message = '官网未同时确认新任务和额度变化。';
    const receipt = await waitFor(readReceipt, signal, message, 25000);
    if (receipt.newRows.some(provedRun)) return receipt.after;

    // Some UI versions render a running job without a recognised status icon.
    // Confirm its membership in the site's own Completed / In progress filters.
    const filtersReady = historyRunFilters();
    if (!filtersReady) throw new Error('已发现新记录，但无法确认官网任务状态。');
    let since = null;
    return (await waitFor(() => {
      const value = filtersReady() && readReceipt();
      if (!value) { since = null; return null; }
      since ??= Date.now();
      return Date.now() - since >= 400 ? value : null;
    }, signal, message, 8000)).after;
  }

  async function submitPreview(dialog, job, seed, needed, signal, onClick) {
    const matchesPreview = () => previewDialog() === dialog && previewNameField(dialog)?.value.trim() === job.name;
    const validQuota = (value) => Number.isSafeInteger(value) && value >= needed;
    siteWarning();
    signal.throwIfAborted();
    if (!Number.isSafeInteger(needed) || needed < 1 || !matchesPreview()) throw new Error('已核对的预览不再匹配，未提交。');
    if (seed !== 'auto' && (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED)) throw new Error('Seed 超出允许范围，未提交。');
    if (!validQuota(quota(dialog))) throw Object.assign(new Error('无法核对剩余额度，或额度不足以提交所选清单。'), { code: 'SUBMIT_QUOTA' });

    const control = seedSwitch(dialog);
    const number = unique(dialog, 'input[type="number"]', visible);
    if (!control || !number) throw new Error('无法识别官网 Seed 控件，未提交。');
    const modeVerified = () => seed === 'auto' ?
      !manualSeedOn(control) && number.disabled && autoSeed(dialog) :
      manualSeedOn(control) && enabled(number) && number.validity.valid && number.valueAsNumber === seed;
    if (seed === 'auto') {
      if (!modeVerified()) throw new Error('预览已不是 Seed: Auto，未提交。');
    } else {
      if (!manualSeedOn(control) && enabled(control)) control.click();
      await waitFor(() => matchesPreview() && manualSeedOn(control) && enabled(number), signal, '无法启用手动 Seed，未提交。', 4000);
      number.value = String(seed);
      number.dispatchEvent(new Event('input', { bubbles: true }));
      number.dispatchEvent(new Event('change', { bubbles: true }));
    }

    const button = await waitFor(() => matchesPreview() && modeVerified() && unique(dialog, 'button', (item) =>
      enabled(item) && text(item) === 'Confirm and submit job'), signal, '无法复核 Seed 或官网提交按钮，未提交。', 4000);
    const remaining = quota(dialog);
    const search = unique(document, SEARCH, enabled);
    if (!validQuota(remaining)) throw Object.assign(new Error('剩余额度不足，未提交此项。'), { code: 'SUBMIT_QUOTA' });
    if (search?.value !== job.name || !allResultsVisible() || !historyRows().some((row) => key(identity(row)) === key(job))) {
      throw new Error('官网 History 已变化，未提交。');
    }
    const before = new Map();
    for (const row of namedHistory(job.name)) {
      if (row.status !== 'edit_document') before.set(row.modified, (before.get(row.modified) || 0) + 1);
    }
    signal.throwIfAborted();
    if (!matchesPreview() || !modeVerified() || !enabled(button)) throw new Error('预览已变化，未提交。');
    onClick();
    button.click();

    return submissionReceipt(dialog, job, remaining, before, signal);
  }

  async function prepare(job, signal) {
    const action = statusActions.get(job.status);
    if (!action) throw new Error('该任务状态不支持批量预览。');
    const search = await waitFor(() => unique(document, SEARCH, enabled), signal,
      '未找到 History 搜索框。请检查登录状态或官网界面。');
    if (shownDialogs().length) throw new Error('标签已存在弹窗，未继续操作。');

    search.value = job.name;
    search.dispatchEvent(new Event('input', { bubbles: true }));
    let stableSince = 0;
    let stableRow;
    const row = await waitFor(() => {
      const matches = historyRows().filter((candidate) => nameKey(identity(candidate)) === nameKey(job));
      if (search.value !== job.name || !allResultsVisible() || matches.length !== 1 || key(identity(matches[0])) !== key(job)) {
        stableRow = undefined;
        return null;
      }
      if (stableRow !== matches[0]) {
        stableRow = matches[0];
        stableSince = Date.now();
      }
      return Date.now() - stableSince >= 600 ? stableRow : null;
    }, signal, '未能唯一匹配该任务：同状态重名、已变更，或搜索结果跨页。');

    const options = unique(row, '.mat-column-options button[aria-haspopup="menu"]', enabled);
    if (!options) throw new Error('任务操作菜单无法识别。');
    options.click();
    const open = await waitFor(() => unique(document, '[role="menuitem"]', (entry) =>
      enabled(entry) && text(entry.querySelector('.mat-mdc-menu-item-text') ?? entry) === action),
    signal, `菜单里没有找到唯一的 ${action}。`);
    const previous = new Set(editorControls());
    open.click();

    // The menu can close while a request is still loading and the old editor remains enabled.
    const button = await waitFor(() => {
      const controls = editorControls();
      return controls.length && controls.every((control) => !previous.has(control)) &&
        !visible(open) && !shownDialogs().length && applyPreview();
    }, signal, '编辑器没有加载新任务，未点击预览。');
    const dialog = await verifiedPreview(button, job, signal);

    if (!autoSeed(dialog)) {
      const seed = seedSwitch(dialog);
      if (seed && enabled(seed) && (seed.checked || seed.getAttribute('aria-checked') === 'true')) seed.click();
      await waitFor(() => autoSeed(dialog), signal, '无法确认 Seed: Auto，请手动检查该标签。', 4000);
    }
    return dialog;
  }

  let worker;
  let stopped = false;
  let prepared;
  let submissionAttempted = false;
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (sender.id !== chrome.runtime.id || sender.tab) return;
      if (message.action === 'worker-stop') {
        stopped = true;
        worker?.abort();
        reply({ ok: true });
      }
      if (!['worker-prepare', 'worker-submit'].includes(message.action)) return;
      if (worker || stopped || submissionAttempted) {
        reply({ ok: false, code: 'SUBMIT_BLOCKED', error: '此标签正在处理、已停止或已经尝试提交。' });
        return;
      }
      if (message.action === 'worker-submit' && (!prepared || prepared.key !== key(message.job))) {
        reply({ ok: false, code: 'SUBMIT_BLOCKED', error: '该标签没有对应的已核对预览，未提交。' });
        return;
      }
      worker = new AbortController();
      const task = message.action === 'worker-prepare' ? prepare(message.job, worker.signal).then((dialog) => {
        prepared = { key: key(message.job), dialog };
        return { ok: true };
      }) : submitPreview(prepared.dialog, message.job, message.seed, message.needed, worker.signal,
        () => { submissionAttempted = true; }).then((remaining) => ({ ok: true, remaining }));
      task.then((result) => {
        worker = undefined;
        reply(result);
      }, (error) => {
        worker = undefined;
        reply({ ok: false, error: error.message, code: submissionAttempted ? 'SUBMIT_UNCERTAIN' : error.code || 'SUBMIT_BLOCKED' });
      });
      return true;
    });
  }

  return { selected, selectPage, collectAllChecked, key, prepare, submitPreview, MAX_SEED };
})();
