import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizeItem, evaluateItem, summarizeInventory, filterAndSortItems, projectTimeline, purchasePlan,
} from '../src/core/engine.js';
import { parseInventoryCsv, exportReplenishCsv, exportInventoryMarkdown } from '../src/core/io.js';
import { createStorage } from '../src/core/storage.js';
import { SAMPLE_ITEMS, CSV_TEMPLATE } from '../src/data/catalog.js';
import { steppedValue } from '../src/core/step.js';

const options = { referenceDate: '2026-12-29' };
const base = Object.freeze({
  id: '1', sku: 'LX-001', name: '旅行收纳包', market: 'US', channel: 'Amazon', warehouse: 'LAX',
  sales7d: 70, sales30d: 300, sales90d: 900, promoMultiplier: 1,
  sellableStock: 300, inboundStock: 0, inboundEtaDays: 0, reservedStock: 11,
  leadTimeDays: 10, safetyDays: 3, targetCoverDays: 20, overstockDays: 90,
  unitPrice: 12, unitCost: 4, moq: 24, isSample: true,
});
const evaluate = (changes, opts) => evaluateItem({ ...base, ...changes }, { ...options, ...opts });
const noSales = { sales7d: 0, sales30d: 0, sales90d: 0 };

test('字段标准化对无值、负数和非有限数安全，零天数合法', () => {
  for (const raw of [null, {}, { sales7d: NaN, unitCost: -2, unitPrice: Infinity,
    inboundStock: '非法', leadTimeDays: ' ', moq: 0 }]) {
    const item = normalizeItem(raw);
    for (const value of Object.values(item)) {
      if (typeof value === 'number') assert.ok(Number.isFinite(value) && value >= 0);
    }
    assert.ok(item.moq > 0);
    assert.equal(item.isSample, false);
  }
  assert.equal(normalizeItem({ safetyDays: 0 }).safetyDays, 0);
  assert.equal(normalizeItem({ overstockDays: ' ' }).overstockDays, 120);
});

test('标准化和反复编辑保留未修改的高精度值及示例标记', () => {
  const precise = {
    unitPrice: 17.950987654321, unitCost: 0.007123456789123, storageFeeMonthly: 0.000000013456,
    promoMultiplier: 1.234567891234, sales7d: 51.3820471, inboundEtaDays: 4.32846123,
  };
  const original = Object.freeze({ ...base, ...precise });
  const first = evaluateItem(original).item;
  const second = evaluateItem({ ...first, sellableStock: 123 }).item;
  for (const [key, value] of Object.entries(precise)) assert.equal(second[key], value);
  assert.equal(second.isSample, true);
  assert.deepEqual(normalizeItem(first), first);
  assert.equal(original.sellableStock, 300);
});

test('三个滚动窗口独立折算日销，支持加权、近 7 天、近 30 天和大促倍数', () => {
  const changes = { sales7d: 140, sales30d: 240, sales90d: 360, promoMultiplier: 1.25 };
  const result = evaluate(changes);
  assert.deepEqual(result.dailySales, { d7: 20, d30: 8, d90: 4, weighted: 13.4, baseDaily: 13.4, effectiveDaily: 16.75 });
  assert.equal(result.reorderPoint, 218);
  assert.equal(evaluate(changes, { velocityMode: 'd7' }).dailySales.effectiveDaily, 25);
  assert.equal(evaluate(changes, { velocityMode: 'd30' }).dailySales.effectiveDaily, 10);
});

test('有销量且现货为零时亮红灯，含在途的 DOS 和占压资金独立计算', () => {
  const result = evaluate({ sellableStock: 0, inboundStock: 300, inboundEtaDays: 0 });
  assert.equal(result.status, 'stockout_risk');
  assert.equal(result.dosSellable, 0);
  assert.equal(result.dosTotal, 30);
  assert.equal(result.stockoutDate, '2026-12-29');
  assert.equal(result.inventoryValue, 1200);
  assert.equal(result.suggestedOrderQty, 0);
  assert.equal(result.estimatedStockoutLoss, 0);
  assert.match(result.diagnosis.headline, /售罄/);
});

