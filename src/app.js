import { DATA_META, WAREHOUSE_PRESETS, VELOCITY_MODES, SAMPLE_ITEMS, CSV_TEMPLATE } from './data/catalog.js';
import { evaluateItem, summarizeInventory, filterAndSortItems, projectTimeline, purchasePlan, HORIZON } from './core/engine.js';
import { parseInventoryCsv, exportReplenishCsv, exportInventoryMarkdown } from './core/io.js';
import { createStorage } from './core/storage.js';
import { steppedValue } from './core/step.js';

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const money = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: DATA_META.baseCurrency, maximumFractionDigits: 2,
});
const fmt = value => value === null ? '—' : number.format(value);
const days = value => value === null ? '—' : value.toFixed(1);
const statuses = {
  stockout_risk: '断货紧急', reorder_soon: '近期补货', overstock: '滞销积压', healthy: '库存健康',
};
const markets = { US: '美国', CA: '加拿大', MX: '墨西哥', DE: '德国', UK: '英国', GB: '英国' };
const marketName = value => Object.hasOwn(markets, value) ? markets[value] : value;
const referenceDate = DATA_META.referenceDate;
const storage = createStorage();
const saved = storage.load();
const usable = Array.isArray(saved?.items) && saved.items.length &&
  saved.items.every(item => typeof item?.id === 'string' && typeof item.sku === 'string');
let items = usable ? saved.items : [...SAMPLE_ITEMS];
let selected = new Set(usable && Array.isArray(saved.selectedIds) ? saved.selectedIds : []);
let velocityMode = VELOCITY_MODES.some(mode => mode.id === saved?.velocityMode) ? saved.velocityMode : 'weighted';
let evaluated, summary, visible, current;
let timeline = false;
let sortBy = 'status';
let sortDir = 'asc';
const options = () => ({ referenceDate, velocityMode });
const drafts = new Map();
const narrow = matchMedia('(max-width: 1179px)');
const phone = matchMedia('(max-width: 819px)');
const dimensions = { market: '国家', channel: '渠道', warehouse: '仓库' };
const drawer = $('drawer');

// The focused element may disappear when a filtered row is unchecked or saved.
function focusControl(node) {
  if (!node?.getClientRects().length) return false;
  node.focus({ preventScroll: true });
  const rect = node.getBoundingClientRect();
  if (rect.top < 0 || rect.bottom > innerHeight) node.scrollIntoView({ block: 'nearest' });
  return document.activeElement === node;
}
function onScreen(node) {
  if (!node) return false;
  const rect = node.getBoundingClientRect();
  return rect.top < innerHeight && rect.bottom > 0 && rect.height > 0;
}
let previousFocus;
document.addEventListener('pointerdown', () => { previousFocus = document.activeElement; }, true);
document.addEventListener('click', event => {
  // Safari doesn't focus buttons on mouse clicks. Focus before a dialog records its opener.
  const target = event.target.closest('button, input, select');
  // Enter in a form field dispatches a click on its submit button. Keep the field focused.
  const implicitSubmit = event.detail === 0 && target?.type === 'submit' && target.form?.contains(document.activeElement);
  if (target && target !== document.activeElement && !implicitSubmit) target.focus({ preventScroll: true });
  // A native disabled checkbox would clear focus on pointer down without firing click.
  if (target?.getAttribute('aria-disabled') === 'true') {
    event.preventDefault();
    say('当前无需补货，无法勾选采购');
  }
}, true);
document.addEventListener('click', () => {
  if (document.activeElement !== document.body) return;
  const dialog = document.querySelector('dialog[open]');
  if (previousFocus !== document.body && (dialog || document).contains(previousFocus) && onScreen(previousFocus) &&
      focusControl(previousFocus)) return;
  focusControl(dialog?.querySelector('button') || all('button').find(onScreen));
});
function openDialog(node, opener = document.activeElement) {
  node.opener = opener;
  node.showModal();
  const body = node.querySelector('.dialog-body, .sim-scroll');
  if (body) body.scrollTop = 0;
  focusControl(node.querySelector('[autofocus]') || node.querySelector('button'));
}
function closeDialog(node, target = node.opener) {
  if (!node.open) return;
  node.close();
  if (node === drawer) $('sim-home').prepend($('sim'));
  if (node === $('filter-dialog')) {
    $('choices-home').append($('choices'));
    $('checks-home').append($('checks'));
  }
  if (!focusControl(target)) focusControl($('empty').hidden ? $('search') : $('clear'));
}
for (const dialog of all('dialog')) {
  dialog.onkeydown = event => {
    if (event.key !== 'Tab' || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
    // The simulator and filter controls move between the page and the open dialog.
    const controls = [...dialog.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
      .filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && !node.closest('[inert]') &&
        node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
    const first = controls[0], last = controls.at(-1);
    const current = document.activeElement;
    if (current !== (event.shiftKey ? first : last) && controls.includes(current)) return;
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  };
  dialog.oncancel = event => { event.preventDefault(); closeDialog(dialog); };
  dialog.onclick = event => {
    if (event.target.closest('[data-close]')) closeDialog(dialog);
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) closeDialog(dialog);
  };
}
let toastTimer;
function say(message) {
  const toast = $('toast');
  (document.querySelector('dialog[open]') || document.body).append(toast);
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2800);
}
function persist() {
  $('memory').hidden = storage.save({ items, selectedIds: [...selected], velocityMode });
}

