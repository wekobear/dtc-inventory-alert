// 此模块是样例的唯一数据源。CSV 只记录输入字段，预警结果由所选预测口径实时计算。
export const DATA_META = {
  isSample: true,
  sampleNotice: '内置数据均为脱敏示例，商品、销量、库存和金额均为虚构，不含真实店铺数据。',
  version: '0.0.1',
  updatedAt: '2026-12-29',
  referenceDate: '2026-12-29',
  baseCurrency: 'USD',
};

// 提前期从下单算到可售，包含备货、头程、清关、派送及收货上架。假设见 SOURCES.md。
export const WAREHOUSE_PRESETS = [
  {
    id: 'fba-us-west', name: 'FBA US 美西', market: 'US', shippingMode: '海运',
    defaultLeadDays: 35, defaultSafetyDays: 10, defaultOverstockDays: 120,
  },
  {
    id: 'fba-us-east', name: 'FBA US 美东', market: 'US', shippingMode: '海运',
    defaultLeadDays: 48, defaultSafetyDays: 12, defaultOverstockDays: 120,
  },
  {
    id: 'fba-ca', name: 'FBA CA 加拿大', market: 'CA', shippingMode: '海运',
    defaultLeadDays: 42, defaultSafetyDays: 12, defaultOverstockDays: 120,
  },
  {
    id: 'fba-de', name: 'FBA DE 德国', market: 'DE', shippingMode: '海运',
    defaultLeadDays: 62, defaultSafetyDays: 14, defaultOverstockDays: 120,
  },
  {
    id: 'overseas-uk', name: '海外仓 UK 英国', market: 'UK', shippingMode: '海运',
    defaultLeadDays: 45, defaultSafetyDays: 10, defaultOverstockDays: 120,
  },
  {
    id: 'overseas-us', name: '海外仓 US 3PL', market: 'US', shippingMode: '海运',
    defaultLeadDays: 32, defaultSafetyDays: 9, defaultOverstockDays: 120,
  },
  {
    id: 'tiktok-us', name: 'TikTok US 3PL', market: 'US', shippingMode: '空运',
    defaultLeadDays: 14, defaultSafetyDays: 7, defaultOverstockDays: 120,
  },
  {
    id: 'full-mx', name: 'Mercado Libre Full MX', market: 'MX', shippingMode: '海运',
    defaultLeadDays: 40, defaultSafetyDays: 12, defaultOverstockDays: 120,
  },
];

export const VELOCITY_MODES = [
  {
    id: 'weighted', name: '加权预测', shortLabel: '加权',
    formula: '7 天日均 × 50% + 30 天日均 × 35% + 90 天日均 × 15%',
    bestFor: '默认推荐，兼顾近期起量和长期趋势，平滑短期波动。',
  },
  {
    id: 'd7', name: '近 7 天日均', shortLabel: '近 7 天',
    formula: '近 7 天销量 ÷ 7', bestFor: '新品起量或大促冲刺，快速跟踪需求变化。',
  },
  {
    id: 'd30', name: '近 30 天日均', shortLabel: '近 30 天',
    formula: '近 30 天销量 ÷ 30', bestFor: '平稳期常规补货，降低单周波动的影响。',
  },
];

// id 绑定仓库和 SKU，调整行序时保持不变。同一 SKU 在不同仓的可售和在途分别记录。
function listing(presetId, channel, sku, name, category, values) {
  const preset = WAREHOUSE_PRESETS.find(p => p.id === presetId);
  const { unitCost, unitPrice, sellableStock, inboundStock, inboundEtaDays, reservedStock,
    sales7d, sales30d, sales90d, targetCoverDays, promoMultiplier, moq, storageFeeMonthly, note } = values;
  return {
    id: `${presetId}-${sku}`, sku, name, category, market: preset.market, channel,
    warehouse: preset.name, shippingMode: preset.shippingMode, currency: DATA_META.baseCurrency,
    unitCost, unitPrice, sellableStock, inboundStock, inboundEtaDays, reservedStock,
    sales7d, sales30d, sales90d, leadTimeDays: preset.defaultLeadDays,
    safetyDays: preset.defaultSafetyDays, targetCoverDays, overstockDays: preset.defaultOverstockDays,
    promoMultiplier, moq, storageFeeMonthly, note, isSample: true,
  };
}