test('现货不足且无在途，按提前期内缺口估算销售额损失', () => {
  const result = evaluate({ sellableStock: 25 });
  assert.equal(result.dosSellable, 2.5);
  assert.equal(result.stockoutDate, '2026-12-31');
  assert.equal(result.status, 'stockout_risk');
  assert.equal(result.estimatedStockoutLoss, 900);
  assert.equal(result.reorderDeadlineDays, -11);
  assert.equal(result.inboundCoversGap, false);
  assert.match(result.diagnosis.actionItems.join(''), /空运/);
});

test('在途恰好赶上售罄且数量够用，可推迟下单，不重复扣减预留库存', () => {
  const result = evaluate({ sellableStock: 50, inboundStock: 250, inboundEtaDays: 5 });
  assert.equal(result.inboundCoversGap, true);
  assert.equal(result.status, 'healthy');
  assert.equal(result.dosSellable, 5);
  assert.equal(result.dosTotal, 30);
  assert.equal(result.reorderDeadlineDays, 17);
  assert.equal(result.estimatedStockoutLoss, 0);
});

test('在途能赶上但总量撑不到新货到仓，仍然亮红灯', () => {
  const result = evaluate({ sellableStock: 50, inboundStock: 20, inboundEtaDays: 3 });
  assert.equal(result.inboundCoversGap, true);
  assert.equal(result.status, 'stockout_risk');
  assert.equal(result.estimatedStockoutLoss, 360);
});

test('在途晚到不抵消到仓前的损失，不重复计算两段缺口', () => {
  const late = evaluate({ sellableStock: 30, inboundStock: 300, inboundEtaDays: 6 });
  assert.equal(late.inboundCoversGap, false);
  assert.equal(late.status, 'stockout_risk');
  assert.equal(late.estimatedStockoutLoss, 360);
  assert.equal(late.suggestedOrderQty, 0);
  assert.match(late.diagnosis.actionItems.join(''), /避免重复采购/);
  assert.equal(evaluate({ sellableStock: 30, inboundStock: 20, inboundEtaDays: 6 }).estimatedStockoutLoss, 600);
  assert.equal(evaluate({ sellableStock: 30, inboundStock: 300, inboundEtaDays: 15 }).estimatedStockoutLoss, 840);
});

test('缺少在途 ETA 时不默认已到货', () => {
  const result = evaluate({ sellableStock: 20, inboundStock: 400, inboundEtaDays: undefined });
  assert.equal(result.status, 'stockout_risk');
  assert.equal(result.estimatedStockoutLoss, 960);
});

test('提前期相等、低于安全线、下单日恰好 14 天与超过 14 天的分界', () => {
  assert.equal(evaluate({ sellableStock: 100 }).status, 'reorder_soon');
  assert.equal(evaluate({ sellableStock: 120, targetCoverDays: 0 }).status, 'reorder_soon');
  assert.equal(evaluate({ sellableStock: 270 }).status, 'reorder_soon');
  assert.equal(evaluate({ sellableStock: 280 }).status, 'healthy');
  assert.equal(evaluate({ sellableStock: 130, targetCoverDays: 3 }).status, 'healthy');
});

test('补货量计入在途和到货后覆盖天数，仅正缺口向上取 MOQ 整数倍', () => {
  assert.equal(evaluate({ sellableStock: 299 }).suggestedOrderQty, 24);
  assert.equal(evaluate({ sellableStock: 250, inboundStock: 2 }).suggestedOrderQty, 48);
  assert.equal(evaluate({ sellableStock: 250, inboundStock: 1 }).suggestedOrderQty, 72);
  assert.equal(evaluate({ sellableStock: 250, inboundStock: 50 }).suggestedOrderQty, 0);
  assert.equal(evaluate({ sellableStock: 301 }).suggestedOrderQty, 0);
  assert.equal(evaluate({}).reorderPoint, 130);
});

