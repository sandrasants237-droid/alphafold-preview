const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const expectFailure = async (promise, expected) => {
  const result = await promise.then(() => '', (error) => error.message);
  assert(result.includes(expected), `Expected error ${expected}; got ${result}`);
};
const runPreview = (job) => afSite.prepare(job, new AbortController().signal);
const log = [];
const pass = (label) => log.push(`PASS ${label}`);

async function test() {
  setup([toy, more, complete, pending], { initial: more, loadDelay: 900 });
  const picked = afSite.selected();
  assert(picked.jobs.length === 3 && picked.skipped === 1, 'Draft and completed jobs should be picked, not pending jobs');
  await runPreview(toy);
  assert(opened === 1 && prepared === 1 && usedAction === 'Open draft' && overlay.querySelector('input').value === toy.name, 'Wrong preview');
  pass('stale editor is not previewed; waits for delayed draft and checks name and Auto');

  setup([toy], { titleDelay: 900 });
  await runPreview(toy);
  assert(prepared === 1 && overlay.querySelector('input').value === toy.name, 'Name rendering caused an unnecessary retry');
  pass('preview waits for the real Job name field to appear and populate');

  setup([toy], { stalePreview: true });
  await runPreview(toy);
  assert(opened === 1 && prepared === 2 && overlay.querySelector('input').value === toy.name, 'Did not safely reopen the preview');
  pass('stale first dialog is closed and reopened once on the same editor');

  setup([complete, { ...complete, status: 'edit_document' }, { ...pending, checked: false }],
    { initial: complete, loadDelay: 380 });
  const previousEntity = editor.firstElementChild;
  await runPreview(complete);
  assert(editor.firstElementChild !== previousEntity && usedAction === 'Clone and reuse' &&
    overlay.querySelector('input').value === complete.name, 'Wrong completed preview or stale editor with the same name');
  pass('completed job uses Clone and reuse even if a draft shares its name');

  setup([toy], { initial: toy, neverLoads: true });
  await expectFailure(runPreview(toy), '编辑器没有加载新任务');
  assert(opened === 1 && prepared === 0, 'Preview clicked despite editor never loading');
  pass('no editor refresh rejects stale content even if the name matches');

  setup([complete]);
  await expectFailure(runPreview(pending), '不支持');
  assert(opened === 0, 'An unsupported job reached the menu');
  pass('unsupported status does not open a job');

  setup([toy, { ...complete, checked: false }, { ...pending, checked: false }]);
  const all = await afSite.selectPage();
  assert(all.jobs.length === 2 && all.skipped === 1 && selectedByHeader === 1, 'Official check-all did not select this page');
  await afSite.selectPage();
  assert(selectedByHeader === 1, 'Already selected page was toggled off');
  pass('official table checkbox selects this page without toggling an already selected page');

  setup([{ ...toy, checked: false }]);
  const moving = afSite.selectPage();
  setup([{ ...more, checked: false }]);
  await expectFailure(moving, '页面已变化');
  pass('page change does not capture another page by mistake');

  const crossPage = Array.from({ length: 34 }, (_, index) => ({ ...toy, name: `Cross-page job ${index + 1}`,
    checked: index < 28 && index % 10 !== 1 }));
  const checkedNames = crossPage.filter((job) => job.checked).map((job) => job.name);
  setup(crossPage, { pageSize: 10, startPage: 1, pageDelay: 380, inlineCount: true });
  assert(afSite.selected().jobs.length === 9 && checkedNames.length === 25, 'Fixture did not distribute 25 selections');
  const cross = await afSite.collectAllChecked(new AbortController().signal);
  assert(cross.total === 25 && cross.jobs.map((x) => x.name).join('|') === checkedNames.join('|'), 'Cross-page scan missed or invented selections');
  assert(pageIndex === 1 && selectedByHeader === 0, 'Scan failed to restore page or clicked select-all');
  pass('reads all 25 prior checks with delayed pagination and restores the starting page');

  setup(crossPage, { pageSize: 10, startPage: 1, extraSelected: 1 });
  await expectFailure(afSite.collectAllChecked(new AbortController().signal), '当前筛选下找到 25 项');
  assert(pageIndex === 1, 'Failed scan did not restore page');
  pass('refuses a partial cross-page collection when filters hide a selected item');

  setup(crossPage, { pageSize: 10, startPage: 1 });
  const stopScan = new AbortController();
  await expectFailure(afSite.collectAllChecked(stopScan.signal, () => stopScan.abort()), 'aborted');
  assert(pageIndex === 1 && selectedByHeader === 0, 'Cancelled scan modified selection or left the starting page');
  pass('cancelled scan restores the page without touching checkboxes');

  setup(crossPage, { pageSize: 10 });
  await expectFailure(afSite.collectAllChecked(new AbortController().signal, (found) => {
    if (found !== 9) return;
    const rowChecks = body.querySelectorAll('input');
    rowChecks[0].click();
    rowChecks[1].click();
  }), '勾选已变化');
  pass('changing which rows are checked is detected even if total does not change');

  setup([{ ...toy }, { ...more, status: 'progress_activity' }, { ...toy, modified: '2026-11-26 08:05' }, complete], { pageSize: 2 });
  const ambiguous = await afSite.collectAllChecked(new AbortController().signal);
  assert(ambiguous.total === 4 && ambiguous.skipped === 3 && ambiguous.jobs[0]?.name === complete.name,
    'Scan did not reject unsupported and same-status duplicate selections across pages');
  pass('cross-page scan reports unsupported selections and duplicate names');

  setup([toy], { manual: true });
  await runPreview(toy);
  assert(overlay.querySelector('[role=switch]').getAttribute('aria-checked') === 'false', 'Seed not switched to Auto');
  pass('manual seed switched to Auto');

  setup([toy], { manual: true, stuck: true });
  await expectFailure(runPreview(toy), 'Seed: Auto');
  pass('unverified Auto not reported ready');

  setup([toy], { wrong: true, decoy: toy.name });
  await expectFailure(runPreview(toy), '任务名不匹配');
  assert(prepared === 2 && !overlay.querySelector('[role=dialog]'), 'Wrong preview left open or retried more than once');
  pass('wrong Job name is rejected even when a different field has the expected value');

  setup([toy, { ...toy, modified: '2026-11-26 08:05' }]);
  assert(afSite.selected().jobs.length === 0, 'Ambiguous drafts collected');
  await expectFailure(runPreview(toy), '未能唯一匹配');
  assert(opened === 0, 'Ambiguous draft opened');
  pass('duplicate names rejected even with distinct timestamps');

  setup([toy], { hidden: 1 });
  await expectFailure(runPreview(toy), '搜索结果跨页');
  assert(opened === 0, 'Potential hidden duplicates not blocked');
  pass('partial result page rejected');

  setup([toy]);
  const cancel = new AbortController();
  const aborted = afSite.prepare(toy, cancel.signal);
  cancel.abort();
  await expectFailure(aborted, 'aborted');
  assert(opened === 0, 'Open draft happened after cancellation');
  pass('cancellation prevents opening drafts');

  const many = Array.from({ length: 30 }, (_, index) => ({ ...toy, checked: false,
    status: index % 4 ? 'check_circle' : 'edit_document', name: `Fixture job ${index + 1}` }));
  const button = (label) => [...panelRoot.querySelectorAll('button')].find((item) => item.textContent === label);
  setup(many.slice(0, 10));
  let active = 0;
  let peak = 0;
  let sequence = 0;
  let focused;
  const processed = [];
  fakeApi = async (message) => {
    if (message.action === 'create') return { ok: true, tabId: ++sequence };
    if (message.action === 'focus') focused = message.tabId;
    if (message.action === 'prepare') {
      peak = Math.max(++active, peak);
      await delay(20);
      processed.push(message.job);
      active--;
    }
    return { ok: true };
  };
  for (const listener of listeners) listener({ action: 'show' }, { id: 'fixture' }, () => {});
  const collectPage = async () => {
    button('全选并收集本页').click();
    while (button('全选并收集本页').disabled) await delay(35);
  };
  await collectPage();
  setup(many.slice(10, 20));
  await collectPage();
  button('收集本页勾选').click();
  setup(many.slice(20));
  await collectPage();
  button('开始预览').click();
  while (button('清空').disabled) await delay(35);
  assert(processed.length === many.length && new Set(processed.map((job) => job.name)).size === many.length, '30 unique jobs were not processed');
  assert(processed.every((job) => many.some((expected) => expected.name === job.name && expected.status === job.status)), 'Status did not reach the worker');
  assert(peak === 2 && sequence === 30, 'Unexpected tab count or concurrency');
  assert(panelRoot.querySelectorAll('[data-state=ready]').length === 30, 'Ready UI did not report 30 jobs');
  button('查看').click();
  assert(focused === 1, 'View did not focus the worker tab');
  panelRoot.querySelector('header button').click();
  assert(getComputedStyle(panelRoot.host).display === 'none', 'Hidden panel remains visible');
  for (const listener of listeners) listener({ action: 'show' }, { id: 'fixture' }, () => {});
  assert(!panelRoot.host.hidden, 'Panel did not reopen');
  pass('three pages, 30 previews, two workers, view and toggle panel');

  button('清空').click();
  setup([toy]);
  button('收集本页勾选').click();
  setup(crossPage, { pageSize: 10, startPage: 1 });
  button('收集所有勾选').click();
  while (button('清空').disabled) await delay(35);
  assert([...panelRoot.querySelectorAll('section li strong')].map((item) => item.textContent).join('|') === checkedNames.join('|'),
    'Synchronization retained an unchecked job or missed checked jobs');
  button('开始预览').click();
  while (button('清空').disabled) await delay(35);
  const previewToggle = panelRoot.querySelector('.actions label input');
  const crossSubmissions = [];
  fakeApi = async (message) => {
    if (message.action === 'submit') crossSubmissions.push(message);
    return { ok: true, remaining: 30 - crossSubmissions.length };
  };
  previewToggle.click();
  assert(crossSubmissions.length === 0, 'Opt-in checkbox alone dispatched a submission');
  button('一键提交 25 项').click();
  while (button('清空').disabled) await delay(35);
  assert(!panelRoot.querySelector('dialog') && crossSubmissions.map(({ job }) => job.name).join('|') === checkedNames.join('|') &&
    crossSubmissions.every((message) => message.seed === 'auto'), 'One click did not submit exactly the 25 checked tasks in order');
  pass('one click dispatches all 25 checked tasks, with Auto and no second confirmation');

  button('清空').click();
  setup([toy, more]);
  button('收集本页勾选').click();
  fakeApi = async ({ action }) => action === 'create' ? { ok: true, tabId: ++sequence } :
    { ok: false, error: '预览中的任务名不匹配，已退出该预览。' };
  button('开始预览').click();
  while (button('清空').disabled) await delay(35);
  assert(panelRoot.querySelector('[role=status]').textContent.includes('连续两项未成功预览'), 'Local failures appear as a server warning');
  pass('two preview failures are not reported as a server limit');

  button('清空').click();
  setup([toy]);
  button('收集本页勾选').click();
  fakeApi = async ({ action }) => action === 'create' ? { ok: true, tabId: ++sequence } :
    { ok: false, error: '官网提示暂时无法继续。', code: 'SERVER_LIMIT' };
  button('开始预览').click();
  while (button('清空').disabled) await delay(35);
  assert(panelRoot.querySelector('[role=status]').textContent.includes('官网提示'), 'Server warning did not pause immediately');
  pass('explicit server limit pauses immediately and is reported separately');

  assert(submitted === 0, 'An automated step clicked the official submit button');
  pass('default preview-only workflow produces zero submission clicks');

  const commit = (dialog, job, seed, needed = 1) =>
    afSite.submitPreview(dialog, job, seed, needed, new AbortController().signal, () => {});
  setup([toy], { quota: 2, partialReceipt: true });
  let dialog = await runPreview(toy);
  await expectFailure(commit(dialog, toy, 'auto', 3), '额度不足');
  await expectFailure(commit(dialog, more, 'auto'), '不再匹配');
  await expectFailure(commit(dialog, toy, 4294967296), '超出允许范围');
  dialog.querySelector('[role=switch]').click();
  await expectFailure(commit(dialog, toy, 'auto'), '不是 Seed: Auto');
  assert(submitted === 0, 'A preflight failure clicked submit');
  dialog.querySelector('[role=switch]').click();
  assert(await commit(dialog, toy, 'auto', 2) === 1 && submitted === 1 && lastSeed === 'auto', 'Auto did not produce a confirmed run');
  pass('checks identity, seed and quota; recognises an Auto receipt even after filter reset');

  setup([toy]);
  dialog = await runPreview(toy);
  assert(await commit(dialog, toy, 0) === 29 && submitted === 2 && lastSeed === 0, 'Manual seed 0 was not applied');
  pass('numeric Seed uses the website switch and field, including zero');

  setup([toy], { noReceipt: true });
  dialog = await runPreview(toy);
  await expectFailure(commit(dialog, toy, 'auto'), '官网未同时确认');
  assert(submitted === 3, 'Missing result retried the submit click');
  pass('closed dialog without new History row and lower quota is not success');

  setup([toy], { receiptStatus: '', receiptCategory: 'In progress', spinnerReceipt: true });
  dialog = await runPreview(toy);
  assert(await commit(dialog, toy, 'auto') === 29 && submitted === 4, 'Spinner-based progress was not recognised');
  pass('spinner-only In progress row can confirm acceptance');

  setup([toy], { receiptStatus: 'unrecognised-icon', receiptCategory: 'In progress' });
  dialog = await runPreview(toy);
  assert(await commit(dialog, toy, 'auto') === 29 && submitted === 5 && filters.size === 2, 'Official status filter did not verify the new row');
  pass('unknown icon falls back to the official Completed and In progress filters');

  setup([toy], { receiptStatus: 'unrecognised-icon', receiptCategory: 'Failed' });
  dialog = await runPreview(toy);
  await expectFailure(commit(dialog, toy, 'auto'), '官网未同时确认');
  assert(submitted === 6, 'A failed job was retried');
  pass('unknown icon on a Failed row does not permit the batch to continue');

  const dispatchWorker = (action, args) => new Promise((resolve) => {
    for (const listen of listeners) listen({ action, ...args }, { id: 'fixture' }, resolve);
  });
  setup([toy]);
  const prior = await dispatchWorker('worker-submit', { job: toy, seed: 'auto', needed: 1 });
  assert(!prior.ok && submitted === 6, 'Worker submitted without creating a verified preview');
  assert((await dispatchWorker('worker-prepare', { job: toy })).ok, 'Worker could not prepare the job');
  const receipt = await dispatchWorker('worker-submit', { job: toy, seed: 999, needed: 1 });
  assert(receipt.ok && receipt.remaining === 29 && submitted === 7 && lastSeed === 999, 'Worker did not submit confirmed job');
  assert(!(await dispatchWorker('worker-submit', { job: toy, seed: 999, needed: 1 })).ok && submitted === 7,
    'Second request duplicated the submission');
  pass('worker requires its own preview, submits once, and returns a receipt');

  button('清空').click();
  const batch = [toy, more, complete, { ...toy, name: 'Excluded item' }];
  setup(batch);
  button('收集本页勾选').click();
  let submitActive = 0;
  const submissionMessages = [];
  fakeApi = async (message) => {
    if (message.action === 'create') return { ok: true, tabId: ++sequence };
    if (message.action === 'submit') {
      assert(++submitActive === 1, 'Submission started before prior result');
      submissionMessages.push(message);
      await delay(35);
      submitActive--;
      return { ok: true, remaining: 30 - submissionMessages.length };
    }
    return { ok: true };
  };
  button('开始预览').click();
  while (button('清空').disabled) await delay(35);
  const submitToggle = panelRoot.querySelector('.actions label input');
  const seedMode = panelRoot.querySelector('select');
  assert(!submitToggle.checked && seedMode.value === 'auto' && submissionMessages.length === 0, 'Submit is not opt-in with Auto default');
  button('一键提交 4 项').click();
  assert(submissionMessages.length === 0, 'Disabled one-click button dispatched submissions');
  submitToggle.click();
  assert(submissionMessages.length === 0, 'Opt-in alone dispatched submissions');

  seedMode.value = 'sequence';
  seedMode.dispatchEvent(new Event('change', { bubbles: true }));
  panelRoot.querySelector('input[aria-label="提交 Excluded item"]').click();
  const startSeed = panelRoot.querySelector('input[type=number]');
  startSeed.value = String(afSite.MAX_SEED);
  button('一键提交 3 项').click();
  assert(submissionMessages.length === 0, 'Overflowing seeds caused a submission');
  startSeed.value = '997';
  button('一键提交 3 项').click();
  while (button('清空').disabled) await delay(35);
  assert(submissionMessages.map((x) => x.seed).join(',') === '997,998,999' &&
    submissionMessages.map((x) => x.needed).join(',') === '3,2,1', 'Wrong submitted seeds or quota requirements');
  assert(!submitToggle.checked && panelRoot.querySelectorAll('[data-state=submitted]').length === 3, 'Ready and submitted states are not separated');
  pass('opt-in, excluded job, unique seeds 997 to 999 and no repeated confirmation');

  button('清空').click();
  setup([ { ...toy, name: 'Stop job one' }, { ...toy, name: 'Stop job two' } ]);
  button('收集本页勾选').click();
  let stoppedCount = 0;
  fakeApi = async ({ action }) => {
    if (action === 'create') return { ok: true, tabId: ++sequence };
    if (action === 'submit') { stoppedCount++; await delay(100); }
    return { ok: true, remaining: 28 };
  };
  button('开始预览').click();
  while (button('清空').disabled) await delay(35);
  submitToggle.click();
  button('一键提交 2 项').click();
  button('停止').click();
  while (button('清空').disabled) await delay(35);
  assert(stoppedCount === 1 && panelRoot.querySelectorAll('[data-state=ready]').length === 1, 'Stop sent the next task');
  pass('stop after a direct click waits for the current answer and sends no further tasks');

  button('清空').click();
  setup([toy, more, complete, { ...toy, name: 'New item one' }, { ...toy, name: 'New item two' }]);
  button('收集本页勾选').click();
  let unclear = 0;
  fakeApi = async ({ action }) => {
    if (action === 'create') return { ok: true, tabId: ++sequence };
    if (action === 'submit') {
      unclear++;
      return { ok: false, code: 'SUBMIT_UNCERTAIN', error: 'No receipt' };
    }
    return { ok: true };
  };
  button('开始预览').click();
  while (button('清空').disabled) await delay(35);
  submitToggle.click();
  button('一键提交 2 项').click();
  while (button('清空').disabled) await delay(35);
  assert(unclear === 1 && submitToggle.disabled && panelRoot.querySelectorAll('[data-state=uncertain]').length === 1 &&
    panelRoot.querySelectorAll('[data-state=ready]').length === 1,
    'Uncertain job did not block further submissions');
  pass('uncertain submission stops the batch and cannot be retried on the same panel');
}

test().then(() => {
  document.querySelector('#report').textContent = [...log, 'ALL TESTS PASSED'].join('\n');
}, (error) => {
  document.querySelector('#report').textContent = [...log, `FAIL ${error.message}`].join('\n');
});
