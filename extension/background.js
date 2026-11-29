const SERVER = 'https://alphafoldserver.com/';
const stoppedTabs = new Set();
let submitting = false;

chrome.tabs.onRemoved.addListener((id) => stoppedTabs.delete(id));

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id == null) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { action: 'show' }, { frameId: 0 });
  } catch {
    await chrome.action.setBadgeText({ tabId: tab.id, text: 'AF' });
    await chrome.action.setTitle({ tabId: tab.id, title: '打开或刷新 AlphaFold Server 页面后再点击' });
  }
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!['create', 'prepare', 'submit', 'stop', 'focus'].includes(message?.action)) return;
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
      !sender.url?.startsWith(SERVER) || sender.tab?.id == null) return;
  handle(message, sender.tab).then(reply, () => reply({ ok: false, code: 'TAB_UNAVAILABLE', error: '标签页已关闭、尚未就绪或无法访问。' }));
  return true;
});

async function handle(message, source) {
  if (message.action === 'create') {
    const tab = await chrome.tabs.create({
      url: SERVER, active: false, windowId: source.windowId, openerTabId: source.id,
    });
    return { ok: true, tabId: tab.id };
  }

  const tab = await chrome.tabs.get(message.tabId);
  if (tab.openerTabId !== source.id || tab.windowId !== source.windowId) {
    return { ok: false, code: 'TAB_UNAVAILABLE', error: '该标签页不属于当前批次。' };
  }
  if (message.action === 'focus') {
    await chrome.tabs.update(tab.id, { active: true });
    return { ok: true };
  }
  if (message.action === 'stop') {
    stoppedTabs.add(tab.id);
    await chrome.tabs.sendMessage(tab.id, { action: 'worker-stop' }, { frameId: 0 }).catch(() => {});
    return { ok: true };
  }
  if (message.action === 'submit') {
    if (stoppedTabs.has(tab.id) || submitting) return { ok: false, code: 'SUBMIT_BLOCKED', error: '该标签已停止，或另一个批次正在提交。' };
    submitting = true;
    try {
      // Never retry a submission message, including on a disconnected receiver.
      return await chrome.tabs.sendMessage(tab.id, { action: 'worker-submit', job: message.job,
        seed: message.seed, needed: message.needed }, { frameId: 0 });
    } catch {
      return { ok: false, code: 'SUBMIT_UNCERTAIN', error: '提交结果无法确认；请先到官网 History 核对。' };
    } finally {
      submitting = false;
    }
  }

  const deadline = Date.now() + 25000;
  while (true) {
    if (stoppedTabs.has(tab.id)) return { ok: false, error: '已停止；未继续预览。' };
    try {
      return await chrome.tabs.sendMessage(tab.id, { action: 'worker-prepare', job: message.job }, { frameId: 0 });
    } catch (error) {
      // Only retry when there was no recipient; never replay a worker that already ran.
      if (!error.message.includes('Receiving end does not exist') || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
}
