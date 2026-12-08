// 备用供电纯逻辑（移动工作台离线版），规则与 src/domain/power.ts 保持一致。
// 仅使用浏览器原生 ES module，不依赖构建，Service Worker 可直接缓存、断网可用。

export const LOADED_TRIAL = '带载试机合格';
export const CONTINUOUS_USAGE = '连续供电';
export const POWERED_STATUSES = ['送电中', '已送电'];

// 100kW / 100千瓦 / 90000瓦 / 150000W / 100（无单位按千瓦）-> 瓦
export function parseWatts(text) {
  const raw = String(text ?? '').trim();
  const num = parseFloat(raw.replace(/[^\d.]/g, ''));
  if (!Number.isFinite(num) || num < 0) return NaN;
  if (/千瓦|kw/i.test(raw)) return num * 1000;
  if (/瓦|w/i.test(raw)) return num;
  return num * 1000;
}

export function parseHours(text) {
  const raw = String(text ?? '').trim();
  const num = parseFloat(raw.replace(/[^\d.]/g, ''));
  if (!Number.isFinite(num) || num < 0) return NaN;
  if (/分钟|min/i.test(raw)) return num / 60;
  return num;
}

export function hasConnectionEvidence(row) {
  return String(row.实际插接 ?? '') === '是' && String(row.带载记录 ?? '') === '是';
}

export function connectedLoadWatts(rows) {
  return rows
    .filter((r) => hasConnectionEvidence(r) && !['待接', '已撤回'].includes(String(r.status)))
    .reduce((sum, r) => {
      const d = parseWatts(r.需求瓦数);
      return sum + (Number.isFinite(d) ? d : 0);
    }, 0);
}

// 临时更换供给范围后，按当前已接负载判定还能接多少瓦。
export function availableHeadroom(capacityInput, rows) {
  const capacity = parseWatts(capacityInput);
  const connected = connectedLoadWatts(rows);
  const safe = Number.isFinite(capacity) ? capacity : 0;
  return { capacityWatts: safe, connectedWatts: connected, remainingWatts: Math.max(0, safe - connected) };
}

// 送电条件：带载试机合格 + 连续供电 + 不超容量（单机，必要时叠加已接负载）。
export function evaluateEntry(entry, connectedRows = []) {
  const reasons = [];
  const capacity = parseWatts(entry.机组容量上限);
  const demand = parseWatts(entry.需求瓦数);
  const connected = connectedLoadWatts(connectedRows);
  if (String(entry.试机结果) !== LOADED_TRIAL) reasons.push('机组未通过带载试机');
  if (String(entry.用电方式) !== CONTINUOUS_USAGE) reasons.push('只受理连续供电需求');
  if (!Number.isFinite(capacity) || capacity <= 0) reasons.push('机组容量上限无效');
  if (!Number.isFinite(demand) || demand <= 0) reasons.push('需求瓦数无效');
  if (Number.isFinite(capacity) && Number.isFinite(demand) && demand > capacity) {
    reasons.push('需求超过机组容量上限');
  }
  if (Number.isFinite(capacity) && Number.isFinite(demand) && connected + demand > capacity) {
    reasons.push('叠加当前已接负载后超过容量上限');
  }
  return { eligible: reasons.length === 0, reasons, remainingWatts: Math.max(0, (Number.isFinite(capacity) ? capacity : 0) - connected - (Number.isFinite(demand) ? demand : 0)) };
}