function updateSummary() {
  evaluated = items.map(item => evaluateItem(item, options()));
  summary = summarizeInventory(evaluated);
  const eligible = new Set(evaluated.filter(row => row.suggestedOrderQty > 0).map(row => row.item.id));
  selected = new Set([...selected].filter(id => eligible.has(id)));
  const samples = items.filter(item => item.isSample).length;
  $('source').textContent = samples === items.length ? '示例数据' : samples ? '混合' : '已导入本地 CSV';
  $('source').title = samples === items.length ? DATA_META.sampleNotice :
    `示例 ${samples} 条，本地 ${items.length - samples} 条${samples ? '（含手动新建或 CSV 导入）' : ''}`;
  $('source').classList.toggle('local', !samples);
  $('urgent').textContent = summary.stockoutRisk;
  $('soon').textContent = summary.reorderSoon;
  $('slow').textContent = summary.overstock;
  $('loss').textContent = money.format(summary.estimatedStockoutLoss);
  $('budget').textContent = money.format(summary.purchaseBudget);
  $('excess').textContent = money.format(summary.excessCapital);
  $('capital').textContent = money.format(summary.inventoryValue);
  $('capital').closest('.kpi').classList.toggle('long-total', $('capital').textContent.length > 10);
  $('units').textContent = fmt(items.reduce((n, item) => n + item.sellableStock + item.inboundStock, 0)) + ' 件';
  for (const button of all('[data-mode]')) button.setAttribute('aria-pressed', button.dataset.mode === velocityMode);
}