test('促销倍数的浮点误差不增加采购批次，真实的微小缺口仍按 MOQ 补足', () => {
  const promo = { sales7d: 21, sales30d: 90, sales90d: 270, promoMultiplier: 1.1 };
  assert.equal(evaluate({ ...promo, sellableStock: 99 }).suggestedOrderQty, 0);
  assert.equal(evaluate({ ...promo, sellableStock: 75 }).suggestedOrderQty, 24);
  assert.equal(evaluate({ ...promo, sellableStock: 75, promoMultiplier: 1.100000000001 }).suggestedOrderQty, 48);
});

test('99 件按日销 3.3 精确覆盖 30 天，状态、到货、下单日与导出一致', () => {
  const csv = readFileSync(new URL('./fixtures/threshold.csv', import.meta.url), 'utf8');
  const { rows, warnings } = parseInventoryCsv(csv);
  assert.deepEqual(warnings, []);
  const results = rows.map(row => evaluateItem(row, options));
  assert.deepEqual(results.map(r => r.status), ['reorder_soon', 'healthy', 'healthy']);
  for (const r of results) {
    assert.equal(r.dailySales.effectiveDaily, 3.3);
    assert.equal(r.dosSellable, 30);
    assert.equal(r.stockoutDate, '2027-01-28');
    assert.equal(r.estimatedStockoutLoss, 0);
    assert.equal(r.overstockPoint, 396);
  }
  const [order, eta, safe] = results;
  assert.equal(order.leadTimePoint, 99);
  assert.equal(order.reorderDeadlineDays, -5);
  assert.equal(order.suggestedOrderQty, 99);
  assert.equal(eta.inboundCoversGap, true);
  assert.equal(eta.dosTotal, 60);
  assert.equal(eta.reorderDeadlineDays, 24);
  assert.equal(safe.reorderPoint, 99);
  assert.equal(safe.reorderDeadlineDays, 0);
  const summary = summarizeInventory(results);
  assert.equal(summary.purchaseBudget, 198);
  assert.match(exportReplenishCsv(results), /即将补货,99,0,0,3\.3,2027-01-28,-5,1,99,2,198\.00/);
  const report = exportInventoryMarkdown(summary, results, options);
  assert.equal(report.match(/2027-01-28/g)?.length, 3);
  assert.match(report, /已超出安全下单日 5 天/);
  assert.doesNotMatch(report, /29 天后|空运|催运|调货/);
});

test('时间线在 99 ÷ 3.3 的第 30 天无缝接续到第 60 天，未提前标出缺货', () => {
  const row = evaluate({ sellableStock: 99, inboundStock: 99, inboundEtaDays: 30,
    sales7d: 21, sales30d: 90, sales90d: 270, promoMultiplier: 1.1 });
  assert.deepEqual(projectTimeline(row), {
    segments: [{ kind: 'sellable', from: 0, end: 30 }, { kind: 'arrival', from: 30, end: 60 }],
    eta: 30, outage: 60, gap: 0, deadline: null,
  });
});

test('在途提前到仓从现货耗尽时接续，仍然不足时按总续航给出断货点', () => {
  const row = evaluate({ sellableStock: 50, inboundStock: 20, inboundEtaDays: 2 });
  assert.deepEqual(projectTimeline(row), {
    segments: [{ kind: 'sellable', from: 0, end: 5 }, { kind: 'arrival', from: 5, end: 7 }],
    eta: 2, outage: 7, gap: 0, deadline: -6,
  });
});

test('在途晚到时保留首次缺口，到货后的货量不抵扣错失的销量，也不重复下单', () => {
  const row = evaluate({ sellableStock: 50, inboundStock: 300, inboundEtaDays: 8.5 });
  assert.deepEqual(projectTimeline(row), {
    segments: [{ kind: 'sellable', from: 0, end: 5 }, { kind: 'gap', from: 5, end: 8.5 },
      { kind: 'arrival', from: 8.5, end: 38.5 }],
    eta: 8.5, outage: 5, gap: 3.5, deadline: null,
  });
  assert.equal(row.status, 'stockout_risk');
});

