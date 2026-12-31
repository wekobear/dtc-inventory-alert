// Run against the local preview. Playwright is optional and only needed for this check.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = 'http://127.0.0.1:5406/';
const output = process.env.PLAYWRIGHT_OUTPUT || 'output/playwright';
const viewports = [[390, 844], [820, 1180], [1280, 800], [1440, 960], [390, 568], [1920, 1080]];
const inputs = {
  promoMultiplier: ['1.123456789', '1.133456789'], leadTimeDays: ['35.123456789', '36.123456789'],
  safetyDays: ['7.1', '8.1'], targetCoverDays: ['30.000001', '31.000001'],
  inboundStock: ['12.3456789', '13.3456789'], moq: ['3.14159265', '4.14159265'],
};
const custom = [
  'sku,name,market,warehouse,sales7d,sales30d,sales90d,unitCost,unitPrice,isSample,' + Object.keys(inputs),
  'LOCAL-01,本地商品,US,TEST,70,270,720,1.234567891234,12.34567890123,true,' + Object.values(inputs).map(v => v[0]),
].join('\r\n');

async function checkRowTargets(page) {
  // A 44px bounding box can still lose pixels to a later sibling or rounded corners.
  const targets = await page.locator('#rows .row > input').evaluateAll(inputs => inputs.map(input => {
    input.scrollIntoView({ block: 'center', behavior: 'instant' });
    const { x, y, width, height, right } = input.getBoundingClientRect();
    const gap = input.nextElementSibling.getBoundingClientRect().left - right;
    let hits = 0, firstMiss;
    for (let dy = 0.5; dy < height; dy++) {
      for (let dx = 0.5; dx < width; dx++) {
        const target = document.elementFromPoint(x + dx, y + dy);
        if (target === input) hits++;
        else firstMiss ??= { dx, dy, target: target?.tagName };
      }
    }
    return { id: input.parentElement.dataset.id, x, y, width, height, gap, hits, firstMiss };
  }));
  assert.equal(targets.length, 20);
  for (const box of targets) {
    assert.ok(box.width >= 44 && box.height >= 44 && box.gap >= 0, JSON.stringify(box));
    assert.equal(box.hits, box.width * box.height, JSON.stringify(box));
  }
  return targets;
}

