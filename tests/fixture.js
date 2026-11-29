const listeners = [];
let panelRoot;
const shadow = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (options) {
  panelRoot = shadow.call(this, options);
  return panelRoot;
};
let fakeApi;
Object.defineProperty(chrome, 'runtime', {
  value: { id: 'fixture', getManifest: () => ({ version: '0.3.2' }), onMessage: { addListener: (listener) => listeners.push(listener) },
    sendMessage: (message) => fakeApi(message) },
});

const input = document.querySelector('input');
const header = document.querySelector('#select-page');
const body = document.querySelector('tbody');
const range = document.querySelector('.mat-mdc-paginator-range-label');
const countLabel = document.querySelector('#selected-count');
const firstPage = document.querySelector('button[aria-label="First page"]');
const previousPage = document.querySelector('button[aria-label="Previous page"]');
const nextPage = document.querySelector('button[aria-label="Next page"]');
const overlay = document.querySelector('#overlay');
const editor = document.querySelector('.sequence-list');
const quotaLabel = document.querySelector('#quota');
const filterPanel = document.querySelector('#status-filters');
const filters = new Set();
const fixtureStates = new Map([['edit_document', 'Saved draft'], ['check_circle', 'Completed'],
  ['progress_activity', 'In progress'], ['error', 'Failed'], ['rocket_launch', 'Examples']]);
const filterLabels = [...fixtureStates.values()];
const more = { name: 'Toy job B', modified: '2026-11-26 08:00', status: 'edit_document', checked: true };
const toy = { name: 'Toy job A', modified: '2026-11-26 08:00', status: 'edit_document', checked: true };
const complete = { name: 'Toy job C', modified: '2026-11-26 08:00', status: 'check_circle', checked: true };
const pending = { name: 'Toy job D', modified: '2026-11-26 08:00', status: 'progress_activity', checked: true };
let entries;
let config;
let current;
let opened;
let prepared;
let submitted = 0;
let lastSeed;
let remainingJobs;
let openingTimer;
let navigationTimer;
let editorTimer;
let titleTimer;
let selectedByHeader;
let usedAction;
let pageIndex;

function setup(items, options = {}) {
  entries = items.map((item) => ({ ...item }));
  config = options;
  pageIndex = options.startPage || 0;
  remainingJobs = options.quota ?? 30;
  quotaLabel.textContent = `Remaining jobs: ${remainingJobs}`;
  current = options.initial ?? null;
  editor.replaceChildren(...(current ? [document.createElement('mat-select')] : []));
  opened = 0;
  prepared = 0;
  selectedByHeader = 0;
  usedAction = undefined;
  header.checked = false;
  input.value = '';
  overlay.replaceChildren();
  clearTimeout(openingTimer);
  clearTimeout(navigationTimer);
  clearTimeout(editorTimer);
  clearTimeout(titleTimer);
  filters.clear();
  filterPanel.replaceChildren(...filterLabels.map((label) => {
    filters.add(label);
    const chip = document.createElement('mat-chip-option');
    const option = document.createElement('button');
    option.textContent = label;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'true');
    option.onclick = () => {
      if (filters.has(label)) filters.delete(label);
      else filters.add(label);
      option.setAttribute('aria-selected', String(filters.has(label)));
      clearTimeout(navigationTimer);
      navigationTimer = setTimeout(renderRows, 80);
    };
    chip.append(option);
    return chip;
  }));
  renderRows();
}

function updateSelectedCount() {
  const selected = entries.filter((item) => item.checked).length + (config.extraSelected || 0);
  countLabel.replaceChildren();
  if (!selected) return;
  if (config.inlineCount) {
    const clear = document.createElement('button');
    const remove = document.createElement('button');
    clear.textContent = 'close';
    remove.textContent = 'delete';
    countLabel.append(clear, ` ${selected} selected `, remove);
    return;
  }
  const number = document.createElement('span');
  number.textContent = String(selected);
  countLabel.append(number, ' selected');
}

function paginator() {
  const found = entries.filter((item) => item.name.includes(input.value) && filters.has(item.category || fixtureStates.get(item.status)));
  const size = config.pageSize || found.length || 1;
  const start = pageIndex * size;
  const end = Math.min(start + size, found.length);
  range.textContent = found.length ? `${start + 1} – ${end} of ${found.length + (config.hidden || 0)}` : '0 of 0';
  firstPage.disabled = previousPage.disabled = pageIndex === 0;
  nextPage.disabled = end >= found.length;
  return found.slice(start, end);
}