test('时间线只截取 60 天内的条带，零库存、远期到货和零日销不伪造标记', () => {
  const late = projectTimeline(evaluate({ sellableStock: 0, inboundStock: 10, inboundEtaDays: 61 }));
  assert.deepEqual(late.segments, [{ kind: 'gap', from: 0, end: 60 }]);
  assert.equal(late.outage, 0);
  assert.equal(late.eta, 61);
  const long = projectTimeline(evaluate({ sellableStock: 680 }));
  assert.deepEqual(long.segments, [{ kind: 'sellable', from: 0, end: 60 }]);
  assert.equal(long.outage, 68);
  assert.deepEqual(projectTimeline(evaluate(noSales)), {
    segments: [], eta: null, outage: null, deadline: null, gap: 0,
  });
});

test('打印按仓库记录勾选，未选时覆盖全部需补货商品，跳过零建议量', () => {
  const west = evaluate({ id: 'US-W', sellableStock: 50 });
  const east = evaluate({ id: 'US-E', sellableStock: 290, warehouse: 'JFK' });
  const rows = [west, east, evaluate({})];
  assert.deepEqual(purchasePlan(rows, new Set()), {
    rows: [west, east], suggestedOrderQty: 288, purchaseBudget: 1152,
  });
  assert.deepEqual(purchasePlan(rows, new Set(['US-E'])), {
    rows: [east], suggestedOrderQty: 24, purchaseBudget: 96,
  });
  assert.deepEqual(purchasePlan([evaluate({})], new Set()), {
    rows: [], suggestedOrderQty: 0, purchaseBudget: 0,
  });
});

test('临界倍率两侧保留真实差异，恰好 30 天不报断货', () => {
  const row = { sellableStock: 99, sales7d: 21, sales30d: 90, sales90d: 270,
    leadTimeDays: 30, safetyDays: 0, targetCoverDays: 0, moq: 1 };
  for (const promoMultiplier of [1.0999, 1.1, 1.100000000001, 1.1001]) {
    const r = evaluate({ ...row, promoMultiplier });
    const short = promoMultiplier > 1.1;
    assert.equal(r.status, short ? 'stockout_risk' : 'healthy');
    assert.equal(r.reorderPoint, short ? 100 : 99);
    assert.equal(r.reorderDeadlineDays, short ? -1 : 0);
    assert.equal(r.stockoutDate, short ? '2027-01-27' : '2027-01-28');
    assert.equal(r.suggestedOrderQty, short ? 1 : 0);
    assert.equal(r.estimatedStockoutLoss > 0, short);
  }
});

test('小数天的相等比较与日期差按计算尺度消除误差，库存线不多取一件', () => {
  const row = { sales7d: 7, sales30d: 30, sales90d: 90, sellableStock: 18.06,
    promoMultiplier: 0.6, leadTimeDays: 30.1, safetyDays: 0, targetCoverDays: 0 };
  assert.equal(evaluate(row).status, 'healthy');
  assert.equal(evaluate({ ...row, leadTimeDays: 27.1, safetyDays: 5 }).reorderDeadlineDays, -2);
  const eta = evaluate({ ...row, inboundStock: 18.06, inboundEtaDays: 30.1, leadTimeDays: 60.2 });
  assert.equal(eta.inboundCoversGap, true);
  assert.equal(eta.status, 'healthy');
  const line = evaluate({ ...row, sellableStock: 7, promoMultiplier: 0.07, leadTimeDays: 100, overstockDays: 100 });
  assert.deepEqual([line.leadTimePoint, line.reorderPoint, line.overstockPoint], [7, 7, 7]);
  assert.equal(line.status, 'healthy');
});

test('小数起订量按整数批次补货，汇总与导出的简报不出现浮点尾数', () => {
  const order = sellableStock => evaluate({ sellableStock, moq: 0.1 });
  assert.equal(order(299.75).suggestedOrderQty, 0.3);
  const rows = [order(299.95), order(299.85)];
  const summary = summarizeInventory(rows);
  assert.equal(summary.suggestedOrderQty, 0.3);
  assert.match(exportInventoryMarkdown(summary, rows, options), /建议补货 0\.3 件/);
});

