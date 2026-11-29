/* global afSite, chrome */
(() => {
  const LIMIT = 50;
  const CONCURRENCY = 2;
  const jobs = new Map();
  const attemptedJobs = new Set();
  const attemptedSeeds = new Set();
  let host;
  let view;
  let selecting = false;
  let scan;
  let running = false;
  let stopping = false;
  let submitting = false;
  let submissionUncertain = false;
  let failureStreak = 0;

  const submitCandidates = () => [...jobs.values()].filter((job) => job.state === 'ready' && job.include !== false);
  const jobIdentity = ({ name, modified, status }) => ({ name, modified, status });
  const finished = (job) => job.state === 'submitted' || job.state === 'uncertain';

  function el(tag, label) {
    const node = document.createElement(tag);
    if (label) node.textContent = label;
    return node;
  }

  function say(message) {
    view.message.textContent = message;
  }

  function render() {
    const items = [...jobs.values()];
    const count = (state) => items.filter((job) => job.state === state).length;
    view.count.textContent = `共 ${items.length} 项 · 已预览 ${count('ready')} · 已提交 ${count('submitted')} · 待预览 ${count('queued') + count('working')} · 异常 ${count('error') + count('uncertain')}`;
    view.collect.disabled = view.selectAll.disabled = view.collectAll.disabled = view.empty.disabled = running || selecting;
    view.start.disabled = running || selecting || !items.some((job) => job.state === 'queued');
    view.stop.disabled = scan ? scan.signal.aborted : !running || stopping;
    const allowed = view.enableSubmit.checked;
    const countSelected = submitCandidates().length;
    view.enableSubmit.disabled = running || selecting || submissionUncertain;
    view.submitOptions.hidden = !allowed;
    view.seedMode.disabled = running;
    view.startSeedLabel.hidden = view.seedMode.value !== 'sequence';
    view.startSeed.disabled = running;
    view.submit.textContent = `一键提交 ${countSelected} 项`;
    view.submit.disabled = !allowed || running || selecting || submissionUncertain || countSelected === 0;
    view.list.replaceChildren(...items.map((job) => {
      const li = el('li');
      const details = el('div');
      const name = el('strong', job.name);
      const labels = { queued: '待预览', working: '正在打开', ready: '已预览 · Auto', sending: '等待官网确认',
        submitted: `已提交 · Seed: ${job.usedSeed === 'auto' ? 'Auto' : job.usedSeed}`, error: job.error, uncertain: job.error };
      const type = job.status === 'edit_document' ? '草稿' : '已完成 · 复用';
      const status = el('small', `${type} · ${labels[job.state]}`);
      status.dataset.state = job.state;
      details.append(name, status);
      if (allowed && job.state === 'ready') {
        const include = el('input');
        include.type = 'checkbox';
        include.checked = job.include !== false;
        include.disabled = running || selecting;
        include.setAttribute('aria-label', `提交 ${job.name}`);
        include.addEventListener('change', () => {
          job.include = include.checked;
          const count = submitCandidates().length;
          view.submit.textContent = `一键提交 ${count} 项`;
          view.submit.disabled = !count || submissionUncertain;
        });
        li.append(include);
      }
      if (job.tabId != null && job.state !== 'working') {
        const open = el('button', '查看');
        open.className = 'secondary';
        open.setAttribute('aria-label', `查看 ${job.name}`);
        open.addEventListener('click', async () => {
          try {
            await send('focus', { tabId: job.tabId });
          } catch (error) {
            say(error.message);
          }
        });
        li.append(details, open);
      } else {
        li.append(details);
      }
      if (!running && !selecting) {
        const remove = el('button', '×');
        remove.className = 'icon';
        remove.title = '从清单移除';
        remove.setAttribute('aria-label', `移除 ${job.name}`);
        remove.addEventListener('click', () => { jobs.delete(afSite.key(job)); render(); });
        li.append(remove);
      }
      return li;
    }));
  }

  function collect(selection = afSite.selected()) {
    let added = 0;
    let overflow = 0;
    const existing = [...jobs.values()].filter((job) => !finished(job)).length;
    for (const job of selection.jobs) {
      const key = afSite.key(job);
      if (jobs.has(key) || attemptedJobs.has(key)) continue;
      if (existing + added >= LIMIT) { overflow++; continue; }
      jobs.set(key, { ...job, state: 'queued' });
      added++;
    }
    say(`本页新增 ${added} 项${selection.skipped ? `；跳过 ${selection.skipped} 项（状态不支持或无法区分）` : ''}${overflow ? `；${overflow} 项超过 ${LIMIT} 项上限` : ''}。`);
    render();
  }

  async function selectAll() {
    if (running || selecting) return;
    selecting = true;
    render();
    try {
      collect(await afSite.selectPage());
    } catch (error) {
      say(error.message);
    } finally {
      selecting = false;
      render();
    }
  }

  async function syncChecked() {
    if (running || selecting) return;
    selecting = true;
    scan = new AbortController();
    say('正在读取官网勾选…');
    render();
    try {
      const selection = await afSite.collectAllChecked(scan.signal, (found, expected) => {
        say(`正在读取跨页勾选：${found}/${expected}`);
      });
      const next = selection.jobs.filter((job) => !attemptedJobs.has(afSite.key(job)));
      if (next.length > LIMIT) throw new Error(`已找到 ${next.length} 项，但清单上限为 ${LIMIT} 项。请减少勾选后重试。`);
      const ready = new Map([...jobs].filter(([, job]) => job.state === 'ready'));
      for (const [key, job] of jobs) if (!finished(job)) jobs.delete(key);
      for (const job of next) {
        const key = afSite.key(job);
        jobs.set(key, ready.get(key) || { ...job, state: 'queued' });
      }
      const excluded = selection.jobs.length - next.length;
      say(`已核对官网 ${selection.total} 项，收集 ${next.length} 项${selection.skipped ? `；跳过 ${selection.skipped} 项（状态不支持或重名）` : ''}${excluded ? `；跳过 ${excluded} 项（已尝试提交）` : ''}。`);
    } catch (error) {
      say(scan.signal.aborted ? '已停止跨页收集，原清单未更改。' : error.message);
    } finally {
      scan = undefined;
      selecting = false;
      render();
    }
  }

  async function send(action, data = {}) {
    const reply = await chrome.runtime.sendMessage({ action, ...data });
    if (!reply?.ok) throw Object.assign(new Error(reply?.error || '扩展未收到响应，请刷新官网后重试。'), { code: reply?.code });
    return reply;
  }

  async function stop(reason) {
    stopping = true;
    say(reason);
    render();
    await Promise.allSettled([...jobs.values()].filter((job) => job.state === 'working' && job.tabId != null)
      .map((job) => send('stop', { tabId: job.tabId })));
  }

  function startSubmission() {
    if (running || selecting || submissionUncertain || !view.enableSubmit.checked) return;
    const batch = submitCandidates();
    if (!batch.length) return;
    if (new Set(batch.map((job) => job.name)).size !== batch.length) {
      say('清单中有同名任务，请取消勾选重复项后再提交。');
      return;
    }
    const sequence = view.seedMode.value === 'sequence';
    const start = view.startSeed.valueAsNumber;
    if (sequence && (!view.startSeed.validity.valid || !Number.isInteger(start) || start + batch.length - 1 > afSite.MAX_SEED)) {
      say('递增 Seed 必须为有效整数，且整批不得超出官网允许范围。');
      view.startSeed.focus();
      return;
    }
    const plan = batch.map((job, index) => ({ job, seed: sequence ? start + index : 'auto' }));
    if (sequence && plan.some(({ seed }) => attemptedSeeds.has(seed))) {
      say('这段 Seed 与本页之前提交过的 Seed 重复，请调整起始值。');
      return;
    }
    void submitBatch(plan);
  }

  async function submitBatch(plan) {
    if (running || !view.enableSubmit.checked || submissionUncertain) return;
    running = submitting = true;
    stopping = false;
    let confirmed = 0;
    let remaining;
    let issue;
    try {
      for (const { job, seed } of plan) {
        if (stopping) break;
        const needed = plan.length - confirmed;
        if (remaining != null && remaining < needed) {
          issue = '官网额度已不足以提交剩余清单。';
          break;
        }
        job.state = 'sending';
        say(`正在提交 ${confirmed + 1}/${plan.length}…`);
        render();
        try {
          const reply = await send('submit', { tabId: job.tabId, job: jobIdentity(job), seed, needed });
          if (!Number.isSafeInteger(reply.remaining) || reply.remaining < 0) throw new Error('没有收到完整回执。');
          remaining = reply.remaining;
          job.state = 'submitted';
          job.usedSeed = seed;
          confirmed++;
        } catch (error) {
          if (error.code === 'SUBMIT_QUOTA') {
            job.state = 'ready';
            issue = error.message;
            break;
          }
          submissionUncertain = error.code === 'SUBMIT_UNCERTAIN' || !error.code;
          job.state = submissionUncertain ? 'uncertain' : 'error';
          job.error = submissionUncertain ? `结果未确认，请先核对官网 History，不要重试此项。${error.message}` : error.message;
          issue = job.error;
        }
        if (job.state === 'submitted' || job.state === 'uncertain') {
          attemptedJobs.add(afSite.key(job));
          if (seed !== 'auto') {
            attemptedSeeds.add(seed);
            if (seed < afSite.MAX_SEED) view.startSeed.value = String(seed + 1);
          }
        }
        if (issue) break;
      }
      if (issue) say(`已确认提交 ${confirmed} 项，批次已停止：${issue}`);
      else if (stopping) say(`已停止，已确认提交 ${confirmed} 项。`);
      else say(`官网已确认接收 ${confirmed} 项。`);
    } finally {
      running = submitting = stopping = false;
      view.enableSubmit.checked = false;
      render();
    }
  }

  async function run() {
    if (running || selecting) return;
    running = true;
    stopping = false;
    failureStreak = 0;
    say('正在准备预览…');
    render();

    async function work() {
      while (!stopping) {
        const job = [...jobs.values()].find((item) => item.state === 'queued');
        if (!job) break;
        job.state = 'working';
        render();
        try {
          const { tabId } = await send('create');
          job.tabId = tabId;
          if (stopping) throw new Error('已停止；未继续预览。');
          await send('prepare', { tabId, job: jobIdentity(job) });
          job.state = 'ready';
          failureStreak = 0;
        } catch (error) {
          job.state = 'error';
          job.error = stopping ? '已停止；请查看标签当前状态。' : error.message;
          if (stopping) continue;
          if (error.code === 'SERVER_LIMIT') await stop('已暂停：官网提示暂时无法继续。');
          else if (++failureStreak >= 2) await stop('已暂停：连续两项未成功预览。请查看清单中的原因。');
        }
        render();
      }
    }

    try {
      await Promise.all(Array.from({ length: CONCURRENCY }, work));
      if (!stopping) say('本批预览处理完毕。插件未提交任何任务。');
    } finally {
      running = false;
      stopping = false;
      render();
    }
  }

  function build() {
    host = el('div');
    const root = host.attachShadow({ mode: 'closed' });
    const style = new CSSStyleSheet();
    style.replaceSync(`
      :host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 950; }
      :host([hidden]) { display: none; }
      * { box-sizing: border-box; }
      section { width: min(390px, calc(100vw - 32px)); max-height: min(580px, calc(100dvh - 32px));
        overflow: auto; background: #fff; color: #20282f; border: 1px solid #bec8ce; border-radius: 8px;
        box-shadow: 0 8px 26px #1e2b3b29; font: 14px/1.45 system-ui, sans-serif; }
      header, .actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 10px 12px; }
      header { justify-content: space-between; border-bottom: 1px solid #dae0e3; }
      header strong { font-size: 15px; }
      p { margin: 0; padding: 2px 12px; min-height: 24px; overflow-wrap: anywhere; }
      p[role=status] { color: #4b5964; margin-bottom: 6px; }
      button { font: inherit; cursor: pointer; color: #20323f; background: #fff; border: 1px solid #aebcc4;
        padding: 5px 9px; border-radius: 4px; line-height: 20px; min-height: 32px; }
      button:focus-visible { outline: 2px solid #0c66a5; outline-offset: 2px; }
      button:hover:not(:disabled) { background: #eef4f6; }
      button:disabled { opacity: .48; cursor: default; }
      .primary, .primary:hover:not(:disabled) { color: white; background: #155b55; border-color: #155b55; }
      .primary:hover:not(:disabled) { background: #124c47; }
      .icon { padding: 0; width: 32px; flex-shrink: 0; font-size: 18px; }
      ul { margin: 0; padding: 0; list-style: none; }
      li { display: flex; align-items: start; gap: 7px; padding: 8px 12px; border-top: 1px solid #e0e5e8; }
      li div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
      li small { display: block; color: #4b5964; }
      li small[data-state=ready] { color: #155b55; }
      li small[data-state=submitted] { color: #155b55; }
      li small[data-state=error], li small[data-state=uncertain] { color: #903718; }
      .submit-options { border-top: 1px solid #dae0e3; }
      .submit-options[hidden], label[hidden] { display: none; }
      label { display: inline-flex; align-items: center; gap: 5px; }
      input[type=number], select { max-width: 100%; min-height: 32px; border: 1px solid #aebcc4; border-radius: 4px; font: inherit; }
      input[type=number] { width: 112px; padding: 4px; }
    `);
    root.adoptedStyleSheets = [style];

    const section = el('section');
    section.setAttribute('aria-label', 'AlphaFold 批量预览');
    const title = el('header');
    const close = el('button', '×');
    close.className = 'icon';
    close.title = '隐藏面板';
    close.setAttribute('aria-label', '隐藏面板');
    close.addEventListener('click', () => { host.hidden = true; });
    title.append(el('strong', `AlphaFold 批量预览 · v${chrome.runtime.getManifest().version}`), close);

    const actions = el('div');
    actions.className = 'actions';
    const submitOptions = el('div');
    submitOptions.className = 'actions submit-options';
    const submitToggle = el('label');
    const seedLabel = el('label', 'Seed');
    const startSeedLabel = el('label', '起始值');
    view = {
      collect: el('button', '收集本页勾选'), selectAll: el('button', '全选并收集本页'),
      collectAll: el('button', '收集所有勾选'), start: el('button', '开始预览'),
      stop: el('button', '停止'), empty: el('button', '清空'),
      count: el('p'), message: el('p'), list: el('ul'),
      enableSubmit: el('input'), submitOptions, seedMode: el('select'), startSeed: el('input'), startSeedLabel,
      submit: el('button'),
    };
    view.enableSubmit.type = 'checkbox';
    submitToggle.append(view.enableSubmit, '启用批量提交');
    for (const [value, label] of [['auto', 'Auto（默认）'], ['sequence', '递增（每项不同）']]) {
      const option = el('option', label);
      option.value = value;
      view.seedMode.append(option);
    }
    view.startSeed.type = 'number';
    view.startSeed.min = '0';
    view.startSeed.max = String(afSite.MAX_SEED);
    view.startSeed.step = '1';
    view.startSeed.required = true;
    view.startSeed.value = '1';
    seedLabel.append(view.seedMode);
    startSeedLabel.append(view.startSeed);
    submitOptions.append(seedLabel, startSeedLabel, view.submit);
    view.enableSubmit.addEventListener('change', render);
    view.seedMode.addEventListener('change', render);
    view.submit.className = 'primary';
    view.submit.title = '直接提交选中的已预览任务，将使用账号额度';
    view.submit.addEventListener('click', startSubmission);
    view.message.setAttribute('role', 'status');
    view.start.className = 'primary';
    view.collect.addEventListener('click', () => collect());
    view.selectAll.addEventListener('click', selectAll);
    view.collectAll.addEventListener('click', syncChecked);
    view.start.addEventListener('click', run);
    view.stop.addEventListener('click', () => {
      if (scan) { scan.abort(); say('正在停止跨页收集…'); render(); }
      else void stop(submitting ? '已请求停止；当前提交可能已发出，不再提交下一项。' : '已请求停止；不会再打开新的预览。');
    });
    view.empty.addEventListener('click', () => { jobs.clear(); say('已清空清单。'); render(); });
    actions.append(view.collectAll, view.collect, view.selectAll, view.start, view.stop, view.empty, submitToggle);
    section.append(title, actions, submitOptions, view.count, view.message, view.list);
    root.append(section);
    document.body.append(host);
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message.action !== 'show') return;
    if (!host) {
      build();
      collect();
    } else {
      host.hidden = !host.hidden;
    }
    reply({ ok: true });
  });
})();