function refreshOptions() {
  for (const [key, label] of Object.entries(dimensions)) {
    const values = new Set(items.map(item => item[key]).filter(Boolean));
    const select = $(key);
    select.replaceChildren(new Option('全部' + label, ''));
    for (const value of values) {
      const name = key === 'market' ? marketName(value) : value;
      select.add(new Option(name === value ? name : `${name} · ${value}`, value));
    }
  }
}
let status = '';
function filterQuery() {
  return {
    search: $('search').value, market: $('market').value, channel: $('channel').value,
    warehouse: $('warehouse').value, status, onlySelected: $('onlySelected').checked,
    onlyReplenish: $('onlyReplenish').checked, selectedIds: selected, sortBy, sortDir,
  };
}
function resetFilters() {
  $('search').value = status = '';
  for (const key of Object.keys(dimensions)) $(key).value = '';
  $('onlyReplenish').checked = $('onlySelected').checked = false;
  sortBy = 'status';
  sortDir = 'asc';
  $('sort').value = 'status:asc';
}
function orderDay(offset) {
  if (offset === null) return '—';
  const date = new Date(referenceDate + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return Number.isFinite(date.valueOf()) ? date.toISOString().slice(0, 10) : '—';
}
const badge = code => `<span class="badge ${code}"><i></i>${statuses[code]}</span>`;
const locationText = item => [marketName(item.market), item.channel].filter(Boolean).join(' · ') || '—';
const rowButton = id => [...$('rows').children].find(node => node.dataset.id === id)?.querySelector('button');

function timelineContent(row) {
  const { item, status, dosSellable } = row;
  const { segments, eta, outage, deadline, gap } = projectTimeline(row);
  const pct = day => day / HORIZON * 100 + '%';
  const mark = (kind, day) => day !== null && day >= 0 && day <= HORIZON
    ? `<i class="${kind}" style="left:${pct(day)}"></i>` : '';
  const date = day => orderDay(Math.floor(day)).slice(-5);
  const risk = status === 'stockout_risk';
  const action = risk ? (item.shippingMode === '海运' ? '海运来不及 · 转空运' : '加急 / 调拨') :
    status === 'overstock' ? '暂停补货' : deadline !== null ? '常规补货' : '暂无需补货';
  const due = deadline === null ? (risk ? '催运或调拨，勿重订' : '无需下单') :
    `最晚 ${date(deadline)}${deadline < 0 ? ' · 已逾期' : deadline === 0 ? ' · 今天' : ''}`;
  const stop = outage === null ? '暂无日销' : outage > HORIZON ? '60 天内无断货' :
    outage === 0 ? '已断货' : `断货 ${date(outage)}`;
  const arrival = eta === null ? '' : `<span class="arrival-text">ETA ${eta > HORIZON ? '+' + fmt(eta) + ' 天' : date(eta)}</span>`;
  const timing = gap ? `<span class="late">缺口 ${gap < 0.01 ? '&lt;0.01' : fmt(gap)} 天</span>` :
    row.inboundCoversGap ? '<span class="timely">在途可接续</span>' : '';
  return `<span class="time-item"><b>${esc(item.name)}</b><small>${esc(item.sku)}</small>
      <small>${esc(item.warehouse || locationText(item))}</small></span>
    <span class="time-chart">
      <span class="rail" aria-hidden="true">${segments.map(({ kind, from, end }) =>
        `<i class="${kind}" style="left:${pct(from)};width:${pct(end - from)}"></i>`).join('')}
        ${mark('cutoff', deadline)}${mark('eta', eta)}${mark('outage', outage)}</span>
      <span class="time-notes">${dosSellable !== null ? `<span>现货 ${days(dosSellable)} 天</span>` : ''}
        ${arrival}<span class="${outage !== null && outage <= HORIZON ? 'late' : ''}">${stop}</span>${timing}</span>
    </span>
    <span class="time-action"><b>${action}</b><small class="${deadline !== null && deadline <= 0 ? 'late' : ''}">${due}</small></span>`;
}

function listContent(row) {
  const { item, dailySales, dosSellable, suggestedOrderQty, status: code, reorderDeadlineDays } = row;
  const coverage = dosSellable === null ? 0 : Math.min(100, dosSellable * 100 / Math.max(1, item.overstockDays));
  const name = esc(item.name);
  const sku = esc(item.sku);
  const warehouse = esc(item.warehouse || '—');
  const location = esc(locationText(item));
  const order = suggestedOrderQty > 0;
  return `<span class="product" title="${name} · ${sku}"><b>${name}</b><small>${sku}</small></span>
      <span class="location" title="${location} · ${warehouse}">${location}<small>${warehouse}</small></span>
      <span class="daily"><small>日均销量</small>${fmt(dailySales.effectiveDaily)}</span>
      <span class="stock"><small>可售 / 在途</small>${fmt(item.sellableStock)} <em>/ ${fmt(item.inboundStock)}</em></span>
      <span class="dos"><small>可售天数</small><b>${days(dosSellable)}</b>
        <span class="meter"><span style="width:${coverage}%"></span></span></span>
      <span class="deadline">${order ? orderDay(reorderDeadlineDays).slice(-5) : '—'}</span>
      <span class="quantity"><small>建议补货</small><b>${order ? fmt(suggestedOrderQty) : '—'}</b></span>
      ${badge(code)}${icon('right')}`;
}
function rowHTML(row, index) {
  const { item, status: code, suggestedOrderQty } = row;
  return `<div class="row ${code}" data-index="${index}" data-id="${esc(item.id)}">
    <input type="checkbox" aria-label="勾选采购 ${esc(item.sku)}" ${selected.has(item.id) ? 'checked' : ''}
      ${suggestedOrderQty > 0 ? '' : 'aria-disabled="true" title="当前无需补货"'}>
    <button class="${timeline ? 'time-record' : 'grid record'}" aria-pressed="${item.id === current}">
      ${timeline ? timelineContent(row) : listContent(row)}
    </button></div>`;
}
function renderList() {
  const query = filterQuery();
  const base = filterAndSortItems(evaluated, { ...query, status: '' });
  visible = status ? base.filter(row => row.status === status) : base;
  const oldFocus = document.activeElement;
  const oldRow = oldFocus.closest('.row');
  const oldId = current;
  if (!visible.some(row => row.item.id === current)) current = visible[0]?.item.id;
  for (const tab of all('[data-status]')) {
    const key = tab.dataset.status;
    tab.setAttribute('aria-pressed', key === status);
    tab.querySelector('b').textContent = key ? base.filter(row => row.status === key).length : base.length;
  }
  for (const button of all('[data-sort]')) {
    button.dataset.dir = button.dataset.sort === sortBy ? sortDir : '';
  }
  const filterCount = [query.market, query.warehouse, query.channel, query.onlyReplenish, query.onlySelected].filter(Boolean).length;
  $('filtered').textContent = filterCount ? ` (${filterCount})` : '';
  $('order-count').textContent = selected.size;
  const needed = evaluated.filter(row => row.suggestedOrderQty > 0).length;
  $('print-scope').textContent = selected.size ? `已勾选 ${selected.size} 项` : `全部需补货 ${needed} 项`;
  $('print').title = $('print-scope').textContent;
  $('print').disabled = !needed;
  $('count').textContent = visible.length;
  $('result').textContent = `显示 ${visible.length} / ${items.length} 条 · 已勾选 ${selected.size} 条`;
  $('show-results').textContent = `查看 ${visible.length} 条结果`;
  const eligible = visible.filter(row => row.suggestedOrderQty > 0);
  const checked = eligible.filter(row => selected.has(row.item.id));
  $('select-page').checked = eligible.length > 0 && checked.length === eligible.length;
  $('select-page').indeterminate = checked.length > 0 && checked.length < eligible.length;
  $('select-page').setAttribute('aria-disabled', !eligible.length);
  $('rows').innerHTML = visible.map(rowHTML).join('');
  $('empty').hidden = !!visible.length;
  $('sim').hidden = !visible.length;
  $('no-sim').hidden = !!visible.length;
  const empty = !$('empty').hidden;
  const changedFromSimulator = oldId !== current && $('sim').contains(oldFocus);
  if (drawer.open) {
    drawer.opener = rowButton(current) || $('clear');
    if (empty || current !== oldId) closeDialog(drawer);
  }
  if (!empty) renderSimulator();
  if (oldRow) {
    const next = rowButton(oldRow.dataset.id) || $('rows').children[Math.min(+oldRow.dataset.index, visible.length - 1)]?.querySelector('button');
    if (oldFocus.matches('input') && focusControl(next?.previousElementSibling)) return;
    focusControl(next || $('clear'));
  } else if (changedFromSimulator) {
    focusControl(rowButton(current) || $('clear'));
  } else if (!oldFocus.getClientRects().length) {
    focusControl(empty ? $('clear') : $('search'));
  }
}

// Keep raw records immutable while simulating. Only the edited numbers enter a patch.
// The range is a view of a number, never a source of values for untouched fields.
const parameters = [
  ['promoMultiplier', '大促销量倍数', '×', 0.5, 4],
  ['leadTimeDays', '补货提前期', '天', 0, 90],
  ['safetyDays', '安全库存天数', '天', 0, 60],
  ['targetCoverDays', '目标覆盖天数', '天', 0, 120],
  ['inboundStock', '在途库存', '件', 0, 1000],
  ['moq', '起订量 MOQ', '件', 1, 500],
];
const stockItem = () => items.find(item => item.id === current);
const inputFor = key => $('parameters').elements.namedItem(key);
function syncRange(key, value, fromRange = false) {
  const range = $('range-' + key);
  const original = stockItem()[key];
  if (key !== 'promoMultiplier' && (!fromRange || value === original)) {
    range.max = Math.max(+range.dataset.limit, original, value);
    if (key === 'moq') range.min = Math.min(1, original, value);
  }
  range.value = value;
  const width = (+range.value - +range.min) * 100 / (+range.max - +range.min);
  range.style.setProperty('--pct', width + '%');
}
function changeNumber(key, fromRange = false) {
  const input = inputFor(key);
  const value = input.valueAsNumber;
  const initial = stockItem()[key];
  input.setCustomValidity('');
  if (key === 'moq' && value <= 0) input.setCustomValidity('起订量必须大于零');
  if (key === 'promoMultiplier' && value !== initial && (value < 0.5 || value > 4)) {
    input.setCustomValidity('大促销量倍数需在 0.5 至 4 之间');
  }
  if (!input.validity.valid) {
    $('draft-label').textContent = '请检查输入';
    return;
  }
  const patch = drafts.get(current) || {};
  if (value === initial) delete patch[key];
  else patch[key] = value;
  if (Object.keys(patch).length) drafts.set(current, patch);
  else drafts.delete(current);
  syncRange(key, value, fromRange);
  project();
}

function buildSliders() {
  for (const [key, label, unit, min, max] of parameters) {
    $('parameters').insertAdjacentHTML('beforeend', `<div class="parameter">
      <label for="val-${key}">${label}</label>
      <input id="range-${key}" aria-label="调节${label}" type="range" step="any" min="${min}" max="${max}" data-limit="${max}">
      <div><input type="number" inputmode="decimal" required name="${key}" id="val-${key}"
        step="any" min="0" aria-label="${label}"><span>${unit}</span></div></div>`);
    const input = inputFor(key);
    const range = $('range-' + key);
    const scale = key === 'promoMultiplier' ? 100 : 1;
    let dragging = false;
    range.onpointerdown = () => { dragging = true; };
    range.onpointerup = range.onpointercancel = () => { dragging = false; };
    range.oninput = () => {
      const raw = range.valueAsNumber;
      const original = stockItem()[key];
      // Snap a drag back to an off-grid original when it returns to its tick.
      const tick = Math.round(raw * scale);
      input.value = !dragging ? raw : Math.round(original * scale) === tick ? original : tick / scale;
      changeNumber(key, true);
    };
    input.oninput = () => changeNumber(key);
    // Count keyboard steps from one fixed anchor to make +1, -1 lossless for decimals.
    let anchor, steps, last, record;
    input.onkeydown = range.onkeydown = event => {
      const direction = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
      if (!direction || (event.target === input && ['ArrowRight', 'ArrowLeft'].includes(event.key))) return;
      if (!input.validity.valid) return;
      event.preventDefault();
      if (last !== input.value || record !== current) {
        record = current;
        anchor = input.valueAsNumber;
        steps = 0;
      }
      const next = steps + direction;
      // 促销每步 0.01（刻度 100），其余五项每步 1；十进制精确平移，往返回到原值。
      const value = next ? steppedValue(anchor, 1 / scale, next) : anchor;
      if (value < +range.min || value > +range.max) return;
      steps = next;
      input.value = last = String(value);
      changeNumber(key, event.target === range);
    };
  }
}
function renderSimulator() {
  const item = stockItem();
  $('product').innerHTML = `<h3>${esc(item.name)}</h3>
    <div>${esc([item.sku, item.warehouse, item.channel].filter(Boolean).join(' · '))}</div>
    <div class="history">销量 ${[7, 30, 90].map(d =>
      `<span>${d} 天 <b>${fmt(item[`sales${d}d`])}</b></span>`).join('')}</div>`;
  $('add').checked = selected.has(current);
  const patch = drafts.get(current);
  for (const [key] of parameters) {
    const value = patch?.[key] ?? item[key];
    const input = inputFor(key);
    input.setCustomValidity('');
    input.value = value;
    syncRange(key, value);
  }
  project();
}
function project() {
  const raw = stockItem();
  const patch = drafts.get(current);
  const row = evaluateItem({ ...raw, ...patch }, options());
  const { item, dailySales: { effectiveDaily: daily }, reorderPoint, suggestedOrderQty: qty,
    status: code, dosSellable, dosTotal, diagnosis, stockoutDate, reorderDeadlineDays } = row;
  const { sellableStock, inboundStock, inboundEtaDays } = item;
  const { leadTimePoint: red, overstockPoint: purple } = row;
  const scale = Math.max(1, sellableStock + inboundStock, purple, reorderPoint) * 1.05;
  const percent = n => n * 100 / scale + '%';
  const lines = [['stockout_risk', '提前期', red], ['reorder_soon', '安全', reorderPoint], ['overstock', '滞销', purple]];
  $('draft-label').textContent = patch ? '未保存' : '实时测算';
  $('draft-label').classList.toggle('dirty', !!patch);
  $('projection').innerHTML = `<div class="forecast-values ${code}">
    <div>预测日销<b>${fmt(daily)}</b></div>
    <div>可售天数<b>${days(dosSellable)}</b></div>
    <div>建议补货（件）<b>${fmt(qty)}</b></div>
    </div>
    <div class="water-heading"><b>库存水位</b>
      <span class="solid">可售 ${fmt(sellableStock)}</span><span class="hatched">在途 ${fmt(inboundStock)}</span>
    </div>
    <div class="water" aria-hidden="true">
      <span style="width:${percent(sellableStock)}"></span>
      <span class="hatch" style="width:${percent(inboundStock)}"></span>
      ${lines.map(([c, , n]) => `<i class="${c}" style="left:${percent(n)}"></i>`).join('')}
    </div>
    <div class="legend">${lines.map(([c, name, n]) => `<span class="${c}">${name}线 ${fmt(n)}</span>`).join('')}</div>`;
  const action = code === 'stockout_risk' ? '空运加急 / 调拨' : code === 'overstock' ? '站外清仓' :
    qty ? `常规${esc(raw.shippingMode || '')}下单` : '跟进库存';
  const eta = inboundStock ? ` · 在途 ${fmt(inboundEtaDays)} 天后到仓` : '';
  $('diagnosis').innerHTML = `<div class="diagnosis ${code}">
    <div>${badge(code)}<b>${action}</b></div>
    <h3>${esc(diagnosis.headline)}</h3>
    <ul>${diagnosis.actionItems.map(text => `<li>${esc(text)}</li>`).join('')}</ul></div>
    <p>含在途可售 ${days(dosTotal)} 天${eta}</p>
    <p>现货预计断货日 ${stockoutDate || '—'} · 最晚下单 ${qty ? orderDay(reorderDeadlineDays) : '—'}</p>
    <p>本次采购预算 ${money.format(qty * item.unitCost)} · 库存占压 ${money.format(row.inventoryValue)}</p>
    ${patch ? '<p>保存参数后，库存列表、采购单和简报将同步更新。</p>' : ''}`;
}
$('parameters').onsubmit = event => {
  event.preventDefault();
  const patch = drafts.get(current);
  if (patch) {
    items = items.map(item => item.id === current ? { ...item, ...patch } : item);
    drafts.delete(current);
    updateSummary();
    persist();
    renderList();
  }
  if (event.target.contains(document.activeElement)) {
    document.activeElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  say($('memory').hidden ? '已保存当前商品参数' : '已更新本页参数，刷新后将丢失');
};
$('revert').onclick = () => {
  drafts.delete(current);
  renderSimulator();
  say('已还原至上次保存的参数');
};

function openItem(id, trigger) {
  current = id;
  for (const node of $('rows').children) {
    node.querySelector('button').setAttribute('aria-pressed', node.dataset.id === current);
  }
  renderSimulator();
  $('sim').querySelector('.sim-scroll').scrollTop = 0;
  if (narrow.matches) {
    drawer.prepend($('sim'));
    openDialog(drawer, trigger);
  }
}
$('rows').onclick = event => {
  const button = event.target.closest('button');
  if (button) openItem(button.parentElement.dataset.id, button);
};
function toggleOrder(id, checked) {
  if (checked && !evaluated.some(row => row.item.id === id && row.suggestedOrderQty > 0)) {
    $('add').checked = false;
    say(drafts.has(id) ? '请先保存模拟参数再勾选' : '当前建议补货为零，无需采购');
    return;
  }
  if (checked) selected.add(id);
  else selected.delete(id);
  persist();
  renderList();
}
$('rows').onchange = event => toggleOrder(event.target.parentElement.dataset.id, event.target.checked);
$('add').onchange = event => toggleOrder(current, event.target.checked);
function selectEligible(checked) {
  let count = 0;
  for (const row of visible) {
    if (row.suggestedOrderQty <= 0) continue;
    if (checked) selected.add(row.item.id);
    else selected.delete(row.item.id);
    count++;
  }
  persist();
  renderList();
  say(`已${checked ? '勾选' : '取消'}当前列表 ${count} 条需补货商品`);
}
$('select-page').onchange = event => selectEligible(event.target.checked);
$('select-needed').onclick = () => selectEligible(true);
$('views').onclick = event => {
  const button = event.target.closest('[data-view]');
  if (!button || button.getAttribute('aria-pressed') === 'true') return;
  timeline = button.dataset.view === 'timeline';
  for (const tab of all('[data-view]')) tab.setAttribute('aria-pressed', tab === button);
  $('columns').hidden = timeline;
  $('timeline-head').hidden = !timeline;
  renderList();
};
$('modes').onclick = event => {
  const mode = event.target.closest('button')?.dataset.mode;
  if (!mode || mode === velocityMode) return;
  velocityMode = mode;
  const size = selected.size;
  updateSummary();
  persist();
  renderList();
  if (size > selected.size) say(`已移除 ${size - selected.size} 条无需补货的采购项`);
};
$('statuses').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  status = button.dataset.status;
  renderList();
};
$('columns').onclick = event => {
  const key = event.target.closest('button')?.dataset.sort;
  if (!key) return;
  sortDir = key === sortBy && sortDir === 'asc' ? 'desc' : 'asc';
  sortBy = key;
  renderList();
};
$('sort').onchange = () => {
  [sortBy, sortDir] = $('sort').value.split(':');
  renderList();
};
$('search').oninput = renderList;
for (const id of [...Object.keys(dimensions), 'onlyReplenish', 'onlySelected']) $(id).onchange = renderList;
$('reset').onclick = $('clear').onclick = () => {
  resetFilters();
  renderList();
  if (!$('filter-dialog').open) focusControl($('search'));
};
$('filter-open').onclick = () => {
  $('filter-body').prepend($('choices'), $('checks'));
  openDialog($('filter-dialog'));
};
$('top').onclick = () => {
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  focusControl($('modes').querySelector('[aria-pressed=true]'));
};
$('more').onclick = () => openDialog($('menu'));
$('explain').onclick = () => openDialog($('info'));
narrow.onchange = () => {
  if (!narrow.matches) closeDialog(drawer);
  else if ($('sim').contains(document.activeElement)) focusControl(rowButton(current));
};
phone.onchange = () => {
  if (!phone.matches) {
    closeDialog($('filter-dialog'));
    closeDialog($('menu'));
  }
};

function download(filename, text, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
$('purchase').onclick = () => {
  const orders = evaluated.filter(row => selected.has(row.item.id));
  if (!orders.length) return say('请先勾选需补货的商品');
  download(`补货采购单-${referenceDate}.csv`, exportReplenishCsv(orders), 'text/csv');
  say(`已导出 ${orders.length} 条采购项，使用已保存参数`);
};
$('report').onclick = () => {
  download(`库存预警简报-${referenceDate}.md`, exportInventoryMarkdown(summary, evaluated, options()), 'text/markdown');
  say('已导出全部商品简报，使用已保存参数');
};

// Build from saved data at print time, including when the browser shortcut is used.
function preparePrint() {
  const { rows, suggestedOrderQty, purchaseBudget } = purchasePlan(evaluated, selected);
  const mode = VELOCITY_MODES.find(entry => entry.id === velocityMode).name;
  $('print-sheet').innerHTML = `
    <div class="print-title"><h1>采购补货单</h1><b>仓序　/　${esc($('source').textContent)}</b></div>
    <p>基准日 ${referenceDate}　 · 　${esc(mode)}　 · 　${selected.size ? '已勾选商品' : '全部需补货商品'}　 · 　金额单位 USD</p>
    <div class="print-parties"><span>供应商</span><span>采购负责人</span></div>
    <table>
      <thead><tr><th>SKU / 商品</th><th>仓库</th><th>建议补货量</th><th>MOQ</th><th>预估采购额</th><th>最晚下单日</th></tr></thead>
      <tbody>${rows.map(({ item, suggestedOrderQty: qty, reorderDeadlineDays }) => `
        <tr><td><b>${esc(item.sku)}</b><small>${esc(item.name)}</small></td>
          <td>${esc(item.warehouse || '—')}<small>${esc(locationText(item))}</small></td>
          <td><b>${qty}</b></td><td>${item.moq}</td><td>${money.format(qty * item.unitCost)}</td>
          <td>${orderDay(reorderDeadlineDays)}${reorderDeadlineDays < 0 ? '<small>已逾期</small>' : ''}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="2">合计　${rows.length} 项</th><td>${suggestedOrderQty}</td><td></td>
        <td>${money.format(purchaseBudget)}</td><td></td></tr></tfoot>
    </table>
    <p>数量单位为件，已按起订量（MOQ）向上取整。预估采购额按已保存的数量和单位成本计算，不含运费与税费。</p>
    <div class="print-parties"><span>供应商确认</span><span>签收日期</span></div>`;
}
window.addEventListener('beforeprint', preparePrint);
$('print').onclick = () => window.print();

// CSV is staged so a bad file, a canceled dialog or a stale async read cannot replace inventory.
let pending, revision = 0;
function prepareImport() {
  revision++;
  pending = null;
  $('csv').value = '';
  $('method').value = 'replace';
  $('import-status').textContent = '';
  openDialog($('import'));
}
async function readFile(file) {
  if (!file) return;
  const read = ++revision;
  pending = null;
  $('import-status').textContent = '正在读取文件…';
  try {
    const text = await file.text();
    if (revision !== read || !$('import').open) return;
    pending = parseInventoryCsv(text);
    const { rows, skippedCount, warnings } = pending;
    $('import-status').textContent = [file.name, `可导入 ${rows.length} 条，跳过 ${skippedCount} 条`,
      ...warnings.slice(0, 3), ...(warnings.length > 3 ? [`共 ${warnings.length} 条提示`] : [])].join('\n');
  } catch {
    $('import-status').textContent = '文件读取失败，请选择 UTF-8 编码的 CSV 或 TSV。';
  }
}
$('drop').onclick = () => $('csv').click();
$('csv').onchange = event => {
  readFile(event.target.files[0]);
  event.target.value = '';
};
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  $('drop').classList.add('hover');
});
document.addEventListener('dragleave', () => $('drop').classList.remove('hover'));
document.addEventListener('drop', event => {
  event.preventDefault();
  $('drop').classList.remove('hover');
  if (!event.dataTransfer.files.length || document.querySelector('dialog[open]:not(#import)')) return;
  if (!$('import').open) prepareImport();
  readFile(event.dataTransfer.files[0]);
});
function loadItems(rows, replace) {
  if (replace) {
    selected.clear();
    drafts.clear();
  }
  items = replace ? rows : [...items, ...rows];
  current = rows[0].id;
  resetFilters();
  refreshOptions();
  updateSummary();
  renderList();
  persist();
}
const listingKey = item => JSON.stringify([item.sku, item.market, item.channel, item.warehouse]);
$('load').onclick = () => {
  if (!pending?.rows.length) {
    focusControl($('drop'));
    return say('请先选择含有效数据的文件');
  }
  const replace = $('method').value === 'replace';
  const ids = new Set(replace ? [] : items.map(item => item.id));
  const keys = new Set(replace ? [] : items.map(listingKey));
  const rows = pending.rows.filter(item => {
    const key = listingKey(item);
    if (ids.has(item.id) || keys.has(key)) return false;
    ids.add(item.id);
    keys.add(key);
    return true;
  });
  const skipped = pending.rows.length - rows.length;
  if (!rows.length) return say('待追加记录均已存在，未修改库存');
  closeDialog($('import'));
  loadItems(rows, replace);
  // 回导模板时全部是示例记录，不能再说成「本地库存」。
  const sampleRows = rows.filter(item => item.isSample).length;
  const source = sampleRows === rows.length ? `${rows.length} 条示例数据`
    : sampleRows ? `${rows.length} 条库存（示例 ${sampleRows} 条、本地 ${rows.length - sampleRows} 条）`
    : `${rows.length} 条本地库存`;
  say(`已导入 ${source}${skipped ? `，跳过 ${skipped} 条重复记录` : ''}`);
};
$('confirm-restore').onclick = () => {
  closeDialog($('restore'));
  drafts.clear();
  selected.clear();
  velocityMode = 'weighted';
  items = [...SAMPLE_ITEMS];
  current = null;
  $('memory').hidden = storage.reset();
  resetFilters();
  refreshOptions();
  updateSummary();
  renderList();
  say('已恢复示例数据');
};
for (const button of all('[data-action]')) {
  button.onclick = () => {
    const action = button.dataset.action;
    if (action === 'template') {
      download('库存导入模板.csv', '\uFEFF' + CSV_TEMPLATE.replace(/^\uFEFF/, ''), 'text/csv');
      return;
    }
    closeDialog($('menu'));
    if (action === 'import') return prepareImport();
    if (action === 'new') {
      $('create').reset();
      $('create-error').textContent = '';
    }
    openDialog($(action));
  };
}

const fields = [
  ['sku', 'SKU'], ['name', '商品名称'], ['market', '国家代码'], ['channel', '渠道'], ['warehouse', '仓库'],
  ['unitCost', '采购单价（USD）', 0], ['unitPrice', '售价（USD）', 0],
  ['sellableStock', '可售库存', 0], ['inboundStock', '在途库存', 0], ['inboundEtaDays', '距到仓天数', 0],
  ['sales7d', '近 7 天销量', 0], ['sales30d', '近 30 天销量', 0], ['sales90d', '近 90 天销量', 0],
  ['leadTimeDays', '补货提前期', 30], ['safetyDays', '安全库存天数', 7], ['targetCoverDays', '目标覆盖天数', 30],
  ['overstockDays', '滞销天数', 120], ['promoMultiplier', '大促销量倍数', 1], ['moq', '起订量 MOQ', 1],
];
$('fields').innerHTML = fields.map(([id, label, initial]) => {
  const limits = id === 'promoMultiplier' ? 'min="0.5" max="4"' : id === 'moq' ? 'min="1"' : 'min="0"';
  const type = initial === undefined ? 'type="text" pattern=".*\\S.*"' :
    `type="number" inputmode="decimal" ${limits} step="any" value="${initial}"`;
  return `<label class="field">${label}<input name="${id}" ${type} required></label>`;
}).join('');
for (const preset of WAREHOUSE_PRESETS) {
  $('preset').add(new Option(`${preset.name} · ${preset.shippingMode} ${preset.defaultLeadDays} 天`, preset.id));
}
$('preset').onchange = () => {
  const preset = WAREHOUSE_PRESETS.find(option => option.id === $('preset').value);
  if (!preset) return;
  const defaults = {
    market: preset.market, warehouse: preset.name, leadTimeDays: preset.defaultLeadDays,
    safetyDays: preset.defaultSafetyDays, overstockDays: preset.defaultOverstockDays,
    channel: SAMPLE_ITEMS.find(item => item.warehouse === preset.name)?.channel || '',
  };
  for (const [name, value] of Object.entries(defaults)) $('create').elements.namedItem(name).value = value;
};
$('create').onsubmit = event => {
  event.preventDefault();
  const data = new FormData(event.target);
  const raw = Object.fromEntries(fields.map(([id, , initial]) =>
    [id, initial === undefined ? data.get(id).trim() : Number(data.get(id))]));
  const item = evaluateItem({ ...raw, isSample: false }, options()).item;
  if (items.some(existing => existing.id === item.id || listingKey(existing) === listingKey(item))) {
    $('create-error').textContent = '同一国家、渠道和仓库已有此 SKU，请检查后再添加。';
    $('create-error').scrollIntoView({ block: 'nearest' });
    return;
  }
  closeDialog($('new'));
  loadItems([item], false);
  focusControl(rowButton(current));
  say('已添加本地 SKU');
};

$('reference').dateTime = referenceDate;
$('timeline-range').textContent = referenceDate.slice(5) + ' – ' + orderDay(HORIZON).slice(5);
$('reference').textContent = referenceDate.replaceAll('-', '.');
$('currency').textContent = DATA_META.baseCurrency;
$('modes').innerHTML = VELOCITY_MODES.map(mode =>
  `<button data-mode="${mode.id}" title="${esc(mode.formula)}">${esc(mode.id === 'weighted' ? mode.name : mode.shortLabel)}</button>`).join('');
$('formulas').innerHTML = VELOCITY_MODES.map(mode =>
  `<h3>${esc(mode.name)}</h3><p>${esc(mode.formula)}<br>${esc(mode.bestFor)}</p>`).join('') +
  '<p>预测日销等于所选日均销量乘以大促倍数。可售天数只计算现货，无销量时显示「—」。</p>' +
  '<p>时间线以库存基准日为今天。红点标出计入在途后的首次断货，在途晚到时，粉色区间为到仓前的缺货期。</p>';
$('formulas').append(document.querySelector('.tool-links').cloneNode(true));
for (const link of all('[data-port]')) {
  link.href = `http://${window.location.hostname || '127.0.0.1'}:${link.dataset.port}/`;
}
$('statuses').innerHTML = Object.entries({ '': '全部', ...statuses }).map(([code, label]) => {
  const short = ['reorder_soon', 'healthy'].includes(code) ?
    `<span>${label.slice(0, 2)}</span>${label.slice(2)}` : `${label.slice(0, 2)}<span>${label.slice(2)}</span>`;
  return `<button class="${code}" data-status="${code}" aria-label="${label}">${code ? '<i></i>' : ''}${short}<b></b></button>`;
}).join('');
for (const button of all('[data-sort]')) button.insertAdjacentHTML('beforeend', icon('sort'));
buildSliders();
refreshOptions();
updateSummary();
renderList();