test('无销量时没有无穷 DOS、断货日或下单期限，有库存则全量滞销', () => {
  const result = evaluate(noSales);
  assert.equal(result.status, 'overstock');
  assert.equal(result.excessUnits, 300);
  assert.equal(result.excessCapital, 1200);
  assert.equal(result.estimatedStockoutLoss, 0);
  assert.equal(result.suggestedOrderQty, 0);
  assert.equal(result.inboundCoversGap, false);
  for (const field of ['dosSellable', 'dosTotal', 'stockoutDate', 'reorderDeadlineDays']) {
    assert.equal(result[field], null);
  }
  assert.match(result.diagnosis.actionItems.join(''), /清仓/);
  assert.equal(evaluate({ ...noSales, sellableStock: 0 }).status, 'healthy');
});

test('滞销只计超过覆盖线的可售件数，含在途货值单独汇总', () => {
  const result = evaluate({ sellableStock: 923, inboundStock: 50 });
  assert.equal(result.status, 'overstock');
  assert.equal(result.excessUnits, 23);
  assert.equal(result.excessCapital, 92);
  assert.equal(result.inventoryValue, 3892);
  assert.equal(evaluate({ sellableStock: 900 }).status, 'healthy');
});

test('断货日跨年和闰日无时区偏移，超过 365 天不预测', () => {
  assert.equal(evaluate({ sellableStock: 39 }).stockoutDate, '2027-01-01');
  assert.equal(evaluate({ sellableStock: 10 }, { referenceDate: '2028-02-28' }).stockoutDate, '2028-02-29');
  assert.equal(evaluate({ sellableStock: 3650 }).stockoutDate, '2027-12-29');
  assert.equal(evaluate({ sellableStock: 3651 }).stockoutDate, null);
});

const all = [
  evaluate({ id: 'green', market: 'JP', channel: 'Rakuten', warehouse: 'NRT' }),
  evaluate({ id: 'red', sellableStock: 0, sku: 'TR-20' }),
  evaluate({ id: 'purple', sellableStock: 1000, name: '水壶' }),
  evaluate({ id: 'yellow', sellableStock: 120, sku: 'TR-2' }),
];

test('四种状态互斥，汇总含总货值、断货损失、滞销占压、建议采购件数与成本', () => {
  const total = summarizeInventory(all);
  assert.equal(total.totalSkus, 4);
  for (const key of ['stockoutRisk', 'reorderSoon', 'overstock', 'healthy']) assert.equal(total[key], 1);
  assert.equal(total.inventoryValue, 5680);
  assert.equal(total.estimatedStockoutLoss, 1200);
  assert.equal(total.excessCapital, 400);
  assert.equal(total.suggestedOrderQty, 504);
  assert.equal(total.purchaseBudget, 2016);
  assert.equal(summarizeInventory([]).purchaseBudget, 0);
});

test('组合筛选统一处理搜索、站点、渠道、仓库、状态、补货与已勾选', () => {
  const query = { search: ' tr-', market: 'US', channel: 'Amazon', warehouse: 'LAX',
    status: 'stockout_risk', onlyReplenish: true, onlySelected: true, selectedIds: new Set(['red', 'yellow']) };
  assert.deepEqual(filterAndSortItems(all, query), [all[1]]);
  assert.deepEqual(filterAndSortItems(all, { search: '水壶' }), [all[2]]);
  assert.deepEqual(filterAndSortItems(all, { onlyReplenish: true }), [all[1], all[3]]);
  assert.deepEqual(filterAndSortItems(all, { onlySelected: true }), []);
  assert.deepEqual(filterAndSortItems(all, { onlySelected: true, selectedIds: ['green'] }), [all[0]]);
  for (const key of ['channel', 'market', 'warehouse', 'status']) {
    assert.deepEqual(filterAndSortItems(all, { [key]: 'XYZ' }), []);
    assert.equal(filterAndSortItems(all, { [key]: 'all' }).length, 4);
  }
});