// 共用一台备用机的调度：先保已接电照明；泵站无证据只能待接并回场；
// 证据齐全且灯组有蓄电余量时把机组让给泵站、照明转蓄电池。
export function dispatchSharedGenerator(light, pump) {
  const capacity = parseWatts(light.机组容量上限 ?? pump.机组容量上限);
  const safe = Number.isFinite(capacity) ? capacity : 0;
  const lightDemand = parseWatts(light.需求瓦数);
  const pumpDemand = parseWatts(pump.需求瓦数);
  const batteryMinutes = (() => {
    const h = parseHours(light.蓄电余量);
    return Number.isFinite(h) ? Math.round(h * 60) : null;
  })();
  const lightName = light.供电对象 || '安置点照明';
  const pumpName = pump.供电对象 || '村口泵站';
  const lightConnected = String(light.试机结果) === LOADED_TRIAL && hasConnectionEvidence(light);
  const pumpStandalone = evaluateEntry(pump, []).eligible;
  const pumpCombined = evaluateEntry(pump, [light]).eligible;
  const pumpEvidence = hasConnectionEvidence(pump);
  const hasBattery = batteryMinutes !== null && batteryMinutes > 0;

  const powered = [];
  const waiting = [];
  const needsReturn = [];
  let switchedToPump = false;
  let lightStatus = '待接';
  let pumpStatus = '待接';
  let message = '';

  if (lightConnected) {
    lightStatus = '送电中';
    powered.push(lightName);
  } else {
    waiting.push(lightName);
  }

  if (!pumpEvidence) {
    pumpStatus = '待接';
    waiting.push(pumpName);
    if (pump.负责人) needsReturn.push(pump.负责人);
    message = `泵站无实际插接与带载记录，只能记待接；机组先保「${lightName}」，待泵站回场接线`;
  } else if (pumpStandalone && hasBattery) {
    switchedToPump = true;
    lightStatus = '待接';
    pumpStatus = '送电中';
    // 照明已退出机组、转蓄电池，实际占用这台机的只剩泵站。
    powered.length = 0;
    powered.push(pumpName);
    waiting.push(`${lightName}（转蓄电池）`);
    message = `机组已让给「${pumpName}」，照明靠蓄电余量维持`;
  } else if (pumpCombined) {
    lightStatus = lightConnected ? '送电中' : '待接';
    pumpStatus = '送电中';
    powered.push(pumpName);
    message = '机组同时带载照明与泵站';
  } else {
    pumpStatus = '待接';
    waiting.push(pumpName);
    if (pump.负责人) needsReturn.push(pump.负责人);
    message = `泵站暂不满足送电条件，机组继续保「${lightName}」`;
  }

  const currentRemaining = Math.max(0, safe - (lightConnected && Number.isFinite(lightDemand) ? lightDemand : 0));
  const switchedRemaining = switchedToPump ? Math.max(0, safe - (Number.isFinite(pumpDemand) ? pumpDemand : 0)) : null;
  return { switchedToPump, lightStatus, pumpStatus, currentRemainingWatts: currentRemaining, switchedRemainingWatts: switchedRemaining, lightRemainingMinutes: batteryMinutes, powered, waiting, needsReturn, message };
}

export function lightingRemainingMinutes(row) {
  const h = parseHours(row.照明剩余可用时间 ?? row.蓄电余量);
  return Number.isFinite(h) ? Math.round(h * 60) : null;
}

// 换班核实：实际用机 / 等待供电 / 需要回场。
export function verifyShiftHandoff(rows) {
  const generatorIds = Array.from(new Set(rows.map((r) => String(r.机组编号 ?? '')))).filter(Boolean);
  return generatorIds.map((generatorId) => {
    const powered = [];
    const waiting = [];
    const needsReturn = [];
    for (const row of rows.filter((r) => String(r.机组编号) === generatorId)) {
      if (String(row.status) === '已撤回') continue;
      const object = String(row.供电对象 ?? '');
      const owner = String(row.负责人 ?? '');
      if (hasConnectionEvidence(row) && POWERED_STATUSES.includes(String(row.status))) {
        powered.push({ object, since: String(row.开始抽水时刻 ?? row.created ?? ''), owner });
      } else {
        waiting.push({ object, reason: '无实际插接与带载记录，只能记待接', owner });
        if (owner) needsReturn.push({ object, owner });
      }
    }
    return { generatorId, powered, waiting, needsReturn };
  });
}

export function formatWatts(watts) {
  if (!Number.isFinite(watts)) return '—';
  if (watts >= 1000 && watts % 1000 === 0) return `${watts / 1000}kW`;
  return `${Math.round(watts)}瓦`;
}

export function formatDuration(totalMinutes) {
  if (!Number.isFinite(totalMinutes) || totalMinutes < 0) return '—';
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m}分钟`;
  if (m === 0) return `${h}小时`;
  return `${h}小时${m}分钟`;
}
