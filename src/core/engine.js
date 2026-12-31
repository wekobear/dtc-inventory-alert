import { decimalProduct, steppedValue } from './step.js';

const text = value => String(value ?? '').trim();

function amount(value, fallback = 0) {
  if (typeof value === 'string') {
    if (!value.trim()) return fallback;
    value = Number(value.replace(/[,，]/g, ''));
  }
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

// 只在显示文案中舍入。编辑、保存及下一次计算继续使用原精度。
export function normalizeItem(raw = {}) {
  raw ??= {};
  const sku = text(raw.sku);
  const market = text(raw.market);
  const channel = text(raw.channel);
  const warehouse = text(raw.warehouse);
  const leadTimeDays = amount(raw.leadTimeDays, 30);
  const inboundStock = amount(raw.inboundStock);
  return {
    id: text(raw.id) || [sku, market, channel, warehouse].map(encodeURIComponent).join(':'),
    sku,
    name: text(raw.name ?? raw.productName) || sku,
    category: text(raw.category),
    market, channel, warehouse,
    shippingMode: text(raw.shippingMode),
    currency: text(raw.currency) || 'USD',
    sales7d: amount(raw.sales7d ?? raw.sales7 ?? raw.sales7Days),
    sales30d: amount(raw.sales30d ?? raw.sales30 ?? raw.sales30Days),
    sales90d: amount(raw.sales90d ?? raw.sales90 ?? raw.sales90Days),
    sellableStock: amount(raw.sellableStock),
    reservedStock: amount(raw.reservedStock),
    inboundStock,
    // 未知到仓时间按一个提前期估算，避免把在途当成现货。
    inboundEtaDays: amount(raw.inboundEtaDays, inboundStock ? leadTimeDays : 0),
    leadTimeDays,
    safetyDays: amount(raw.safetyDays, 7),
    targetCoverDays: amount(raw.targetCoverDays, 30),
    overstockDays: amount(raw.overstockDays, 120),
    promoMultiplier: amount(raw.promoMultiplier, 1),
    moq: amount(raw.moq, 1) || 1,
    unitCost: amount(raw.unitCost),
    unitPrice: amount(raw.unitPrice),
    storageFeeMonthly: amount(raw.storageFeeMonthly),
    note: text(raw.note),
    isSample: raw.isSample === true,
  };
}

// 仅在浮点误差范围内还原整数。相减可能抵消有效位，误差尺度取自相减前的数。
function snapInteger(value, scale = Math.abs(value)) {
  const nearest = Math.round(value);
  return Math.abs(value - nearest) <= 4 * Number.EPSILON * scale ? nearest || 0 : value;
}

function difference(left, right) {
  return snapInteger(left - right, Math.max(Math.abs(left), Math.abs(right)));
}

function getStockoutDate(referenceDate, dos) {
  if (dos === null || dos > 365) return null;
  let date = new Date(`${referenceDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== referenceDate) {
    const now = new Date();
    date = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  }
  // 按日历日期相加，避免时区及夏令时使结果偏移一天。
  date.setUTCDate(date.getUTCDate() + Math.floor(dos));
  return date.toISOString().slice(0, 10);
}

function diagnose(result) {
  const { item, status, dosSellable, inboundCoversGap, suggestedOrderQty: qty,
    reorderDeadlineDays: days, excessCapital } = result;
  const order = `按起订量补货 ${qty} 件，确认供应商交期。`;
  if (status === 'stockout_risk') {
    const actionItems = [];
    if (item.inboundStock && !inboundCoversGap) {
      actionItems.push(`在途 ${item.inboundStock} 件预计 ${item.inboundEtaDays} 天后到仓，立即催运或从邻仓调货。`);
    } else {
      actionItems.push('立即安排调货或空运，先补足断货期间的需求。');
    }
    if (qty) actionItems.push(order);
    else actionItems.push('现有订单总量已够，先解决到仓时间，避免重复采购。');
    return {
      headline: item.sellableStock === 0 ? '现货已售罄，今天就要补缺口'
        : `预计 ${Math.floor(dosSellable)} 天后现货售罄，正常补货来不及`,
      actionItems,
      urgencyLabel: '立即处理',
    };
  }
  if (status === 'reorder_soon') {
    const deadline = days < 0 ? `已超出安全下单日 ${-days} 天`
      : days === 0 ? '今天是安全下单日' : `最晚 ${days} 天内下单`;
    return {
      headline: qty ? `${deadline}，建议补货 ${qty} 件` : '总库存已低于安全线',
      actionItems: [qty ? '先与供应商确认交期，预留入仓时间。' : '核对安全天数和目标覆盖天数，确认是否需要追加采购。',
        inboundCoversGap ? '在途货可及时接上，跟进实际入仓时间。' : '确认到货前的库存能否支撑促销。'],
      urgencyLabel: days <= 0 ? '尽快下单' : '安排补货',
    };
  }
  if (status === 'overstock') {
    const reason = dosSellable === null ? '近期没有销量' : `现货可卖 ${Math.floor(dosSellable)} 天`;
    return {
      headline: `${reason}，滞销占压 $${excessCapital.toFixed(2)}`,
      actionItems: ['暂停追加采购，核对未发出的订单。', '尝试捆绑促销或站外清仓，优先回收占压资金。'],
      urgencyLabel: '清理库存',
    };
  }
  return {
    headline: dosSellable === null ? '近期没有销量，暂无补货需求' : '库存可覆盖正常补货周期',
    actionItems: [qty ? `可提前备好 ${qty} 件采购计划，${days} 天内再核对销量。` : '按周复查销量和到仓进度。'],
    urgencyLabel: '常规跟进',
  };
}

export function evaluateItem(rawItem, options = {}) {
  const item = normalizeItem(rawItem);
  const { sales7d, sales30d, sales90d, promoMultiplier, sellableStock, inboundStock,
    inboundEtaDays, leadTimeDays, safetyDays, targetCoverDays, overstockDays,
    unitPrice, unitCost, moq } = item;
  const d7 = sales7d / 7;
  const d30 = sales30d / 30;
  const d90 = sales90d / 90;
  const weighted = (10 * d7 + 7 * d30 + 3 * d90) / 20;
  const baseDaily = options.velocityMode === 'd7' ? d7 : options.velocityMode === 'd30' ? d30 : weighted;
  const effectiveDaily = decimalProduct(baseDaily, promoMultiplier);
  const totalStock = sellableStock + inboundStock;
  const coverage = stock => effectiveDaily > 0 ? snapInteger(stock / effectiveDaily) : null;
  const stockLine = days => Math.ceil(snapInteger(effectiveDaily * days));
  const dosSellable = coverage(sellableStock);
  const dosTotal = coverage(totalStock);
  const inboundCoversGap = inboundStock > 0 && dosSellable !== null && difference(inboundEtaDays, dosSellable) <= 0;
  const safetyWindow = leadTimeDays + safetyDays;
  const leadTimePoint = stockLine(leadTimeDays);
  const reorderPoint = stockLine(safetyWindow);
  const overstockPoint = stockLine(overstockDays);
  const demand = effectiveDaily * (leadTimeDays + targetCoverDays);
  // 计算采购批次时避免库存恰好足够或缺口正好是 MOQ 的整数倍却多订一批。
  const tolerance = demand * Number.EPSILON * 2;
  const rawQty = Math.max(0, demand - totalStock - tolerance);
  const suggestedOrderQty = steppedValue(0, moq, Math.ceil(rawQty / moq));
  // 在途货必须在售罄前入仓，才能延后下单日期。
  const availableDays = inboundCoversGap ? dosTotal : dosSellable;
  const reorderDeadlineDays = availableDays === null ? null : Math.floor(difference(availableDays, safetyWindow));

  // 到仓前未满足的需求不会被后到的货追回。两个缺口重叠，只取较大值。
  const lostUnits = Math.max(0,
    difference(effectiveDaily * Math.min(inboundEtaDays, leadTimeDays), sellableStock),
    difference(effectiveDaily * leadTimeDays, totalStock));
  const excessUnits = Math.max(0, sellableStock - overstockPoint);

  let status = 'healthy';
  if ((sellableStock === 0 && effectiveDaily > 0) ||
      (dosSellable !== null && difference(dosSellable, leadTimeDays) < 0 &&
        (!inboundCoversGap || difference(dosTotal, leadTimeDays) < 0))) {
    status = 'stockout_risk';
  } else if ((dosTotal !== null && difference(dosTotal, safetyWindow) < 0) ||
      (suggestedOrderQty > 0 && reorderDeadlineDays <= 14)) {
    status = 'reorder_soon';
  } else if ((effectiveDaily === 0 && sellableStock > 0) ||
      (dosSellable !== null && difference(dosSellable, overstockDays) > 0)) {
    status = 'overstock';
  }

  const result = {
    item, dailySales: { d7, d30, d90, weighted, baseDaily, effectiveDaily },
    dosSellable, dosTotal, stockoutDate: getStockoutDate(options.referenceDate, dosSellable),
    inboundCoversGap, leadTimePoint, reorderPoint, overstockPoint, suggestedOrderQty, reorderDeadlineDays,
    estimatedStockoutLoss: lostUnits * unitPrice,
    inventoryValue: totalStock * unitCost,
    excessUnits, excessCapital: excessUnits * unitCost,
    status,
  };
  return { ...result, diagnosis: diagnose(result) };
}

export function summarizeInventory(evaluatedList) {
  const summary = {
    totalSkus: evaluatedList.length,
    stockoutRisk: 0, reorderSoon: 0, overstock: 0, healthy: 0,
    inventoryValue: 0, estimatedStockoutLoss: 0, excessCapital: 0,
    suggestedOrderQty: 0, purchaseBudget: 0,
  };
  const counts = { stockout_risk: 'stockoutRisk', reorder_soon: 'reorderSoon', overstock: 'overstock', healthy: 'healthy' };
  for (const row of evaluatedList) {
    summary[counts[row.status]]++;
    summary.inventoryValue += row.inventoryValue;
    summary.estimatedStockoutLoss += row.estimatedStockoutLoss;
    summary.excessCapital += row.excessCapital;
    summary.suggestedOrderQty = steppedValue(summary.suggestedOrderQty, row.suggestedOrderQty);
    summary.purchaseBudget += row.suggestedOrderQty * row.item.unitCost;
  }
  return summary;
}

export const HORIZON = 60;

// A late shipment starts a new stretch of coverage. Missed sales do not
// consume that shipment. Clip only the drawing, never the dates or decisions.
export function projectTimeline(row) {
  const { item, dosSellable, dosTotal, inboundCoversGap, dailySales } = row;
  const eta = item.inboundStock > 0 ? item.inboundEtaDays : null;
  const outage = inboundCoversGap ? dosTotal : dosSellable;
  const deadline = row.suggestedOrderQty > 0 ? row.reorderDeadlineDays : null;
  const gap = eta !== null && dosSellable !== null && !inboundCoversGap
    ? difference(eta, dosSellable) : 0;
  const segments = [];
  function add(kind, from, until) {
    const end = Math.min(until, HORIZON);
    if (end > from) segments.push({ kind, from, end });
  }
  if (dosSellable !== null) {
    add('sellable', 0, dosSellable);
    if (eta !== null) {
      if (gap) {
        add('gap', dosSellable, eta);
        add('arrival', eta, snapInteger(eta + item.inboundStock / dailySales.effectiveDaily));
      } else {
        add('arrival', dosSellable, dosTotal);
      }
    }
  }
  return { segments, eta, outage, deadline, gap };
}

export function purchasePlan(evaluated, selected) {
  const rows = evaluated.filter(row => row.suggestedOrderQty > 0 &&
    (!selected.size || selected.has(row.item.id)));
  const { suggestedOrderQty, purchaseBudget } = summarizeInventory(rows);
  return { rows, suggestedOrderQty, purchaseBudget };
}

const priorities = ['stockout_risk', 'reorder_soon', 'overstock', 'healthy'];

function sortValue(row, key) {
  if (['risk', 'status', 'urgency', 'priority'].includes(key)) return priorities.indexOf(row.status);
  if (['dailySales', 'effectiveDaily', 'daily'].includes(key)) return row.dailySales.effectiveDaily;
  if (key === 'dos') return row.dosSellable;
  if (key === 'purchaseBudget') return row.suggestedOrderQty * row.item.unitCost;
  if (key.startsWith('dailySales.')) return row.dailySales[key.slice(11)];
  if (key.startsWith('item.')) return row.item[key.slice(5)];
  return row[key] ?? row.item[key];
}

export function filterAndSortItems(evaluatedList, query = {}) {
  const search = text(query.search).toLowerCase();
  const selected = query.onlySelected ? new Set(Array.from(query.selectedIds ?? [], String)) : null;
  const matches = (value, filter) => !filter || filter === 'all' || filter === '全部' || value === filter;
  const rows = evaluatedList.filter(({ item, status, suggestedOrderQty }) =>
    matches(item.market, query.market) && matches(item.channel, query.channel) &&
    matches(item.warehouse, query.warehouse) && matches(status, query.status) &&
    (!query.onlyReplenish || suggestedOrderQty > 0) && (!selected || selected.has(item.id)) &&
    (!search || [item.sku, item.name, item.market, item.channel, item.warehouse]
      .some(value => value.toLowerCase().includes(search))));
  if (!query.sortBy) return rows;
  const direction = query.sortDir === 'desc' ? -1 : 1;
  return rows.sort((a, b) => {
    const left = sortValue(a, query.sortBy);
    const right = sortValue(b, query.sortBy);
    if (left == null || right == null) return Number(left == null) - Number(right == null);
    if (typeof left === 'number' && typeof right === 'number') return direction * (left - right);
    return direction * String(left).localeCompare(String(right), 'zh-CN', { numeric: true });
  });
}