test('排序支持预警顺序、数值、自然 SKU 和日销，空值始终置后且不改输入', () => {
  const ids = rows => rows.map(row => row.item.id);
  assert.deepEqual(ids(filterAndSortItems(all, { sortBy: 'status' })), ['red', 'yellow', 'purple', 'green']);
  assert.deepEqual(ids(filterAndSortItems(all, { search: 'TR-', sortBy: 'sku' })), ['yellow', 'red']);
  const more = [evaluate({ ...noSales, id: 'zero' }), ...all, evaluate({ id: 'fast', promoMultiplier: 3 })];
  assert.equal(filterAndSortItems(more, { sortBy: 'dailySales', sortDir: 'desc' })[0].item.id, 'fast');
  for (const sortDir of ['asc', 'desc']) {
    assert.equal(filterAndSortItems(more, { sortBy: 'dosSellable', sortDir }).at(-1).item.id, 'zero');
  }
  assert.deepEqual(ids(all), ['green', 'red', 'purple', 'yellow']);
});

test('CSV 支持 BOM、双引号转义、跨行备注、千分位、中文单位和原始小数', () => {
  const csv = '\uFEFFSKU,商品名称,国家,平台,仓库,可售库存（件）,在途库存,近7天销量,30日销量,90天销量,成本价(USD),大促倍数,备注,isSample\r\n' +
    '001,"折叠""桌"",白",US,Amazon,LAX,"1,234",20,7,80,200,"$1,024.123456789",125%,"首行\r\n第二行",true\r\n';
  const { rows, warnings, skippedCount } = parseInventoryCsv(csv);
  assert.equal(skippedCount, 0);
  assert.deepEqual(warnings, []);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.sku, '001');
  assert.equal(row.name, '折叠"桌",白');
  assert.equal(row.note, '首行\n第二行');
  assert.equal(row.sellableStock, 1234);
  assert.equal(row.unitCost, 1024.123456789);
  assert.equal(row.sales7d, 7);
  assert.equal(row.sales30d, 80);
  assert.equal(row.sales90d, 200);
  assert.equal(row.promoMultiplier, 1.25);
  assert.equal(row.isSample, false);
});

test('TSV 识别英文蛇形、空格和大小写表头，保留 SKU 跨仓记录', () => {
  const tsv = '\nSeller SKU\tProduct Name\twarehouse\tINBOUND_ETA_DAYS\t7d Sales\tUnit Cost\tmoq\n' +
    'X\t"Water\tBottle"\tFBA\t5\t120\t0.001234567890123\t12\nX\tBottle\tEU\t3\t2\t5\t6';
  const { rows, skippedCount } = parseInventoryCsv(tsv);
  assert.equal(skippedCount, 0);
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.equal(rows[0].name, 'Water\tBottle');
  assert.equal(rows[0].sales7d, 120);
  assert.equal(rows[0].inboundEtaDays, 5);
  assert.equal(rows[0].unitCost, 0.001234567890123);
  assert.equal(rows[0].moq, 12);
});

test('样例结构 27 字段往返时，除来源外不丢失精度或元数据', () => {
  const raw = { ...base, currency: 'USD', shippingMode: '海运', category: '收纳',
    note: '保留备注', storageFeeMonthly: 0.00000123456789 };
  const csv = [Object.keys(raw).join(','), Object.values(raw).join(',')].join('\n');
  const { rows, warnings } = parseInventoryCsv(csv);
  assert.deepEqual(warnings, []);
  assert.deepEqual(rows, [{ ...raw, isSample: false }]);
});

test('脏行不移位或静默置零，指出物理行号，正常行继续导入', () => {
  const csv = 'SKU,name,sellableStock\nA,"多行\n备注",12\n,无货号,3\nB,非法,abc\n\n' +
    'C,负库存,-8\nD,多列,10,000\nE,正常,42\nE,重复,4\nF,"未闭合,2';
  const { rows, warnings, skippedCount } = parseInventoryCsv(csv);
  assert.deepEqual(rows.map(row => row.sku), ['A', 'E']);
  assert.equal(skippedCount, 6);
  assert.equal(warnings.length, 6);
  assert.deepEqual(warnings.map(w => Number(w.match(/第 (\d+) 行/)[1])), [4, 5, 7, 8, 10, 11]);
  assert.match(warnings[0], /SKU/);
  assert.match(warnings.at(-1), /引号/);
});

