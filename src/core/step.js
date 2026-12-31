// 保留十进制原值，包括 1e-7 等科学计数法。
function split(value) {
  const [mantissa, exponent = 0] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { units: BigInt(whole + fraction), decimals: fraction.length - Number(exponent) };
}

// 日销直接进入采购单。先乘十进制系数，避免把 3 × 1.1 导出为 3.3000000000000003。
export function decimalProduct(a, b) {
  if (a === 1 || b === 1 || !Number.isFinite(a) || !Number.isFinite(b)) return a * b;
  const left = split(a);
  const right = split(b);
  return Number(`${left.units * right.units}e${-left.decimals - right.decimals}`);
}

// 共用同一算法处理键盘步进、起订量倍数和数量汇总。小数对齐后以整数计算。
export function steppedValue(anchor, step, steps = 1) {
  if ((Number.isInteger(anchor) && Number.isInteger(step)) ||
      !Number.isFinite(anchor) || !Number.isFinite(step) || !Number.isSafeInteger(steps)) {
    return anchor + step * steps;
  }
  const start = split(anchor);
  const tick = split(step);
  const places = Math.max(0, start.decimals, tick.decimals);
  const aligned = value => value.units * 10n ** BigInt(places - value.decimals);
  return Number(`${aligned(start) + BigInt(steps) * aligned(tick)}e-${places}`);
}