async function run(browser, width, height) {
  const size = width + 'x' + height;
  const dir = join(output, size);
  await mkdir(dir, { recursive: true });
  const touch = width < 1180;
  const page = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch });
  const result = { size, touch, states: [], sources: {}, modes: {}, precision: {}, focus: [], errors: [] };
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => result.errors.push(e.message));
  page.on('console', e => { if (e.type() === 'error') result.errors.push(e.text()); });
  page.on('requestfailed', r => result.errors.push([r.url(), r.failure().errorText]));
  page.on('response', r => { if (r.status() >= 400) result.errors.push([r.url(), r.status()]); });
  const el = s => page.locator(s);
  const press = s => touch ? el(s).tap() : el(s).click();
  const text = s => el(s).textContent();
  const storage = () => page.evaluate(() => JSON.parse(localStorage.getItem('p076_inventory_v1')));
  const row = '#rows .row:first-child button';
  const shot = name => page.screenshot({ path: join(dir, name + '.png') });
  const escape = () => page.keyboard.press('Escape');
  // Wait for scroll/layout to settle. An active element can be clipped by an inner
  // scroll pane or covered by a sticky header even if its bounding box is in view.
  async function focused(selector, action = selector) {
    const target = typeof selector === 'string' ? el(selector) : selector;
    const state = await target.evaluate(async expected => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const active = document.activeElement;
      const dialog = document.querySelector('dialog[open]');
      const { top, bottom, left, right } = active.getBoundingClientRect();
      const visible = top >= 0 && left >= 0 && bottom <= innerHeight && right <= innerWidth &&
        [top + 1, (top + bottom) / 2, bottom - 1].every(y =>
          active.contains(document.elementFromPoint((left + right) / 2, y)));
      return {
        active: active.id || active.name || active.getAttribute('aria-label') || active.tagName,
        expected: active === expected, hasFocus: document.hasFocus(), visible, top, bottom, scrollY,
        focusVisible: active.matches(':focus-visible'),
        modal: dialog?.id, inside: !dialog || (dialog.contains(active) && dialog.matches(':focus-within')),
      };
    });
    result.focus.push({ action, ...state });
    assert.ok(state.hasFocus && state.expected && state.visible && state.inside, action + ' ' + JSON.stringify(state));
    return state;
  }
  async function checkFastReturn() {
    result.fastReturn = [];
    for (const input of ['mouse', 'touch']) {
      for (const delay of [0, 1, 2]) {
        await page.mouse.move(170, 380);
        await page.mouse.wheel(0, 6300);
        await page.waitForFunction(() => scrollY + innerHeight >= document.scrollingElement.scrollHeight - 1);
        // Avoid locator auto-waiting for the overscroll animation to finish.
        const point = await page.evaluate(async delay => {
          for (let i = 0; i < delay; i++) await new Promise(requestAnimationFrame);
          const button = document.querySelector('#top');
          const rect = button.getBoundingClientRect();
          const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
          return { x, y, scrollY, hit: button.contains(document.elementFromPoint(x, y)) };
        }, delay);
        assert.ok(point.scrollY > 0 && point.hit, JSON.stringify(point));
        if (input === 'mouse') await page.mouse.click(point.x, point.y);
        else await page.touchscreen.tap(point.x, point.y);

        // The old page reached zero in the first frame, then drifted for ~400 ms.
        const frames = await page.evaluate(async () => {
          const start = performance.now(), samples = [];
          const mode = document.querySelector('#modes [aria-pressed=true]');
          do {
            await new Promise(requestAnimationFrame);
            const { top, bottom, left, right } = mode.getBoundingClientRect();
            const focused = document.hasFocus() && document.activeElement === mode;
            const visible = top >= 0 && bottom <= innerHeight && left >= 0 && right <= innerWidth;
            samples.push({ ms: Math.round(performance.now() - start), scrollY, focused, visible });
          } while (performance.now() - start < 650);
          return samples;
        });
        result.fastReturn.push({ input, delay, point, frames });
        const action = 'return to top ' + input + ' after ' + delay + ' frames';
        const final = await focused('#modes [aria-pressed=true]', action);
        assert.equal(final.scrollY, 0, action);
        assert.ok(frames.every(s => s.scrollY === 0 && s.focused && s.visible), action);
        if (delay === 2) await shot('return-' + input);
      }
    }
  }
  async function tabCycle(id) {
    const controls = el('#' + id).locator('button:enabled:visible, input:enabled:visible, select:enabled:visible, a[href]:visible');
    const count = await controls.count();
    assert.ok(count > 0);
    // Restore opens on Cancel, which is the second control.
    if (id === 'restore') await page.keyboard.press('Shift+Tab');
    await focused(controls.first(), id + ' first');
    const step = async (key, index) => {
      await page.keyboard.press(key);
      const state = await focused(controls.nth(index), id + ' ' + key + ' → ' + index);
      assert.equal(state.modal, id);
      assert.ok(state.focusVisible, id + ' ' + key + ' keyboard focus');
    };
    await step('Shift+Tab', count - 1);
    if (['drawer', 'import', 'info'].includes(id)) await shot(id + '-reverse');
    await step('Tab', 0);
    for (let i = 1; i < count; i++) await step('Tab', i);
    for (let i = count - 2; i >= 0; i--) await step('Shift+Tab', i);
  }
  async function enterSave(sku, expectedQty) {
    const trigger = `#rows [data-id^="${sku}"] button`;
    await el(trigger).press('Enter');
    if (touch) await tabCycle('drawer');
    else await page.evaluate(() => window.scrollTo(0, 0));
    const input = '#val-promoMultiplier';
    await el(input).fill('1.25');
    const before = await focused(input, sku + ' before Enter');
    if (width === 1440) assert.equal(before.scrollY, 0);
    await page.keyboard.press('Enter');
    const saved = await focused(input, sku + ' Enter');
    assert.ok(saved.focusVisible);
    assert.equal(saved.scrollY, before.scrollY);
    assert.equal(await text(trigger + ' .quantity b'), expectedQty);
    assert.equal((await storage()).items.find(item => item.id.startsWith(sku)).promoMultiplier, 1.25);
    if (width === 1440) {
      await el('#toast').waitFor({ state: 'hidden' });
      const settled = await focused(input, sku + ' after toast');
      assert.equal(settled.scrollY, 0);
      await shot('enter-' + sku.replace(':', ''));
    }
    await closeSim(trigger);
  }
  async function audit(state) {
    const measurement = await page.evaluate(() => {
      const panel = document.querySelector('dialog[open]') || document.body;
      const controls = [...panel.querySelectorAll('input,button,select,a[href]')]
        .map(n => n.getBoundingClientRect()).filter(r => r.height && r.width);
      const overflow = [document.documentElement, panel, ...panel.querySelectorAll(
        '.bar,.sim-scroll,.dialog-body,.view-tools,.time-record,.time-chart,.time-notes,.time-key,.tool-links')]
        .map(n => n.scrollWidth - n.clientWidth);
      return { viewport: innerWidth, overflow: Math.max(...overflow), controls: controls.length,
        minWidth: Math.min(...controls.map(r => r.width)), minHeight: Math.min(...controls.map(r => r.height)),
        focus: document.activeElement.id || document.activeElement.tagName };
    });
    result.states.push({ state, ...measurement });
    assert.equal(measurement.viewport, width, state);
    assert.equal(measurement.overflow, 0, state);
    assert.ok(measurement.controls && measurement.minWidth >= 44 && measurement.minHeight >= 44, state);
  }
  async function download(button, file) {
    const [dl] = await Promise.all([page.waitForEvent('download'), press(button)]);
    assert.ok(dl.suggestedFilename().endsWith(file.slice(file.lastIndexOf('.'))));
    await dl.saveAs(join(dir, file));
    return readFile(join(dir, file), 'utf8');
  }
  async function source(name, count, label, expected) {
    assert.equal(await el('#rows .row').count(), count);
    assert.equal(await text('#source'), label);
    const report = await download('#report', name + '.md');
    const line = report.match(/^- 数据来源：(.+)$/m)?.[1];
    assert.equal(line, expected);
    assert.equal(report.split('\n').filter(l => l.startsWith('| ')).length, count + 2);
    assert.ok(report.includes('共 ' + count + ' 个 SKU'));
    if (name === 'mixed') assert.ok(report.includes('建议补货 1612.3008271 件'));
    result.sources[name] = { count, label, line };
    await audit(name);
  }
  async function upload(file, count, method = 'replace') {
    await press('nav [data-action=import]');
    await focused('#import .dialog-head button');
    await el('#csv').setInputFiles(join(dir, file));
    await page.getByText('可导入 ' + count + ' 条，跳过 0 条', { exact: false }).waitFor();
    await el('#method').selectOption(method);
    await audit('import ' + file + ' ' + method);
    await press('#load');
    await focused('nav [data-action=import]');
  }
  async function openSim(trigger = row) {
    await press(trigger);
    if (touch) await focused('#sim [data-close]');
    await audit('simulator');
  }
  async function closeSim(trigger = row) {
    if (touch) {
      await escape();
      await focused(trigger);
    }
  }
  async function checkLinks() {
    const links = await el('a[data-port]').evaluateAll(anchors => anchors.map(a => ({
      port: a.dataset.port, href: a.href, target: a.target, rel: a.rel, text: a.textContent.trim(),
    })));
    assert.deepEqual(links.map(a => a.port), ['5400', '17070', '5405', '17070', '5405']);
    for (const link of links) {
      assert.equal(link.href, `http://${new URL(page.url()).hostname}:${link.port}/`);
      assert.equal(link.target, '_blank');
      assert.match(link.rel, /noopener/);
    }
    return links;
  }
  async function checkPrint(name, count, units, amount) {
    await page.evaluate(() => {
      window.printStarted = false;
      window.addEventListener('beforeprint', () => { window.printStarted = true; }, { once: true });
    });
    await press('#print');
    await page.waitForFunction(() => window.printStarted);
    const lines = await el('#print-sheet tbody tr').evaluateAll(rows =>
      rows.map(tr => [...tr.cells].map(cell => cell.textContent)));
    assert.equal(lines.length, count);
    const totals = await el('#print-sheet tfoot td').allTextContents();
    assert.deepEqual(totals, [units, '', amount, '']);
    const pdf = await page.pdf({ path: join(dir, name + '.pdf'), preferCSSPageSize: true, printBackground: true });
    const pages = pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length;
    assert.equal(pages, 1);
    assert.equal(await el('#print-sheet').isVisible(), false);
    result[name] = { lines, totals, pages, scope: await text('#print-scope') };
    return lines;
  }
  async function checkTimeline() {
    const chart = '[data-view=timeline]';
    const list = '[data-view=list]';
    await press(chart);
    assert.equal(await el(chart).getAttribute('aria-pressed'), 'true');
    assert.equal(await el('#columns').isVisible(), false);
    assert.deepEqual(await el('.ticks span').allTextContents(), ['今天', '+15 天', '+30 天', '+45 天', '+60 天']);
    assert.equal(await el('.time-record').count(), 20);
    await audit('timeline');
    await el('#views').evaluate(n => n.scrollIntoView({ block: 'start' }));
    await el('#toast').waitFor({ state: 'hidden' });
    await shot('timeline');
    const first = el('.time-record').first();
    assert.match(await first.innerText(), /转空运/);
    assert.match(await first.innerText(), /11-14.*已逾期/);
    assert.match(await first.innerText(), /缺口 18 天/);
    const positions = await el('.time-record').evaluateAll(buttons => buttons.map(button => {
      const rail = button.querySelector('.rail').getBoundingClientRect();
      const at = type => button.querySelector('.rail .' + type)?.style.left ?? null;
      return { id: button.parentElement.dataset.id, left: rail.left, right: rail.right,
        eta: at('eta'), outage: at('outage'), cutoff: at('cutoff') };
    }));
    assert.equal(positions[0].outage, '0%');
    assert.equal(positions[0].eta, '30%');
    assert.ok(positions.some(r => r.cutoff !== null));
    assert.ok(positions.every(r => r.left === positions[0].left && r.right === positions[0].right && r.right <= width));
    result.timeline = { positions, targets: await checkRowTargets(page) };
    const second = '#rows .row:nth-child(2) button';
    await openSim(second);
    assert.match(await text('#product'), /BTL-750-BL.*Mercado Libre Full MX/);
    assert.equal(await el(second).getAttribute('aria-pressed'), 'true');
    await closeSim(second);
    await press('#rows .row:first-child input');
    assert.equal(await text('#order-count'), '1');
    await el('#search').fill('CBL-C-2M');
    assert.equal(await el('.time-record').count(), 3);
    assert.match(await el('.time-record .time-action').first().textContent(), /催运或调拨/);
    await press(list);
    assert.equal(await el('.record').count(), 3);
    await el('#search').fill('');
    assert.equal(await el('#rows input').first().isChecked(), true);
    await press('#rows .row:first-child input');
    assert.equal(await text('#order-count'), '0');
  }
  async function checkThresholds() {
    await copyFile(new URL('./fixtures/threshold.csv', import.meta.url), join(dir, 'threshold.csv'));
    await upload('threshold.csv', 3);
    const counts = await el('#statuses b').allTextContents();
    assert.deepEqual(counts, ['3', '0', '1', '0', '2']);
    assert.equal(await text('#budget'), '$198.00');
    assert.equal(await text('#loss'), '$0.00');
    await press('[data-view=timeline]');
    const etaRow = el('#rows [data-id^="QA-30-ETA:"]');
    const exact = await etaRow.evaluate(row => ['.sellable', '.arrival', '.eta', '.outage'].map(selector => {
      const { left, width } = row.querySelector('.rail ' + selector).style;
      return [left, width];
    }));
    assert.deepEqual(exact, [['0%', '50%'], ['50%', '50%'], ['50%', ''], ['100%', '']]);
    assert.match(await etaRow.innerText(), /在途可接续/);
    assert.equal(await etaRow.locator('.gap').count(), 0);
    await audit('timeline exact ETA');
    await el('#timeline-head').evaluate(n => n.scrollIntoView({ block: 'start' }));
    await el('#toast').waitFor({ state: 'hidden' });
    await shot('timeline-exact');
    await press('[data-view=list]');
    result.thresholds = {};
    for (const [sku, status, lead, safety, days, qty] of [
      ['QA-30', '近期补货', 99, 116, 30, 99],
      ['QA-30-ETA', '库存健康', 103, 119, 60, 0],
      ['QA-30-SAFE', '库存健康', 83, 99, 30, 0],
    ]) {
      const trigger = `#rows [data-id^="${sku}:"] button`;
      assert.equal(await text(trigger + ' .badge'), status);
      assert.equal(await text(trigger + ' .dos b'), '30.0');
      await openSim(trigger);
      const values = await el('.forecast-values b').allTextContents();
      const lines = await el('.legend span').allTextContents();
      const diagnosis = (await text('#diagnosis')).replace(/\s+/g, ' ').trim();
      assert.deepEqual(values, ['3.3', '30.0', String(qty)]);
      assert.deepEqual(lines, ['提前期线 ' + lead, '安全线 ' + safety, '滞销线 396']);
      assert.equal(await text('#diagnosis .badge'), status);
      assert.ok(diagnosis.includes('含在途可售 ' + days + '.0 天'));
      assert.match(diagnosis, /预计断货日 2027-01-28/);
      assert.doesNotMatch(diagnosis, /催运|调货|空运|29 天后/);
      result.thresholds[sku] = { values, lines, diagnosis };
      if (sku === 'QA-30') {
        assert.match(diagnosis, /最晚下单 2026-12-24/);
        await shot('threshold');
        await el('#val-safetyDays').fill('0');
        await el('#val-targetCoverDays').fill('0');
        for (const [promo, expected] of [['1.0999', '库存健康'], ['1.1', '库存健康'], ['1.1001', '断货紧急']]) {
          await el('#val-promoMultiplier').fill(promo);
          await page.keyboard.press('Tab');
          assert.equal(await text('#diagnosis .badge'), expected);
          if (promo === '1.1') assert.deepEqual(await el('.legend span').allTextContents(),
            ['提前期线 99', '安全线 99', '滞销线 396']);
        }
        await press('#revert');
      }
      await closeSim(trigger);
    }
    await press('#select-needed');
    assert.equal(await text('#order-count'), '1');
    const csv = await download('#purchase', 'threshold-order.csv');
    assert.deepEqual(csv.trim().split('\r\n').slice(1), [
      'QA-30,整三十天,US,QA,QA-W,即将补货,99,0,0,3.3,2027-01-28,-5,1,99,2,198.00',
    ]);
    const report = await download('#report', 'threshold.md');
    assert.match(report, /断货风险 0 个，近期补货 1 个，滞销 0 个，健康 2 个/);
    assert.match(report, /即将补货 \| 3\.30 \| 30\.0 \| 2027-01-28 \| 99 \| \$198\.00 \| 已超出安全下单日 5 天/);
    assert.equal(report.match(/健康 \| 3\.30 \| 30\.0 \| 2027-01-28 \| 0 \| \$0\.00/g)?.length, 2);
    assert.doesNotMatch(report, /催运|调货|空运|29 天后/);
    await enterSave('QA-30:', '126');
  }
  try {
    await page.goto(base);
    await el(row).waitFor();
    await shot('overview');
    await audit('overview');
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.activeElement.matches('button:focus-visible') &&
      getComputedStyle(document.activeElement).outlineStyle !== 'none'));
    if (size === '390x568') await checkFastReturn();
    await press('#explain');
    await focused('#info [data-close]');
    await audit('info');
    await tabCycle('info');
    await escape();
    await focused('#explain');
    if (width < 820) {
      await press('#filter-open');
      await audit('filters');
      await tabCycle('filter-dialog');
      await escape();
      await focused('#filter-open');
      await press('#more');
      await tabCycle('menu');
      await escape();
      await focused('#more');
      await press('#more');
    }
    await press('[data-action=new]:visible');
    await focused('#new .dialog-head button');
    await audit('new');
    await tabCycle('new');
    await press('#new [data-close].icon');
    await focused(width < 820 ? '#more' : 'nav [data-action=new]');
    await el('#search').fill('NO-MATCH-P076');
    await audit('empty');
    await press('#clear');
    await focused('#search');
    for (const [mode, daily, urgent, budget] of [
      ['d7', '14', '6', '$17,783.00'], ['d30', '12.07', '5', '$14,889.00'], ['weighted', '12.58', '5', '$15,538.00'],
    ]) {
      await press('[data-mode=' + mode + ']');
      assert.equal(await el('[data-mode][aria-pressed=true]').getAttribute('data-mode'), mode);
      assert.equal((await storage()).velocityMode, mode);
      assert.equal((await el('[data-id="fba-us-west-STD-AL-02"] .daily').innerText()).split('\n').pop(), daily);
      assert.equal(await text('#urgent'), urgent);
      assert.equal(await text('#budget'), budget);
      result.modes[mode] = { daily, urgent, budget };
    }
    const sample = '示例数据，仅供演示';
    assert.ok((await storage()).items.every(i => i.isSample === true));
    await source('default', 20, '示例数据', sample);
    result.links = await checkLinks();
    const needed = await checkPrint('print-all', 10, '2340', '$15,538.00');
    assert.equal(needed.filter(line => line[0].startsWith('STD-AL-02')).length, 2);
    await checkTimeline();
    result.targets = await checkRowTargets(page);
    if (width === 390) {
      // Replay the reviewer's rightmost-pixel click, then toggle back by touch.
      const y = height / 2;
      const edge = await el('#rows input').first().evaluate((input, y) => {
        input.scrollIntoView({ block: 'center', behavior: 'instant' });
        return { x: 59, y, scrollY, hit: document.elementFromPoint(59, y) === input };
      }, y);
      assert.ok(edge.hit, JSON.stringify(edge));
      await page.mouse.click(59, y);
      edge.mouseCount = Number(await text('#order-count'));
      assert.equal(edge.mouseCount, 1);
      assert.equal(await el('#drawer').isVisible(), false);
      await page.touchscreen.tap(59, y);
      edge.touchCount = Number(await text('#order-count'));
      assert.equal(edge.touchCount, 0);
      assert.equal(await el('#drawer').isVisible(), false);
      result.edge = edge;
    }
    await openSim();
    await shot('simulator');
    if (touch) await tabCycle('drawer');
    const promo = el('#val-promoMultiplier');
    const track = el('#range-promoMultiplier');
    await track.scrollIntoViewIfNeeded();
    const box = await track.boundingBox();
    await page[touch ? 'touchscreen' : 'mouse'][touch ? 'tap' : 'click'](box.x + box.width * 0.7, box.y + box.height / 2);
    assert.match(await promo.inputValue(), /^[23](?:\.\d{1,2})?$/);
    await press('#revert');
    assert.equal(await promo.inputValue(), '1');
    await promo.fill('1.25');
    assert.equal(await text('#draft-label'), '未保存');
    assert.equal(await text('.forecast-values div:last-child b'), '900');
    assert.equal(await text(row + ' .quantity b'), '660');
    await press('#save');
    await focused('#save');
    await press('#add');
    await closeSim();
    await page.reload();
    assert.equal(await text(row + ' .quantity b'), '900');
    assert.equal(await text('#order-count'), '1');
    const csv = await download('#purchase', 'purchase.csv');
    assert.ok(csv.startsWith('\uFEFFSKU,'));
    const orders = csv.trim().split('\r\n');
    assert.equal(orders.length, 2);
    assert.match(orders[1], /^STD-AL-02,.*?,60,900,5\.8,5220\.00$/);
    result.purchase = orders[1];
    const [ordered] = await checkPrint('print-selected', 1, '900', '$5,220.00');
    assert.match(ordered[0], /^STD-AL-02/);
    assert.match(ordered[1], /^FBA US 美西/);
    assert.deepEqual(ordered.slice(2), ['900', '60', '$5,220.00', '2026-11-14已逾期']);
    await writeFile(join(dir, 'custom.csv'), custom);
    await upload('custom.csv', 1);
    await source('custom', 1, '已导入本地 CSV', '导入数据');
    const original = (await storage()).items[0];
    assert.equal(original.isSample, false);
    assert.equal(original.unitCost, 1.234567891234);
    assert.equal(original.unitPrice, 12.34567890123);
    await openSim();
    for (const [key, [start, up]] of Object.entries(inputs)) {
      const number = el('#val-' + key);
      const range = el('#range-' + key);
      async function check(value) {
        assert.equal(await number.inputValue(), value, key + ' number');
        assert.equal(await range.inputValue(), value, key + ' range');
      }
      await check(start);
      await range.press('ArrowRight');
      await check(up);
      await number.press('ArrowDown');
      await check(start);
      await number.press('ArrowUp');
      await check(up);
      await range.press('ArrowLeft');
      await check(start);
      assert.equal(await text('#draft-label'), '实时测算');
      result.precision[key] = [start, up, start];
    }
    for (const [start, up] of [['1.12', '1.13'], ['2.01', '2.02']]) {
      await promo.fill(start);
      await promo.press('ArrowUp');
      assert.equal(await promo.inputValue(), up);
      await track.press('ArrowLeft');
      assert.equal(await promo.inputValue(), start);
    }
    const safety = el('#val-safetyDays');
    await safety.fill('1.000001');
    await safety.press('ArrowDown');
    assert.equal(await safety.inputValue(), '0.000001');
    await safety.fill('1e-7');
    await el('#range-safetyDays').press('ArrowRight');
    assert.equal(await safety.inputValue(), '1.0000001');
    await press('#revert');
    await el('#val-leadTimeDays').press('ArrowUp');
    await press('#save');
    await closeSim();
    await page.reload();
    assert.deepEqual((await storage()).items[0], { ...original, leadTimeDays: 36.123456789 });
    await openSim();
    for (const [key, [start, up]] of Object.entries(inputs)) {
      assert.equal(await el('#val-' + key).inputValue(), key === 'leadTimeDays' ? up : start);
    }
    await closeSim();
    await press('nav [data-action=import]');
    await tabCycle('import');
    const template = await download('#import [data-action=template]', 'template.csv');
    assert.equal(template.trim().split('\n').length, 6);
    assert.ok(template.startsWith('\uFEFFid,sku,'));
    await escape();
    await focused('nav [data-action=import]');
    await upload('template.csv', 5);
    assert.match(await text('#toast'), /5 条示例/);
    await page.reload();
    assert.ok((await storage()).items.every(i => i.isSample === true));
    await source('template', 5, '示例数据', sample);
    await upload('custom.csv', 1, 'append');
    await source('mixed', 6, '混合', '示例数据 5 条，导入数据 1 条（混合）');
    await checkThresholds();
    if (width < 820) {
      await press('#more');
      await audit('menu');
    }
    await press('[data-action=restore]:visible');
    await focused('#restore [autofocus]');
    await audit('restore');
    await tabCycle('restore');
    await press('#confirm-restore');
    await focused(width < 820 ? '#more' : 'nav [data-action=restore]');
    assert.equal(await storage(), null);
    await source('restored', 20, '示例数据', sample);
    assert.equal(await text(row + ' .quantity b'), '660');
    assert.equal(await text('#order-count'), '0');
    assert.equal(await readFile(join(dir, 'default.md'), 'utf8'), await readFile(join(dir, 'restored.md'), 'utf8'));
    await enterSave('fba-us-west-STD-AL-02', '900');
    if (width === 1440) {
      // Exercise another preview hostname, without requiring the three other tools to run.
      await page.goto(base.replace('127.0.0.1', 'localhost'));
      result.localLinks = await checkLinks();
      await page.context().route(/^http:\/\/localhost:(5400|17070|5405)\/$/, route => route.fulfill({ body: 'test' }));
      for (const port of ['5400', '17070', '5405']) {
        const [popup] = await Promise.all([
          page.waitForEvent('popup'), press(`[data-port="${port}"]:visible`),
        ]);
        await popup.waitForLoadState();
        assert.equal(popup.url(), `http://localhost:${port}/`);
        assert.equal(await popup.evaluate(() => window.opener), null);
        await popup.close();
      }
    }
    assert.deepEqual(result.errors, []);
    console.log(size, 'PASS', result.states.length, 'layout checks, no browser errors');
    return result;
  } catch (error) {
    await shot('failure');
    await writeFile(join(dir, 'failure.json'), JSON.stringify({ ...result, message: error.stack }, null, 2));
    throw new Error(size + ' ' + error.message, { cause: error });
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch();
try {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const runs = await Promise.allSettled(viewports.map(v => run(browser, ...v)));
  const failures = runs.filter(r => r.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(r => r.reason), 'Browser regression failed');
  const report = { head, base, chromium: browser.version(), results: runs.map(r => r.value) };
  await writeFile(join(output, 'regression.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  await browser.close();
}