function renderRows() {
  const found = paginator();
  updateSelectedCount();
  body.replaceChildren(...found.map((item) => {
    const row = document.createElement('tr');
    row.innerHTML = `<td class="mat-column-selected"><input type="checkbox"></td>
      <td class="mat-column-status"><mat-icon></mat-icon></td><td class="mat-column-name"></td>
      <td class="mat-column-date"></td><td class="mat-column-options"><button aria-haspopup="menu">More</button></td>`;
    const checkbox = row.querySelector('input');
    checkbox.checked = item.checked;
    checkbox.onchange = () => { item.checked = checkbox.checked; updateSelectedCount(); };
    row.querySelector('mat-icon').textContent = item.status;
    if (item.spinner) row.querySelector('.mat-column-status').append(document.createElement('mat-progress-spinner'));
    row.querySelector('.mat-column-name').textContent = item.name;
    row.querySelector('.mat-column-date').textContent = item.modified;
    row.querySelector('button').onclick = () => {
      const action = item.status === 'check_circle' ? 'Clone and reuse' : 'Open draft';
      overlay.innerHTML = `<div role="menu"><button role="menuitem"><mat-icon>edit_document</mat-icon><span class="mat-mdc-menu-item-text">${action}</span></button></div>`;
      overlay.querySelector('button').onclick = () => {
        opened++;
        usedAction = action;
        overlay.replaceChildren();
        if (!config.neverLoads) {
          editorTimer = setTimeout(() => {
            current = config.wrong ? { name: 'Wrong draft' } : item;
            editor.replaceChildren(document.createElement('mat-select'));
          }, config.loadDelay ?? 0);
        }
      };
    };
    return row;
  }));
}

header.onclick = () => {
  selectedByHeader++;
  const checked = header.checked;
  setTimeout(() => {
    for (const checkbox of body.querySelectorAll('input')) {
      checkbox.checked = checked;
      checkbox.dispatchEvent(new Event('change'));
    }
  }, 20);
};
function navigate(index) {
  pageIndex = index;
  paginator();
  navigationTimer = setTimeout(renderRows, config.pageDelay ?? 140);
}
firstPage.onclick = () => navigate(0);
previousPage.onclick = () => navigate(pageIndex - 1);
nextPage.onclick = () => navigate(pageIndex + 1);
input.oninput = () => { pageIndex = 0; openingTimer = setTimeout(renderRows, 160); };
document.querySelector('.create-request').onclick = () => {
  prepared++;
  overlay.innerHTML = `<mat-dialog-container role="dialog">
    <mat-form-field><mat-label>Job name</mat-label><input></mat-form-field>
    <mat-form-field><mat-label></mat-label><input type="number" disabled></mat-form-field>
    <mat-slide-toggle><label id="seed">Seed</label>
    <button role="switch" aria-labelledby="seed"></button></mat-slide-toggle>
    <p>Remaining jobs: ${remainingJobs}</p>
    <button>Go back and edit this job</button><button>Confirm and submit job</button></mat-dialog-container>`;
  const [name, seed] = overlay.querySelectorAll('input');
  const [toggle, back, submit] = overlay.querySelectorAll('button');
  const finalName = config.stalePreview && prepared === 1 ? 'Stale preview title' : current?.name || '';
  if (config.titleDelay) {
    name.hidden = true;
    titleTimer = setTimeout(() => { name.value = finalName; name.hidden = false; }, config.titleDelay);
  } else {
    name.value = finalName;
  }
  if (config.decoy) {
    const notes = document.createElement('input');
    notes.setAttribute('aria-label', 'Notes');
    notes.value = config.decoy;
    name.after(notes);
  }
  const setSeed = (manual) => {
    seed.previousElementSibling.textContent = manual ? 'Seed' : 'Seed: Auto';
    toggle.setAttribute('aria-checked', manual);
    seed.disabled = !manual;
  };
  setSeed(Boolean(config.manual));
  toggle.onclick = () => { if (!config.stuck) setSeed(toggle.getAttribute('aria-checked') !== 'true'); };
  back.onclick = () => { clearTimeout(titleTimer); overlay.replaceChildren(); };
  submit.onclick = () => {
    submitted++;
    lastSeed = seed.disabled ? 'auto' : seed.valueAsNumber;
    if (config.noReceipt) { overlay.replaceChildren(); return; }
    setTimeout(() => {
      remainingJobs--;
      quotaLabel.textContent = `Remaining jobs: ${remainingJobs}`;
      if (current.status === 'edit_document') entries = entries.filter((entry) => entry !== current);
      if (!config.quotaOnly) entries.unshift({ ...current, status: config.receiptStatus ?? 'progress_activity',
        category: config.receiptCategory, spinner: config.spinnerReceipt, modified: '2026-11-28 18:46', checked: false });
      overlay.replaceChildren();
      if (config.partialReceipt) {
        input.value = '';
        config.hidden = 30;
      }
      renderRows();
    }, 200);
  };
};
