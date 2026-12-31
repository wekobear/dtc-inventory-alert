import { normalizeItem } from './engine.js';
import { SAMPLE_ITEMS } from '../data/catalog.js';

const aliases = {
  id: ['记录ID', '唯一标识'],
  sku: ['商品SKU', 'SKU编码', '卖家SKU', 'seller sku', '商品编码', '货号', '商品编号'],
  name: ['商品', '商品名称', '商品名', '产品名称', '产品名', '品名', '标题', 'title', 'product', 'product name', 'item name'],
  category: ['分类', '类目', '商品类别', '品类'],
  note: ['备注', '说明', 'notes', 'remark', 'remarks'],
  shippingMode: ['运输方式', '头程', '物流方式', 'shipping method'],
  currency: ['币种', '货币', '货币单位'],
  market: ['市场', '站点', '市场站点', '国家', '地区', '国家地区', 'marketplace', 'country', 'region'],
  channel: ['渠道', '平台', '销售渠道', '销售平台', 'platform', 'sales channel'],
  warehouse: ['仓库', '仓', '仓别', '仓库名称', '仓库编码', 'warehouse name', 'wh'],
  sellableStock: ['库存', '现货', '可售', '可售库存', '可用库存', '可售数量', '可售库存量', '当前库存', 'stock', 'sellable', 'available stock', 'available', 'on hand', 'inventory'],
  reservedStock: ['预留', '预留库存', '预留数量', '锁定库存', 'reserved'],
  inboundStock: ['在途', '在途量', '在途库存', '在途数量', '在途件数', '在途库存量', 'inbound', 'in transit', 'in transit stock'],
  inboundEtaDays: ['在途天数', '到仓天数', '到货天数', '在途到仓天数', '在途到货天数', '在途剩余天数', '预计到仓天数', '预计到货天数', '在途ETA', 'eta', 'eta days', 'inbound eta'],
  leadTimeDays: ['提前期', '提前期天数', '采购周期', '补货周期', '补货提前期', '采购提前期', '交货周期', '交期', 'lead time', 'lead days'],
  safetyDays: ['安全天数', '安全库存', '安全库存天数', '安全期', '安全备货天数', 'safety stock days'],
  targetCoverDays: ['目标覆盖', '目标覆盖天数', '目标库存天数', '目标备货天数', '目标天数', '备货天数', 'target days', 'target coverage days'],
  overstockDays: ['滞销天数', '滞销阈值', '滞销阈值天数', '滞销预警天数', '超储天数', 'overstock threshold'],
  promoMultiplier: ['大促', '大促倍数', '促销倍数', '促销系数', '大促系数', '销量倍数', 'promotion multiplier', 'multiplier', 'promo'],
  moq: ['起订量', '最低起订量', '最小起订量', '最小订购量', '起订量MOQ', 'minimum order quantity'],
  unitCost: ['成本', '成本价', '单位成本', '单件成本', '采购单价', '采购成本', 'cost', 'purchase price'],
  unitPrice: ['售价', '单价', '销售单价', '销售价格', '零售价', '商品售价', 'price', 'selling price', 'sale price'],
  storageFeeMonthly: ['月仓储费', '每月仓储费', '单件月仓储费', '仓储费', 'monthly storage fee'],
};
for (const days of [7, 30, 90]) {
  aliases[`sales${days}d`] = [`sales${days}`, `sales${days}days`, `${days}d sales`,
    `${days} day sales`, `${days} days sales`, `${days}d`, `${days}天销量`, `${days}日销量`,
    `近${days}天销量`, `近${days}日销量`, `近${days}天销售量`, `最近${days}天销量`,
    `销量${days}天`, `销量${days}日`, `${days}天销售量`, `${days}日销`, `${days}天`];
}

