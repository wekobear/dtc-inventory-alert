# 样例数据与补货周期依据

**内置数据均为脱敏示例。** 本版为 v0.0.1，基准日为 2026-12-29。商品、SKU、销量、库存、价格、费用和备注全部合成，未使用公司内部数据或真实店铺记录。平台名称只用于说明履约场景，仓名不对应实际仓号。

## 如何读样例

- 一行代表一个 SKU 在一个市场、渠道和仓库的库存。同一 SKU 可以分布在多个仓，按 `id` 区分。金额统一为 USD，`unitCost` 和 `unitPrice` 按件计，`storageFeeMonthly` 为模拟的每件每月仓储费。
- `sellableStock` 是扣除预留后的可售件数，`reservedStock` 单列，避免重复扣减。`inboundEtaDays` 是在途批次距可售的剩余自然日，无在途时填 0。
- `sales7d`、`sales30d`、`sales90d` 是截至基准日的滚动销量，时间窗口重叠。默认日销为三个窗口各自的日均销量按 50%、35%、15% 加权，再乘促销系数 `promoMultiplier`。可售天数只用可售库存计算。
- `leadTimeDays` 从新下单算到入仓可售，包含备货、头程、清关、派送和收货上架。`safetyDays` 是额外缓冲，`targetCoverDays` 表示到货后的目标覆盖天数，`moq` 按件计。预设的 120 天是演示用的滞销预警线，实际仓龄和超龄费用需根据入库日期和仓库费表判断。

## 周期预设

下表按自然日估算。运输列采用门到门时间，已经包含的清关和派送不重复计算。墨西哥行用港到港班期，另计两端陆运、清关等环节。各项取值和安全天数都是样例假设，实际补货时应按供应商交期、航线和仓库收货记录调整。

| 仓库 | 头程 | 运输 | 备货、上架等其余环节 | 提前期 | 安全天数 |
| --- | --- | ---: | ---: | ---: | ---: |
| FBA US 美西 | 海运 | 30 | 5 | 35 | 10 |
| FBA US 美东 | 海运 | 40 | 8 | 48 | 12 |
| FBA CA 加拿大 | 海运 | 35 | 7 | 42 | 12 |
| FBA DE 德国 | 海运 | 55 | 7 | 62 | 14 |
| 海外仓 UK 英国 | 海运 | 38 | 7 | 45 | 10 |
| 海外仓 US 3PL | 海运 | 27 | 5 | 32 | 9 |
| TikTok US 3PL | 空运 | 9 | 5 | 14 | 7 |
| Mercado Libre Full MX | 海运 | 21 | 19 | 40 | 12 |

## 公开参考

- [Amazon Global Logistics](https://sell.amazon.com/programs/amazon-global-logistics) 说明从中国发至亚马逊物流网络的海空运服务及提货、报关和配送环节。[Amazon FBA 库存管理](https://sell.amazon.com/blog/fba-inventory) 区分库存过剩和库龄，平台标准与本例预警线各自独立。
- [Freightos 中美运输时效](https://www.freightos.com/freight-resources/transit-time-calculator/) 列出中国至美国整箱海运门到门约 19–47 天、空运约 4–11 天。美西和美东分别模拟较短和较长航程。TikTok 行采用第三方仓空运补货场景。
- Freightos 的[中国至加拿大](https://www.freightos.com/shipping-routes/shipping-from-china-to-canada/)和[中国至英国](https://www.freightos.com/shipping-routes/shipping-from-china-to-the-uk/)线路指南给出海运约 30–40 天的粗估。[德国海运示例](https://www.freightos.com/freight-resources/country-shipping/germany/germany-sea-freight/)列出上海至柏林整箱运输约 55–69 天。
- [ShipBob 第三方仓履约流程](https://www.shipbob.com/3pl/fulfillment-process/) 说明收货单、接货与存储环节，预设为收货上架留出时间。
- [Maersk AC1 船期](https://www.maersk.com/local-information/shipping-from-asia-pacific-to-latin-america/ac1) 列出上海至曼萨尼约第 21 天到港。[Mercado Libre México Full](https://envios.mercadolibre.com.mx/vender-con-full) 说明备货入仓、存储及买家配送流程。墨西哥预设按补货到仓计算，买家收货时效另计。