test('空文件、缺失 SKU 列、错误千分位和溢出值均有提示', () => {
  assert.ok(parseInventoryCsv(' \n\r\n').warnings.length > 0);
  const missing = parseInventoryCsv('name,库存\nA,2\nB,3');
  assert.deepEqual(missing.rows, []);
  assert.equal(missing.skippedCount, 2);
  assert.match(missing.warnings[0], /SKU/);
  const invalid = parseInventoryCsv('sku;unitCost\nA;12,34\nB;1e400\nC;3.14');
  assert.equal(invalid.skippedCount, 2);
  assert.equal(invalid.rows[0].unitCost, 3.14);
});

test('采购清单仅导出正补货量，含 BOM、CRLF、金额和安全的文本', () => {
  const order = evaluate({ sku: '=1+2', name: '新品,"白"\n大号', sellableStock: 0, unitCost: 3.123456789 });
  const csv = exportReplenishCsv([order, evaluate({}), evaluate(noSales)]);
  assert.ok(csv.startsWith('\uFEFFSKU,'));
  assert.equal(csv.split('\r\n').length, 3);
  assert.match(csv, /建议补货量/);
  assert.match(csv, /采购预算/);
  assert.match(csv, /'=1\+2,"新品,""白""\n大号"/);
  assert.match(csv, /,-13,24,312,3\.123456789,974\.52\r\n$/);
  assert.ok(!csv.includes('LX-001'));
  assert.equal(exportReplenishCsv([]).split('\r\n').length, 2);
});

test('Markdown 清晰标注示例、导入和混合来源，转义表格并列出采购决策', () => {
  const local = evaluate({ isSample: false, name: 'A|B\n<script>', sellableStock: 0 });
  const report = rows => exportInventoryMarkdown(summarizeInventory(rows), rows, options);
  assert.match(report(all), /数据来源：示例数据/);
  assert.match(report([local]), /数据来源：导入数据/);
  assert.match(report([]), /暂无数据/);
  const md = report([all[0], local]);
  assert.match(md, /混合/);
  assert.match(md, /2026-12-29/);
  assert.match(md, /A\\\|B &lt;script&gt;/);
  assert.match(md, /建议补货 312 件/);
  assert.match(md, /采购预算 \$1248\.00/);
  assert.match(md, /立即安排/);
  assert.doesNotMatch(md, /undefined|NaN|Infinity|<script>/);
});

test('真实模板含 BOM 或 CRLF 时回导仍为五条示例，简报与内置样例一致', () => {
  for (const text of [CSV_TEMPLATE, '\uFEFF' + CSV_TEMPLATE.replaceAll('\n', '\r\n')]) {
    const { rows, warnings, skippedCount } = parseInventoryCsv(text);
    assert.equal(skippedCount, 0);
    assert.deepEqual(warnings, []);
    assert.deepEqual(rows, SAMPLE_ITEMS.slice(0, 5));
    const evaluated = rows.map(row => evaluateItem(row, options));
    const brief = exportInventoryMarkdown(summarizeInventory(evaluated), evaluated, options);
    assert.match(brief, /数据来源：示例数据，仅供演示/);
  }
});

test('只复用样例 ID、SKU 或 isSample 标记的自定义数据不能冒充示例', () => {
  const { id, sku } = SAMPLE_ITEMS[0];
  const { rows } = parseInventoryCsv(`id,sku,isSample\n${id},${sku},true\nother,MY-NEW,true\n`);
  assert.deepEqual(rows.map(row => row.isSample), [false, false]);
});

test('局部改过的模板行单独按导入数据统计，简报区分混合来源', () => {
  const csv = CSV_TEMPLATE.replace(SAMPLE_ITEMS[2].name, '新的商品名称');
  const { rows, skippedCount } = parseInventoryCsv(csv);
  assert.equal(skippedCount, 0);
  assert.deepEqual(rows.map(row => row.isSample), [true, true, false, true, true]);
  const evaluated = rows.map(row => evaluateItem(row, options));
  assert.match(exportInventoryMarkdown(summarizeInventory(evaluated), evaluated, options),
    /示例数据 4 条，导入数据 1 条（混合）/);
});

test('大促倍数步长 0.01，其他参数步长 1，保留小数并可反向往返', () => {
  for (const [start, step, next] of [
    [1.12, 0.01, 1.13], [2.01, 0.01, 2.02], [3.99, 0.01, 4],
    [1.234567891234, 0.01, 1.244567891234], [1.2345678912345678, 0.01, 1.2445678912345678],
    [35.123456789, 1, 36.123456789], [7.1, 1, 8.1], [30.000001, 1, 31.000001],
    [12.3456789, 1, 13.3456789], [3.14159265, 1, 4.14159265],
  ]) {
    assert.equal(steppedValue(start, step, 1), next);
    assert.equal(steppedValue(next, step, -1), start);
    assert.equal(steppedValue(start, step, 0), start);
  }
  assert.equal(steppedValue(1.12, 0.01, 27), 1.39);
});

test('步进跨越小数点时保留前导零，科学计数法也可加减', () => {
  assert.equal(steppedValue(1.000001, 1, -1), 0.000001);
  assert.equal(steppedValue(1e-7, 1, 1), 1.0000001);
  assert.equal(steppedValue(1.00000001, 1, -1), 1e-8);
});

function localLike() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

test('存储的默认键和自定义键隔离，跨实例读取，重置只影响本键', () => {
  const disk = localLike();
  const storage = createStorage(disk);
  const alternate = createStorage(disk, 'another');
  assert.equal(storage.load(), null);
  const data = { items: [base], selectedIds: ['1'], velocityMode: 'd30' };
  assert.equal(storage.save(data), true);
  assert.deepEqual(JSON.parse(disk.getItem('p076_inventory_v1')), data);
  assert.deepEqual(createStorage(disk).load(), data);
  assert.equal(alternate.save({ count: 7 }), true);
  assert.equal(storage.reset(), true);
  assert.equal(storage.load(), null);
  assert.deepEqual(alternate.load(), { count: 7 });
});

test('存储不可用时保留本次内存快照，不共享读写引用', () => {
  const fail = () => { throw new Error('denied'); };
  for (const disk of [null, { getItem: fail, setItem: fail, removeItem: fail }]) {
    const storage = createStorage(disk);
    assert.equal(storage.load(), null);
    const original = { items: [1, 2] };
    assert.equal(storage.save(original), false);
    original.items.push(3);
    storage.load().items.push(4);
    assert.deepEqual(storage.load(), { items: [1, 2] });
    assert.equal(storage.reset(), false);
    assert.equal(storage.load(), null);
  }
});

test('满盘后内存新值优先，失败的重置不会复活磁盘旧值，可恢复持久化', () => {
  const disk = localLike();
  const storage = createStorage(disk);
  storage.save({ v: 1 });
  const original = disk.setItem;
  disk.setItem = disk.removeItem = () => { throw new Error('QuotaExceededError'); };
  assert.equal(storage.save({ v: 2 }), false);
  assert.deepEqual(storage.load(), { v: 2 });
  assert.equal(storage.reset(), false);
  assert.equal(storage.load(), null);
  disk.setItem = original;
  assert.equal(storage.save({ v: 3 }), true);
  assert.deepEqual(createStorage(disk).load(), { v: 3 });
});

test('损坏 JSON 不致崩溃，无法序列化的写入不破坏原快照', () => {
  const disk = localLike();
  disk.setItem('p076_inventory_v1', '{oops');
  const storage = createStorage(disk);
  assert.equal(storage.load(), null);
  assert.equal(storage.save({ ok: true }), true);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(storage.save(cyclic), false);
  assert.equal(storage.save(undefined), false);
  assert.deepEqual(storage.load(), { ok: true });
});