function headerKey(value) {
  return value.normalize('NFKC').toLowerCase()
    .replace(/\((?:件|天|日|倍|美元|usd|days?|units?|[$¥￥])\)/g, '')
    .replace(/[\s._/\\()（）:：\-#$¥￥]/g, '').replace(/(?:usd|美元|件)$/, '');
}
const fields = new Map();
for (const [key, names] of Object.entries(aliases)) {
  for (const name of [key, ...names]) fields.set(headerKey(name), key);
}
const textFields = new Set(['id', 'sku', 'name', 'category', 'market', 'channel', 'warehouse',
  'note', 'shippingMode', 'currency']);

function delimiterOf(header) {
  const counts = { ',': 0, '\t': 0, ';': 0 };
  let quoted = false;
  for (const char of header) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char in counts) counts[char]++;
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
}

// 引号中的换行属于单元格；报错位置始终指向该条记录的物理起始行。
function* records(text, delimiter) {
  let line = 1;
  let start = 1;
  let cells = [];
  let field = '';
  let quoted = false;
  let closed = false;
  let malformed = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i] ?? '\n';
    if (quoted && i < text.length) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else {
        if (char === '\n') line++;
        field += char;
      }
    } else if (char === delimiter || char === '\n') {
      cells.push(field.trim());
      field = '';
      closed = false;
      if (char === '\n') {
        if (cells.some(Boolean) || quoted || malformed) {
          yield { line: start, cells, malformed: malformed || quoted };
        }
        cells = [];
        malformed = false;
        start = ++line;
      }
    } else if (char === '"' && !closed && !field.trim()) {
      field = '';
      quoted = true;
    } else {
      if (closed && char.trim()) malformed = true;
      field += char;
    }
  }
}

function parseAmount(value, key) {
  let token = value.normalize('NFKC').replace(/[\s\u00a0]/g, '');
  if (key === 'unitPrice' || key === 'unitCost' || key === 'storageFeeMonthly') {
    token = token.replace(/^(?:US\$|USD|[$¥])/i, '').replace(/USD$/i, '');
  }
  const percent = key === 'promoMultiplier' && token.endsWith('%');
  if (key === 'promoMultiplier') token = token.replace(/[x×%倍]$/i, '');
  // 逗号必须是合法的千分位，拒绝把 12,34 默认为 1234。
  if (!/^\+?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(token)) return null;
  const n = Number(token.replaceAll(',', '')) / (percent ? 100 : 1);
  return Number.isFinite(n) ? n : null;
}

// CSV 中的标记、ID 或 SKU 不能单独证明来源。逐行核对标准化后的全部业务字段。
const samplesById = new Map(SAMPLE_ITEMS.map(row => [row.id, normalizeItem(row)]));

export function parseInventoryCsv(text) {
  const input = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const first = input.split('\n').find(line => line.trim()) ?? '';
  const rows = [];
  const warnings = [];
  const seen = new Set();
  let skippedCount = 0;
  let columns;
  let validHeader = false;
  for (const { cells, line, malformed } of records(input, delimiterOf(first))) {
    if (!columns) {
      const mapped = new Set();
      columns = cells.map(name => {
        const key = fields.get(headerKey(name));
        if (key && mapped.has(key)) {
          warnings.push(`第 ${line} 行重复列「${name}」，仅使用第一列。`);
          return undefined;
        }
        if (key) mapped.add(key);
        return key;
      });
      validHeader = !malformed && mapped.has('sku');
      if (!validHeader) warnings.push('表头无效，请检查引号并提供 SKU 列。');
      continue;
    }
    if (!validHeader) {
      skippedCount++;
      continue;
    }
    const raw = {};
    let error = '';
    if (malformed) error = '引号未闭合或格式错误';
    else if (cells.length > columns.length) error = '列数多于表头，请为含逗号的单元格加双引号';
    else {
      for (let i = 0; i < cells.length; i++) {
        const key = columns[i];
        const value = cells[i];
        if (!key || !value) continue;
        raw[key] = textFields.has(key) ? value : parseAmount(value, key);
        if (raw[key] === null) {
          error = `${key} 的数值「${value}」无效`;
          break;
        }
      }
      if (!error && !raw.sku) error = '缺少 SKU';
    }
    if (!error) {
      const item = normalizeItem(raw);
      const sample = samplesById.get(item.id);
      item.isSample = !!sample && Object.keys(sample).every(key => key === 'isSample' || sample[key] === item[key]);
      if (seen.has(item.id)) error = `${item.sku} 的记录重复`;
      else {
        rows.push(item);
        seen.add(item.id);
      }
    }
    if (error) {
      skippedCount++;
      warnings.push(`第 ${line} 行已跳过，${error}。`);
    }
  }
  if (!columns) warnings.push('没有找到可导入的表头或记录。');
  return { rows, warnings, skippedCount };
}