export const SAMPLE_ITEMS = [
  listing('fba-us-west', 'Amazon FBA', 'STD-AL-02', '折叠铝合金手机支架', '数码配件', {
    unitCost: 5.8, unitPrice: 18.99, sellableStock: 0, inboundStock: 240, inboundEtaDays: 18, reservedStock: 12,
    sales7d: 98, sales30d: 362, sales90d: 816, targetCoverDays: 35, promoMultiplier: 1, moq: 60,
    storageFeeMonthly: 0.11, note: '美西现货售罄，先向美东仓确认可调拨数量。',
  }),
  listing('fba-ca', 'Amazon FBA', 'SOX-CT-05', '精梳棉中筒袜 5 双装', '服饰配件', {
    unitCost: 4.3, unitPrice: 14.99, sellableStock: 144, inboundStock: 0, inboundEtaDays: 0, reservedStock: 15,
    sales7d: 21, sales30d: 90, sales90d: 270, targetCoverDays: 30, promoMultiplier: 1, moq: 50,
    storageFeeMonthly: 0.13, note: '尺码组合销量稳定，本周向供应商锁定排产。',
  }),
  listing('fba-de', 'Amazon FBA', 'BTL-750-BL', '双层保温杯 750 mL · 海蓝', '户外用品', {
    unitCost: 12.6, unitPrice: 34.99, sellableStock: 680, inboundStock: 0, inboundEtaDays: 0, reservedStock: 2,
    sales7d: 7, sales30d: 39, sales90d: 185, targetCoverDays: 35, promoMultiplier: 1, moq: 40,
    storageFeeMonthly: 0.46, note: '大容量款动销放缓，核对库龄，优先处理早期批次。',
  }),
  listing('overseas-uk', 'eBay', 'CLP-02-AM', '琥珀色发夹 2 件装', '服饰配件', {
    unitCost: 2.65, unitPrice: 11.99, sellableStock: 320, inboundStock: 120, inboundEtaDays: 22, reservedStock: 25,
    sales7d: 28, sales30d: 120, sales90d: 360, targetCoverDays: 30, promoMultiplier: 1, moq: 60,
    storageFeeMonthly: 0.08, note: '下一批已预约入仓，按周跟踪套装销量。',
  }),
  listing('full-mx', 'Mercado Libre', 'BTL-750-BL', '双层保温杯 750 mL · 海蓝', '户外用品', {
    unitCost: 12.6, unitPrice: 34.99, sellableStock: 96, inboundStock: 60, inboundEtaDays: 30, reservedStock: 6,
    sales7d: 35, sales30d: 140, sales90d: 390, targetCoverDays: 30, promoMultiplier: 1, moq: 30,
    storageFeeMonthly: 0.46, note: '船期晚于预计售罄日，核查本地批发商可供量。',
  }),
  listing('fba-us-west', 'Amazon FBA', 'CLP-02-AM', '琥珀色发夹 2 件装', '服饰配件', {
    unitCost: 2.65, unitPrice: 11.99, sellableStock: 290, inboundStock: 0, inboundEtaDays: 0, reservedStock: 0,
    sales7d: 0, sales30d: 52, sales90d: 241, targetCoverDays: 35, promoMultiplier: 1, moq: 60,
    storageFeeMonthly: 0.08, note: '近一周没有成交，核对商品链接后再做组合促销。',
  }),
  listing('fba-ca', 'Amazon FBA', 'BAG-TR-06', '旅行收纳袋 6 件套', '旅行收纳', {
    unitCost: 7.35, unitPrice: 24.99, sellableStock: 305, inboundStock: 0, inboundEtaDays: 0, reservedStock: 10,
    sales7d: 59, sales30d: 157, sales90d: 379, targetCoverDays: 30, promoMultiplier: 1, moq: 40,
    storageFeeMonthly: 0.23, note: '出行季订单增长，先确认下一批面料交期。',
  }),
  listing('fba-de', 'Amazon FBA', 'SOX-CT-05', '精梳棉中筒袜 5 双装', '服饰配件', {
    unitCost: 4.3, unitPrice: 14.99, sellableStock: 122, inboundStock: 0, inboundEtaDays: 0, reservedStock: 8,
    sales7d: 12, sales30d: 54, sales90d: 168, targetCoverDays: 35, promoMultiplier: 1, moq: 50,
    storageFeeMonthly: 0.13, note: '德国仓海运周期长，安排与同批服饰拼箱。',
  }),
  listing('overseas-uk', 'eBay', 'CBL-C-2M', '编织充电线 2 m · 双条装', '数码配件', {
    unitCost: 3.45, unitPrice: 12.99, sellableStock: 350, inboundStock: 0, inboundEtaDays: 0, reservedStock: 40,
    sales7d: 49, sales30d: 210, sales90d: 630, targetCoverDays: 30, promoMultiplier: 1, moq: 100,
    storageFeeMonthly: 0.07, note: '双条装复购稳定，按整箱数量安排采购。',
  }),
  listing('full-mx', 'Mercado Libre', 'LMP-OAK-01', '榉木底座感应夜灯', '家居照明', {
    unitCost: 16.8, unitPrice: 42.99, sellableStock: 425, inboundStock: 0, inboundEtaDays: 0, reservedStock: 0,
    sales7d: 5, sales30d: 24, sales90d: 132, targetCoverDays: 30, promoMultiplier: 1, moq: 20,
    storageFeeMonthly: 0.39, note: '木质款占用货架空间，核算移仓费和折价成本。',
  }),
  listing('fba-us-east', 'Amazon FBA', 'LMP-OAK-01', '榉木底座感应夜灯', '家居照明', {
    unitCost: 16.8, unitPrice: 42.99, sellableStock: 150, inboundStock: 90, inboundEtaDays: 33, reservedStock: 20,
    sales7d: 42, sales30d: 180, sales90d: 510, targetCoverDays: 35, promoMultiplier: 1, moq: 30,
    storageFeeMonthly: 0.39, note: '到港后仍需预约入仓，向承运商确认最早可约日。',
  }),
  listing('fba-us-east', 'Amazon FBA', 'STD-AL-02', '折叠铝合金手机支架', '数码配件', {
    unitCost: 5.8, unitPrice: 18.99, sellableStock: 420, inboundStock: 0, inboundEtaDays: 0, reservedStock: 30,
    sales7d: 35, sales30d: 154, sales90d: 478, targetCoverDays: 35, promoMultiplier: 1, moq: 60,
    storageFeeMonthly: 0.11, note: '美西仓同款缺货，调拨前预留本仓安全库存。',
  }),
  listing('overseas-us', '独立站', 'CBL-C-2M', '编织充电线 2 m · 双条装', '数码配件', {
    unitCost: 3.45, unitPrice: 12.99, sellableStock: 123, inboundStock: 720, inboundEtaDays: 19, reservedStock: 50,
    sales7d: 63, sales30d: 260, sales90d: 740, targetCoverDays: 30, promoMultiplier: 1, moq: 60,
    storageFeeMonthly: 0.07, note: '在途总量充足，优先催运本批，避免重复采购。',
  }),
  listing('overseas-us', '独立站', 'BTL-750-BL', '双层保温杯 750 mL · 海蓝', '户外用品', {
    unitCost: 12.6, unitPrice: 34.99, sellableStock: 130, inboundStock: 60, inboundEtaDays: 20, reservedStock: 12,
    sales7d: 14, sales30d: 64, sales90d: 190, targetCoverDays: 30, promoMultiplier: 1, moq: 30,
    storageFeeMonthly: 0.46, note: '在途可衔接现货，跟踪收货预约即可。',
  }),
  listing('tiktok-us', 'TikTok Shop', 'CLP-02-AM', '琥珀色发夹 2 件装', '服饰配件', {
    unitCost: 2.65, unitPrice: 11.99, sellableStock: 414, inboundStock: 0, inboundEtaDays: 0, reservedStock: 60,
    sales7d: 168, sales30d: 486, sales90d: 1080, targetCoverDays: 21, promoMultiplier: 1.2, moq: 60,
    storageFeeMonthly: 0.08, note: '短视频带动销量，按直播排期上调备货量。',
  }),
  listing('tiktok-us', 'TikTok Shop', 'STD-AL-02', '折叠铝合金手机支架', '数码配件', {
    unitCost: 5.8, unitPrice: 18.99, sellableStock: 565, inboundStock: 0, inboundEtaDays: 0, reservedStock: 80,
    sales7d: 70, sales30d: 280, sales90d: 800, targetCoverDays: 21, promoMultiplier: 1.25, moq: 50,
    storageFeeMonthly: 0.11, note: '直播专场已排期，复核活动后的库存余量。',
  }),
  listing('fba-us-west', 'Amazon FBA', 'SOX-CT-05', '精梳棉中筒袜 5 双装', '服饰配件', {
    unitCost: 4.3, unitPrice: 14.99, sellableStock: 225, inboundStock: 0, inboundEtaDays: 0, reservedStock: 0,
    sales7d: 3, sales30d: 18, sales90d: 95, targetCoverDays: 35, promoMultiplier: 1, moq: 50,
    storageFeeMonthly: 0.13, note: '冬季薄袜销量回落，尝试与其他款式搭售。',
  }),
  listing('fba-ca', 'Amazon FBA', 'BRH-CK-03', '长柄清洁刷 3 件套', '家居清洁', {
    unitCost: 3.2, unitPrice: 13.99, sellableStock: 84, inboundStock: 0, inboundEtaDays: 0, reservedStock: 10,
    sales7d: 28, sales30d: 110, sales90d: 300, targetCoverDays: 30, promoMultiplier: 1, moq: 50,
    storageFeeMonthly: 0.17, note: '当前没有在途订单，评估小批量空运补缺。',
  }),
  listing('fba-de', 'Amazon FBA', 'LMP-OAK-01', '榉木底座感应夜灯', '家居照明', {
    unitCost: 16.8, unitPrice: 42.99, sellableStock: 134, inboundStock: 0, inboundEtaDays: 0, reservedStock: 6,
    sales7d: 9, sales30d: 42, sales90d: 132, targetCoverDays: 35, promoMultiplier: 1, moq: 20,
    storageFeeMonthly: 0.39, note: '近期需求略有回落，下批采购前复核周销量。',
  }),
  listing('full-mx', 'Mercado Libre', 'CBL-C-2M', '编织充电线 2 m · 双条装', '数码配件', {
    unitCost: 3.45, unitPrice: 12.99, sellableStock: 348, inboundStock: 150, inboundEtaDays: 24, reservedStock: 35,
    sales7d: 35, sales30d: 150, sales90d: 430, targetCoverDays: 30, promoMultiplier: 1, moq: 50,
    storageFeeMonthly: 0.07, note: '在途补齐常规消耗，继续核对月底到仓计划。',
  }),
];

function csvCell(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// 模板取前五条，包含五个市场、四种状态以及已售罄仍有在途的情况。
const columns = Object.keys(SAMPLE_ITEMS[0]);
export const CSV_TEMPLATE = [
  columns.join(','),
  ...SAMPLE_ITEMS.slice(0, 5).map(item => columns.map(key => csvCell(item[key])).join(',')),
].join('\n') + '\n';
