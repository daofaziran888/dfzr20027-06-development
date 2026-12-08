import { $, list, action, notify } from "./client.js";
import {
  availableHeadroom,
  evaluateEntry,
  formatDuration,
  formatWatts,
  lightingRemainingMinutes,
  verifyShiftHandoff,
} from "./power.js";

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("field-notebook-v1", 2);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains("observations")) {
      db.createObjectStore("observations", { keyPath: "id" });
    }
    // 夜间备用供电交接回执，单独一个对象仓，按设备本机保留。
    if (!db.objectStoreNames.contains("power-handoffs")) {
      db.createObjectStore("power-handoffs", { keyPath: "id" });
    }
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function dbAll(storeName) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function dbPut(storeName, row) {
  const db = await database;
  await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(row);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error("本机存储不可用"));
  });
}
async function records() {
  return (await dbAll("observations")).sort((a, b) => b.created.localeCompare(a.created));
}
async function powerRecords() {
  return (await dbAll("power-handoffs")).sort((a, b) => String(b.created).localeCompare(String(a.created)));
}
async function store(row) {
  await dbPut("observations", row);
}
const draftKey = "field-notebook-draft";
let draft = { id: crypto.randomUUID(), point: null };
try {
  Object.assign(draft, JSON.parse(localStorage.getItem(draftKey) || "{}"));
} catch {
  notify("未能恢复上次草稿", true);
}
$("site").value = draft.site || "";
$("note").value = draft.note || "";
function coordinates(point) {
  return point
    ? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}（±${Math.round(point.accuracy)} 米）`
    : "尚未定位";
}
$("location").textContent = coordinates(draft.point);
function saveDraft() {
  draft.site = $("site").value;
  draft.note = $("note").value;
  try {
    localStorage.setItem(draftKey, JSON.stringify(draft));
  } catch {
    notify("草稿写入失败，请检查本机可用空间", true);
  }
}
$("form").addEventListener("input", saveDraft);
window.addEventListener("pagehide", saveDraft);
action($("locate"), "click", async () => {
  if (!navigator.geolocation)
    throw new Error("此设备无法定位，可以手工填写点位");
  const activeDraft = draft;
  const pos = await new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      timeout: 10000,
      enableHighAccuracy: true,
    }),
  );
  if (activeDraft !== draft) return;
  draft.point = {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracy: pos.coords.accuracy,
  };
  $("location").textContent = coordinates(draft.point);
  saveDraft();
  notify("定位已加入草稿");
});
async function refresh() {
  list(
    await records(),
    (el, row) => {
      const title = document.createElement("strong"),
        text = document.createElement("p"),
        meta = document.createElement("small");
      title.textContent = row.site;
      text.textContent = row.note;
      meta.textContent = `${new Date(row.created).toLocaleString()} · ${coordinates(row.point)}`;
      el.append(title, text, meta);
    },
    "本机尚无观察记录。",
  );
}
action($("form"), "submit", async () => {
  saveDraft();
  if (!draft.site.trim() || !draft.note.trim())
    throw new Error("请填写点位和笔记");
  await store({ ...draft, created: new Date().toISOString() });
  draft = { id: crypto.randomUUID(), point: null };
  $("form").reset();
  $("location").textContent = coordinates(null);
  saveDraft();
  await refresh();
  notify("已保存在这台设备");
});
action($("export"), "click", async () => {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(await records(), null, 2)], {
      type: "application/json",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "field-notebook.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});
refresh().catch((e) => notify(e.message, true));

/* ---------- 夜间备用供电交接（离线） ---------- */
const offlineKey = "field-notebook-power-offline";
let offlineForHandoff = false;
try {
  offlineForHandoff = localStorage.getItem(offlineKey) === "1";
} catch {
  offlineForHandoff = false;
}
function actuallyOnline() {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}
function renderOfflineState() {
  const online = actuallyOnline();
  const banner = $("net-banner");
  if (!online) {
    banner.textContent = "设备已断网：可离线登记，数据只存本机，恢复联网后再交接。";
    banner.className = "net-banner offline";
  } else if (offlineForHandoff) {
    banner.textContent = "已按交接要求切到离线登记模式（设备检测到联网，请手动开启飞行模式后再登记）。";
    banner.className = "net-banner warn";
  } else {
    banner.textContent = "设备联网中：请先让交接手机断网，再开始登记供电回执。";
    banner.className = "net-banner";
  }
  $("offline-state").textContent = `当前：${online ? "联网" : "断网"} / 离线登记：${offlineForHandoff ? "开" : "关"}`;
  $("back-online").hidden = !offlineForHandoff;
  // 断网门禁：必须显式断网且设备确实离线，才允许提交供电回执。
  $("power-submit").disabled = !(offlineForHandoff && !online);
}
action($("go-offline"), "click", async () => {
  offlineForHandoff = true;
  try {
    localStorage.setItem(offlineKey, "1");
  } catch {
    /* 忽略持久化异常，本次会话仍生效 */
  }
  renderOfflineState();
  notify(actuallyOnline() ? "已进入离线登记模式，请再手动开启飞行模式" : "已断网，可以离线登记供电回执");
});
action($("back-online"), "click", async () => {
  offlineForHandoff = false;
  try {
    localStorage.removeItem(offlineKey);
  } catch {
    /* ignore */
  }
  renderOfflineState();
  notify("已恢复联网交接模式");
});
window.addEventListener("online", renderOfflineState);
window.addEventListener("offline", renderOfflineState);

const powerFields = [
  ["p-object", "供电对象"],
  ["p-generator", "机组编号"],
  ["p-capacity", "机组容量上限"],
  ["p-trial", "试机结果"],
  ["p-usage", "用电方式"],
  ["p-demand", "需求瓦数"],
  ["p-plug", "实际插接"],
  ["p-load", "带载记录"],
  ["p-light-time", "照明剩余可用时间"],
  ["p-pump-time", "开始抽水时刻"],
  ["p-battery", "蓄电余量"],
  ["p-owner", "负责人"],
];
function readPowerForm() {
  const row = {};
  for (const [id, name] of powerFields) row[name] = $(id).value.trim();
  return row;
}
function updatePowerPreview() {
  const draft = readPowerForm();
  const preview = $("power-preview");
  if (!draft.机组容量上限) {
    preview.textContent = "";
    return;
  }
  powerRecords()
    .then((all) => {
      const sameGenerator = all.filter((r) => String(r.机组编号) === draft.机组编号);
      const headroom = availableHeadroom(draft.机组容量上限, sameGenerator);
      const trialEntry = {
        机组容量上限: draft.机组容量上限,
        需求瓦数: draft.需求瓦数,
        试机结果: draft.试机结果,
        用电方式: draft.用电方式,
      };
      const eligibility = evaluateEntry(trialEntry, sameGenerator);
      const lines = [
        `当前已接 ${formatWatts(headroom.connectedWatts)} / 容量 ${formatWatts(headroom.capacityWatts)}，还能接 ${formatWatts(headroom.remainingWatts)}`,
      ];
      if (draft.需求瓦数) {
        lines.push(eligibility.eligible ? "送电条件满足（容量上限 + 连续用电）" : `不满足：${eligibility.reasons.join("；")}`);
      }
      preview.textContent = lines.join("　");
      preview.classList.toggle("invalid", !eligibility.eligible);
    })
    .catch(() => {
      preview.textContent = "";
    });
}
for (const [id] of powerFields) {
  $(id).addEventListener("input", updatePowerPreview);
  $(id).addEventListener("change", updatePowerPreview);
}
action($("p-pump-now"), "click", async () => {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  $("p-pump-time").value =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  updatePowerPreview();
});

function renderPowerRows(rows) {
  const wrap = $("power-items");
  wrap.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "本机尚无供电交接回执。";
    wrap.append(empty);
    return;
  }
  for (const row of rows) {
    const article = document.createElement("article");
    const title = document.createElement("strong");
    title.textContent = `${row.供电对象} · ${row.机组编号} · ${row.status}`;
    const text = document.createElement("p");
    const pieces = [
      `容量 ${row.机组容量上限}`,
      `需求 ${row.需求瓦数}`,
      `试机 ${row.试机结果}`,
      `用电 ${row.用电方式}`,
      `插接 ${row.实际插接}`,
      `带载 ${row.带载记录}`,
    ];
    if (row.照明剩余可用时间) pieces.push(`照明剩余 ${row.照明剩余可用时间}`);
    if (row.开始抽水时刻) pieces.push(`抽水时刻 ${row.开始抽水时刻.replace("T", " ")}`);
    text.textContent = pieces.join("　");
    const meta = document.createElement("small");
    const lightMinutes = lightingRemainingMinutes(row);
    meta.textContent = `${new Date(row.created).toLocaleString()} · 离线登记：${row.离线登记}${row.负责人 ? ` · 负责人 ${row.负责人}` : ""}${lightMinutes !== null ? ` · 剩余可照明 ${formatDuration(lightMinutes)}` : ""}`;
    article.append(title, text, meta);
    wrap.append(article);
  }
}

function renderShift(rows) {
  const wrap = $("shift-items");
  wrap.replaceChildren();
  const groups = verifyShiftHandoff(rows);
  if (!groups.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "暂无换班核实数据。";
    wrap.append(empty);
    return;
  }
  for (const group of groups) {
    const article = document.createElement("article");
    const title = document.createElement("strong");
    title.textContent = `机组 ${group.generatorId}`;
    const powered = document.createElement("p");
    powered.textContent = `实际用机：${group.powered.length ? group.powered.map((p) => `${p.object}（${p.since || "已带载"}）`).join("、") : "无"}`;
    const waiting = document.createElement("p");
    waiting.textContent = `等待供电：${group.waiting.length ? group.waiting.map((w) => w.object).join("、") : "无"}`;
    const back = document.createElement("p");
    back.textContent = `需要回场：${group.needsReturn.length ? group.needsReturn.map((n) => `${n.owner}（${n.object}）`).join("、") : "无"}`;
    article.append(title, powered, waiting, back);
    wrap.append(article);
  }
}

async function refreshPower() {
  const rows = await powerRecords();
  renderPowerRows(rows);
  renderShift(rows);
  updatePowerPreview();
}

action($("power-form"), "submit", async () => {
  if (!(offlineForHandoff && !actuallyOnline())) {
    throw new Error("请先让交接手机断网，再登记供电回执");
  }
  const draft = readPowerForm();
  if (!draft.机组编号 || !draft.机组容量上限 || !draft.需求瓦数) {
    throw new Error("请填齐机组编号、容量上限和需求瓦数");
  }
  // 分对象的关键字段门禁：照明登记剩余可用时间，泵站登记开始抽水时刻。
  if (draft.供电对象 === "安置点照明" && !draft.照明剩余可用时间) {
    throw new Error("照明须登记剩余可用时间");
  }
  if (draft.供电对象 === "村口泵站" && !draft.开始抽水时刻) {
    throw new Error("泵站须登记开始抽水时刻");
  }
  const all = await powerRecords();
  const sameGenerator = all.filter((r) => String(r.机组编号) === draft.机组编号);
  const headroom = availableHeadroom(draft.机组容量上限, sameGenerator);
  const eligibility = evaluateEntry(draft, sameGenerator);
  const evidence = draft.实际插接 === "是" && draft.带载记录 === "是";
  // 没有实际插接和带载记录的一处只能记待接。
  const status = evidence && eligibility.eligible ? "送电中" : "待接";
  const row = {
    ...draft,
    id: crypto.randomUUID(),
    status,
    当前已接瓦数: formatWatts(headroom.connectedWatts),
    剩余可接瓦数: formatWatts(headroom.remainingWatts),
    离线登记: "是",
    created: new Date().toISOString(),
  };
  await dbPut("power-handoffs", row);
  await refreshPower();
  notify(
    status === "送电中"
      ? `供电回执已离线登记为「送电中」，剩余可接 ${row.剩余可接瓦数}`
      : `该一处只能记「待接」：${eligibility.reasons.join("；") || "缺实际插接或带载记录"}`,
  );
});

action($("export-power"), "click", async () => {
  const rows = await powerRecords();
  const payload = {
    exportedAt: new Date().toISOString(),
    offlineForHandoff,
    deviceOnline: actuallyOnline(),
    shiftVerification: verifyShiftHandoff(rows),
    handoffs: rows,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "power-handoff.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

renderOfflineState();
refreshPower().catch((e) => notify(e.message, true));
if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("./sw.js")
    .catch(() => notify("离线启动未就绪，请联网重开一次", true));