const statusNames = {
  stockout_risk: '断货风险', reorder_soon: '即将补货', overstock: '滞销', healthy: '健康',
};

function csvCell(value) {
  let text = String(value ?? '');
  // 来自商品表的文本在 Excel 中只能作为数据，数值型负天数仍可用于计算。
  if (typeof value === 'string' && /^\s*[=+\-@]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function exportReplenishCsv(evaluatedList) {
  const rows = [['SKU', '商品名称', '市场', '渠道', '仓库', '预警状态', '可售库存', '在途库存',
    '在途到仓天数', '预测日销', '预计断货日', '距最晚下单天数', 'MOQ', '建议补货量', '采购单价(USD)', '采购预算(USD)']];
  for (const row of evaluatedList) {
    if (row.suggestedOrderQty <= 0) continue;
    const { item, dailySales, stockoutDate, reorderDeadlineDays, suggestedOrderQty } = row;
    rows.push([item.sku, item.name, item.market, item.channel, item.warehouse, statusNames[row.status],
      item.sellableStock, item.inboundStock, item.inboundEtaDays, dailySales.effectiveDaily,
      stockoutDate, reorderDeadlineDays, item.moq, suggestedOrderQty, item.unitCost,
      (item.unitCost * suggestedOrderQty).toFixed(2)]);
  }
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function markdownCell(value) {
  return String(value ?? '—').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\|`*_[\]])/g, '\\$1').replace(/\r?\n/g, ' ');
}

export function exportInventoryMarkdown(summary, evaluatedList, options = {}) {
  const samples = evaluatedList.filter(row => row.item.isSample).length;
  const imported = evaluatedList.length - samples;
  const source = samples && imported ? `示例数据 ${samples} 条，导入数据 ${imported} 条（混合）`
    : samples ? '示例数据，仅供演示' : imported ? '导入数据' : '暂无数据';
  const mode = options.velocityMode === 'd7' ? '近 7 天' : options.velocityMode === 'd30' ? '近 30 天'
    : '加权日销（7 / 30 / 90 天分别占 50% / 35% / 15%）';
  const money = amount => '$' + amount.toFixed(2);
  const lines = [
    '# 跨境商品销量与库存预警简报', '',
    `- 数据来源：${source}`,
    `- 基准日期：${markdownCell(options.referenceDate)}，销量口径：${mode}，金额单位：USD`,
    `- 共 ${summary.totalSkus} 个 SKU，断货风险 ${summary.stockoutRisk} 个，近期补货 ${summary.reorderSoon} 个，滞销 ${summary.overstock} 个，健康 ${summary.healthy} 个。`,
    `- 库存占压 ${money(summary.inventoryValue)}，预计断货损失 ${money(summary.estimatedStockoutLoss)}，滞销占压 ${money(summary.excessCapital)}。`,
    `- 建议补货 ${summary.suggestedOrderQty} 件，采购预算 ${money(summary.purchaseBudget)}。`,
    '', '## 补货与清仓决策', '',
    '| SKU | 商品名称 | 市场 / 渠道 / 仓库 | 状态 | 日销 | 现货可售天数 | 预计断货日 | 建议补货量 | 采购预算 | 处理建议 |',
    '| --- | --- | --- | --- | ---: | ---: | --- | ---: | ---: | --- |',
  ];
  for (const row of evaluatedList) {
    const { item, dailySales, dosSellable, stockoutDate, status, suggestedOrderQty, diagnosis } = row;
    const cells = [item.sku, item.name, [item.market, item.channel, item.warehouse].filter(Boolean).join(' / '),
      statusNames[status], dailySales.effectiveDaily.toFixed(2), dosSellable?.toFixed(1), stockoutDate,
      suggestedOrderQty, money(item.unitCost * suggestedOrderQty), [diagnosis.headline, ...diagnosis.actionItems].join('。').replace(/。+/g, '。')];
    lines.push(`| ${cells.map(markdownCell).join(' | ')} |`);
  }
  return lines.join('\n') + '\n';
}
