"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const STORAGE_KEY = "foxji.records.v1";
const NATIVE = window.FoxJiNative || null;
let nativeSyncTimer;
const DB_NAME = "foxji";
const DB_STORE = "audio-files";
let dbPromise;
let activeObjectUrl = "";
let detailRenderToken = 0;
let toastTimer;
let contextRecordId = "";
const now = new Date();
const currentYear = now.getFullYear();

const state = {
  view: "library",
  selectedId: "",
  detailTab: "summary",
  summaryMode: "preview",
  addSource: "local",
  addNoAudio: false,
  searchHighlight: "",
  searchIndex: -1,
  records: loadRecords()
};

function localISODate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function seedRecords() {
  // 首次启动不预置任何示例数据；全部资料由用户通过「添加音频」导入。
  return [];
}
function loadRecords() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(saved)) return saved;
  } catch (error) {
    console.warn("无法读取本地索引", error);
  }
  return [];
}

function saveRecords(onSaved) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.records));
  } catch (error) {
    showToast("本地索引存储空间不足，请缩短转写文本或减少记录数量。");
  }
  if (NATIVE) {
    clearTimeout(nativeSyncTimer);
    nativeSyncTimer = setTimeout(() => NATIVE.saveData(state.records).then(() => {
      if (typeof onSaved === "function") onSaved(true);
    }).catch(error => {
      console.error(error);
      showToast("资料保存失败，请检查软件目录是否可写。");
      if (typeof onSaved === "function") onSaved(false);
    }), 80);
  } else if (typeof onSaved === "function") {
    setTimeout(() => onSaved(true), 0);
  }
}

function flushRecords() {
  if (!NATIVE) return;
  clearTimeout(nativeSyncTimer);
  NATIVE.saveData(state.records).catch(error => console.error(error));
}

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(DB_STORE)) request.result.createObjectStore(DB_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function dbPut(id, blob) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).put(blob, id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

async function dbGet(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function dbDelete(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

function escapeHTML(value = "") {
  return String(value).replace(/[&<>'"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));
}

function displayTitle(record) { return (record.alias || "").trim() || record.originalName || record.title || "未命名音频"; }
// DOCX / TXT 中仅含空格、全角空格、制表符、零宽字符的段落不算正文，导入与预览都剔除。
const BLANK_LINE_RE = /^[\s\u200B-\u200D]*$/;
function cleanTranscriptText(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map(line => line.replace(/[\u200B-\u200D]/g, " ").trim())
    .filter(line => !BLANK_LINE_RE.test(line))
    .join("\n")
    .trim();
}
function compactPreviewText(value) {
  return String(value || "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)\]/g, "")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
function recordPreview(record) {
  if ((record.description || "").trim()) return record.description.trim();
  if ((record.summary || "").trim()) return compactPreviewText(record.summary);
  if ((record.transcriptText || "").trim()) return compactPreviewText(record.transcriptText);
  const fileName = record.localName || record.originalName || record.title || "未命名音频";
  const fileDetail = record.localPath || record.url || `${formatDate(record.date)} · ${sourceLabel(record)}`;
  return `文件信息：${fileName} · ${fileDetail}`;
}
function activeRecords() { return state.records.filter(record => !record.deleted); }
function trashedRecords() { return state.records.filter(record => record.deleted); }
function getRecord(id = state.selectedId) { return activeRecords().find(record => record.id === id); }
function getAnyRecord(id) { return state.records.find(record => record.id === id); }
function updateTrashCount() {
  const badge = $("#trash-count");
  if (!badge) return;
  const count = trashedRecords().length;
  badge.textContent = String(count);
  badge.hidden = count === 0;
}
function formatDate(date) { return date.replaceAll("-", "."); }
function formatDateTime(record) {
  const base = formatDate(record && record.date ? record.date : "1970-01-01");
  const time = ((record && record.time) || "").trim();
  return time ? `${base} ${time}` : base;
}
function formatDateTimeISO(record) {
  const date = (record && record.date) || "1970-01-01";
  const time = ((record && record.time) || "").trim();
  return time ? `${date} ${time}` : date;
}
function formatDuration(seconds) {
  if (!seconds) return "时长未知";
  const total = Math.max(0, Math.round(seconds));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  if (total >= 3600) {
    const hours = Math.floor(total / 3600);
    return `${hours}:${String(min % 60).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

// 播放器读到元数据后把真实时长写回索引，并只刷新列表上的时长标签（不重建播放器）。
function updateListDuration(record) {
  $$(".duration-pill").forEach(pill => {
    if (pill.dataset.durationFor === record.id) pill.textContent = formatDuration(record.duration);
  });
  if ($("#sort-order")?.value === "duration") renderList();
}

function syncRecordDuration(record, seconds) {
  if (!record || !Number.isFinite(seconds) || seconds <= 0) return false;
  const rounded = Math.round(seconds);
  if (record.duration === rounded) return false;
  record.duration = rounded;
  saveRecords();
  updateListDuration(record);
  return true;
}

// 云端链接添加后在后台只请求元数据预探测时长，失败不影响记录；打开详情时播放器会再次补全。
function probeUrlDuration(record, timeout = 9000) {
  if (!record || !record.url || record.hasLocal) return;
  const primary = record.activeUrl || record.url;
  const candidates = [primary];
  const fallback = httpFallbackUrl(primary);
  if (fallback && !candidates.includes(fallback)) candidates.push(fallback);
  let index = 0;
  const tryNext = () => {
    if (index >= candidates.length) return;
    const url = candidates[index++];
    const audio = new Audio();
    audio.preload = "metadata";
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      if (ok && Number.isFinite(audio.duration) && audio.duration > 0) {
        syncRecordDuration(record, audio.duration);
      } else {
        tryNext();
      }
    };
    const timer = setTimeout(() => finish(false), timeout);
    audio.onloadedmetadata = () => finish(true);
    audio.onerror = () => finish(false);
    audio.src = url;
  };
  tryNext();
}
function formatSize(bytes) {
  if (!bytes) return "—";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function isNoAudio(record) { return Boolean(record && record.noAudio); }
function sourceKind(record) {
  if (isNoAudio(record)) return "noaudio";
  if (record.hasLocal && record.url) return "local";
  if (record.hasLocal) return "local";
  if (record.url) return "link";
  return "none";
}
function sourceLabel(record) {
  if (isNoAudio(record)) return "无录音会议";
  if (record.hasLocal && record.url) return "本地优先 · 有链接";
  if (record.hasLocal) return "本地音频";
  if (record.activeUrl && record.activeUrl.startsWith("http:")) return "云端链接 · HTTP 回退";
  if (record.url) return "云端链接";
  return "未关联音频";
}
function httpFallbackUrl(url) {
  return /^https:\/\//i.test(url || "") ? url.replace(/^https:/i, "http:") : "";
}

async function fetchWithHttpFallback(url) {
  const fallback = httpFallbackUrl(url);
  const candidates = fallback ? [url, fallback] : [url];
  let lastError;
  for (const candidate of candidates) {
    try {
      const response = await fetch(candidate);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { response, resolvedUrl: candidate };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("链接不可访问");
}
function archivePath(record, folder, extension) {
  const [year, month] = record.date.split("-");
  return `${folder}/${year}/${month}/${record.originalName.replace(/\.[^.]+$/, "")}${extension}`;
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

function confirmAction({ title = "请确认", message = "", confirmText = "确认", danger = false } = {}) {
  const dialog = $("#confirm-dialog");
  const okButton = $("#confirm-ok");
  const cancelButton = $("#confirm-cancel");
  $("#confirm-title").textContent = title;
  $("#confirm-message").textContent = message;
  okButton.textContent = confirmText;
  okButton.classList.toggle("danger-solid", danger);
  dialog.returnValue = "cancel";
  return new Promise(resolve => {
    const cleanup = () => {
      dialog.removeEventListener("close", onClose);
      dialog.removeEventListener("cancel", onCancelKey);
      okButton.removeEventListener("click", approve);
      cancelButton.removeEventListener("click", dismiss);
    };
    const onClose = () => { cleanup(); resolve(dialog.returnValue === "confirm"); };
    const onCancelKey = () => { dialog.returnValue = "cancel"; };
    const approve = () => { dialog.returnValue = "confirm"; dialog.close(); };
    const dismiss = () => { dialog.returnValue = "cancel"; dialog.close(); };
    dialog.addEventListener("close", onClose);
    dialog.addEventListener("cancel", onCancelKey);
    okButton.addEventListener("click", approve);
    cancelButton.addEventListener("click", dismiss);
    dialog.showModal();
    okButton.focus();
  });
}

// 从文件名里识别「时:分」：支持 14_30 / 14:30 / 14：30。
// 用 (?<!\d) 与 (?!\d) 限定 token 不夹在长数字串中，避免把 20261204_100143 之类的
// 连续数字误判成时间；再校验时 0-23、分 0-59，取第一个合法值。
function extractFileTime(fileName) {
  const stem = String(fileName || "").replace(/\.[^.]+$/, "");
  const pattern = /(?<!\d)(\d{1,2})([_:：])(\d{2})(?!\d)/g;
  let match;
  while ((match = pattern.exec(stem))) {
    const hour = Number(match[1]);
    const minute = Number(match[3]);
    if (hour <= 23 && minute <= 59) {
      return { token: match[0], time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` };
    }
  }
  return { token: "", time: "" };
}
function stripFileTimeToken(text, token) {
  const raw = String(text || "");
  if (!token) return raw.trim();
  return raw.replace(token, " ").replace(/^[\s_\-—·]+|[\s_\-—·]+$/g, "").replace(/\s{2,}/g, " ").trim();
}
function parseFileName(fileName, chosenYear = currentYear, avoidFuture = true) {
  const withoutExtension = fileName.replace(/\.[^.]+$/, "");
  const timeInfo = extractFileTime(withoutExtension);
  const match = withoutExtension.match(/^\s*(\d{1,2})月(\d{1,2})日[\s_\-]*(.*)$/);
  if (!match) {
    return { title: stripFileTimeToken(withoutExtension, timeInfo.token) || withoutExtension, date: `${chosenYear}-${localISODate().slice(5)}`, time: timeInfo.time, recognized: false };
  }
  const month = Number(match[1]);
  const day = Number(match[2]);
  let year = Number(chosenYear);
  if (avoidFuture) {
    const candidate = new Date(year, month - 1, day);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
    if (candidate > todayEnd) year -= 1;
  }
  return {
    title: stripFileTimeToken(match[3], timeInfo.token) || withoutExtension,
    date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    time: timeInfo.time,
    recognized: true
  };
}

const SEARCH_GROUPS = [
  { key: "title", label: "标题与备注", tab: "summary", values: record => [displayTitle(record), record.title, record.alias, record.originalName, record.localName] },
  { key: "description", label: "音频说明", tab: "summary", values: record => [record.description] },
  { key: "summary", label: "会议总结", tab: "summary", values: record => [record.summary, record.summaryName] },
  { key: "transcript", label: "转写内容", tab: "transcript", values: record => [record.transcriptText, record.transcriptName] },
  { key: "tags", label: "标签", tab: "summary", values: record => record.tags },
  { key: "files", label: "文件与链接", tab: "files", values: record => {
    const ext = record.originalName.match(/\.[^.]+$/)?.[0] || ".mp3";
    return [record.localName, record.localPath, record.transcriptPath, record.summaryName, record.summaryPath, record.url, record.activeUrl,
      record.date, formatDate(record.date), record.time, formatDateTime(record), sourceLabel(record),
      archivePath(record, "audios", ext), archivePath(record, "transcripts", ".docx"), archivePath(record, "summaries", ".md")];
  } }
];

function recordSearchFields(record) {
  return SEARCH_GROUPS.flatMap(group => group.values(record));
}

function snippetHTML(text, keyword, radius = 30) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();
  const query = keyword.toLowerCase();
  const index = raw.toLowerCase().indexOf(query);
  if (!query || index < 0) return "";
  const start = Math.max(0, index - radius);
  const end = Math.min(raw.length, index + query.length + radius);
  return `${start > 0 ? "…" : ""}${escapeHTML(raw.slice(start, index))}<strong class="search-keyword">${escapeHTML(raw.slice(index, index + query.length))}</strong>${escapeHTML(raw.slice(index + query.length, end))}${end < raw.length ? "…" : ""}`;
}

function collectSearchResults(keyword) {
  const query = keyword.trim().toLowerCase();
  const groups = new Map();
  const recordIds = new Set();
  let total = 0;
  if (!query) return { groups, total, recordCount: 0 };
  for (const record of activeRecords()) {
    for (const group of SEARCH_GROUPS) {
      let hitText = "";
      for (const value of group.values(record)) {
        const text = String(value || "");
        if (text.toLowerCase().includes(query)) { hitText = text; break; }
      }
      if (!hitText) continue;
      if (!groups.has(group.key)) groups.set(group.key, []);
      groups.get(group.key).push({ record, text: hitText });
      recordIds.add(record.id);
      total += 1;
    }
  }
  for (const hits of groups.values()) hits.sort((a, b) => b.record.date.localeCompare(a.record.date));
  return { groups, total, recordCount: recordIds.size };
}

function hideSearchResults() {
  const panel = $("#search-results");
  if (panel) panel.hidden = true;
  state.searchIndex = -1;
}

function moveSearchSelection(delta) {
  const items = $$("#search-results .search-result-item");
  if (!items.length) return;
  state.searchIndex = state.searchIndex < 0
    ? (delta > 0 ? 0 : items.length - 1)
    : (state.searchIndex + delta + items.length) % items.length;
  items.forEach((item, index) => item.classList.toggle("is-active", index === state.searchIndex));
  items[state.searchIndex].scrollIntoView({ block: "nearest" });
}

async function openSearchResult(recordId, tab, keyword) {
  const record = getAnyRecord(recordId);
  if (!record || record.deleted) { hideSearchResults(); return; }
  hideSearchResults();
  if (!["library", "favorites"].includes(state.view) || (state.view === "favorites" && !record.favorite)) switchView("library");
  state.selectedId = record.id;
  state.detailTab = tab;
  state.summaryMode = "preview";
  state.searchHighlight = keyword;
  renderList();
  await renderDetail();
  const hit = $("#detail-content mark.search-hit");
  if (hit) hit.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderSearchResults() {
  const panel = $("#search-results");
  if (!panel) return;
  const keyword = $("#global-search").value.trim();
  state.searchIndex = -1;
  if (!keyword) { hideSearchResults(); return; }
  const { groups, total, recordCount } = collectSearchResults(keyword);
  if (!total) {
    panel.innerHTML = `<div class="search-results-empty">没有找到「${escapeHTML(keyword)}」相关的标题、总结、转写或文件信息</div>`;
    panel.hidden = false;
    return;
  }
  const parts = [`<div class="search-results-head"><strong>找到 <b>${total}</b> 处匹配</strong><span>涉及 ${recordCount} 条音频</span></div>`];
  let index = 0;
  for (const group of SEARCH_GROUPS) {
    const hits = groups.get(group.key) || [];
    if (!hits.length) continue;
    parts.push(`<div class="search-group"><div class="search-group-title"><span>${group.label}</span><b>${hits.length}</b></div>`);
    for (const hit of hits.slice(0, 4)) {
      parts.push(`<button type="button" class="search-result-item" role="option" data-search-index="${index}" data-record-id="${escapeHTML(hit.record.id)}" data-tab="${group.tab}">
        <span class="search-result-title">${escapeHTML(displayTitle(hit.record))}</span>
        <span class="search-result-snippet">${snippetHTML(hit.text, keyword)}</span>
      </button>`);
      index += 1;
    }
    if (hits.length > 4) parts.push(`<div class="search-group-more">另有 ${hits.length - 4} 处匹配，可在下方列表查看</div>`);
    parts.push("</div>");
  }
  parts.push('<div class="search-results-foot">↑↓ 选择 · Enter 打开 · Esc 关闭</div>');
  panel.innerHTML = parts.join("");
  panel.hidden = false;
  $$(".search-result-item", panel).forEach(item => {
    item.addEventListener("click", () => openSearchResult(item.dataset.recordId, item.dataset.tab, keyword));
  });
}

function highlightDetailKeyword(keyword) {
  $$("#detail-content mark.search-hit").forEach(mark => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent), mark);
    parent.normalize();
  });
  const query = (keyword || "").trim().toLowerCase();
  const root = $("#detail-content");
  if (!query || !root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue.toLowerCase().includes(query)) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest("button, textarea, code, mark")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    const lower = text.toLowerCase();
    const fragment = document.createDocumentFragment();
    let position = 0;
    let index = lower.indexOf(query, position);
    while (index !== -1) {
      if (index > position) fragment.append(document.createTextNode(text.slice(position, index)));
      const mark = document.createElement("mark");
      mark.className = "search-hit";
      mark.textContent = text.slice(index, index + query.length);
      fragment.append(mark);
      position = index + query.length;
      index = lower.indexOf(query, position);
    }
    if (position < text.length) fragment.append(document.createTextNode(text.slice(position)));
    node.parentNode.replaceChild(fragment, node);
  }
}

function filteredRecords() {
  const search = $("#global-search").value.trim().toLowerCase();
  const year = $("#filter-year").value;
  const month = $("#filter-month").value;
  const source = $("#filter-source").value;
  const tag = $("#filter-tag").value;
  const sort = $("#sort-order").value;
  const result = activeRecords().filter(record => {
    if (state.view === "favorites" && !record.favorite) return false;
    const fields = recordSearchFields(record);
    if (search && !fields.some(value => String(value || "").toLowerCase().includes(search))) return false;
    if (year !== "all" && !record.date.startsWith(`${year}-`)) return false;
    if (month !== "all" && record.date.slice(5, 7) !== month) return false;
    if (source === "local" && !record.hasLocal) return false;
    if (source === "link" && !record.url) return false;
    if (source === "noaudio" && !isNoAudio(record)) return false;
    if (source === "none" && (record.url || record.hasLocal || isNoAudio(record))) return false;
    if (tag !== "all" && !record.tags.includes(tag)) return false;
    return true;
  });
  result.sort((a, b) => {
    const timeCmp = (a.time || "").localeCompare(b.time || "");
    if (sort === "date-asc") return a.date.localeCompare(b.date) || timeCmp || a.createdAt - b.createdAt;
    if (sort === "title") return displayTitle(a).localeCompare(displayTitle(b), "zh-CN");
    if (sort === "duration") return (b.duration || 0) - (a.duration || 0);
    return b.date.localeCompare(a.date) || -timeCmp || b.createdAt - a.createdAt;
  });
  return result;
}

function allTags() {
  return [...new Set(activeRecords().flatMap(record => record.tags))].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

function availableTagOptions(record, emptyLabel = "选择已有标签") {
  const available = allTags().filter(tag => !record.tags.includes(tag));
  return `<option value="">${available.length ? emptyLabel : "没有可添加的已有标签"}</option>${available.map(tag => `<option value="${escapeHTML(tag)}">${escapeHTML(tag)}</option>`).join("")}`;
}

function refreshFilterOptions() {
  const yearSelect = $("#filter-year");
  const tagSelect = $("#filter-tag");
  const selectedYear = yearSelect.value || "all";
  const selectedTag = tagSelect.value || "all";
  const active = activeRecords();
  const years = [...new Set(active.map(record => record.date.slice(0, 4)))].sort().reverse();
  const tags = [...new Set(active.flatMap(record => record.tags))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  yearSelect.innerHTML = '<option value="all">全部年份</option>' + years.map(year => `<option value="${year}">${year} 年</option>`).join("");
  tagSelect.innerHTML = '<option value="all">全部标签</option>' + tags.map(tag => `<option value="${escapeHTML(tag)}">${escapeHTML(tag)}</option>`).join("");
  yearSelect.value = years.includes(selectedYear) ? selectedYear : "all";
  tagSelect.value = tags.includes(selectedTag) ? selectedTag : "all";
  const monthSelect = $("#filter-month");
  if (monthSelect.options.length === 1) {
    for (let month = 1; month <= 12; month++) monthSelect.add(new Option(`${month} 月`, String(month).padStart(2, "0")));
  }
}

const BACK_TO_TOP_SHOW_AT = 160;
const BACK_TO_TOP_HIDE_AT = 60;

function updateBackToTop(scroller, button) {
  if (!scroller || !button) return;
  const canScroll = scroller.scrollHeight > scroller.clientHeight + 4;
  const visible = canScroll && (button.classList.contains("visible") ? scroller.scrollTop > BACK_TO_TOP_HIDE_AT : scroller.scrollTop >= BACK_TO_TOP_SHOW_AT);
  button.classList.toggle("visible", visible);
  button.setAttribute("aria-hidden", visible ? "false" : "true");
  button.tabIndex = visible ? 0 : -1;
}

function updateBackToTopButtons() {
  updateBackToTop($("#record-list"), $("#list-back-to-top"));
  updateBackToTop($("#record-detail"), $("#detail-back-to-top"));
}

function scheduleBackToTopUpdate() {
  requestAnimationFrame(updateBackToTopButtons);
}

function scrollPanelToTop(scroller, button) {
  if (!scroller) return;
  scroller.scrollTo({ top: 0, behavior: "smooth" });
  // 即使浏览器不支持 smooth 或内容已不足，按钮状态也立即恢复。
  button?.classList.remove("visible");
  if (button) { button.setAttribute("aria-hidden", "true"); button.tabIndex = -1; }
}

function renderList() {
  const records = filteredRecords();
  const panel = $(".record-panel");
  updateTrashCount();
  $("#record-count").textContent = `${records.length} 条记录`;
  if ($("#load-status")?.classList.contains("complete")) $("#load-status-detail").textContent = `${activeRecords().length} 条记录已就绪`;
  if (!records.length) {
    panel.classList.add("is-empty");
    $("#record-list").innerHTML = "";
    scheduleBackToTopUpdate();
    return;
  }
  panel.classList.remove("is-empty");
  const groups = new Map();
  records.forEach(record => {
    const month = record.date.slice(0, 7);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(record);
  });
  $("#record-list").innerHTML = [...groups.entries()].map(([month, monthRecords]) => {
    const [year, monthNumber] = month.split("-");
    return `<section class="month-group" data-month="${month}" aria-label="${year}年${Number(monthNumber)}月，${monthRecords.length}条记录">
      <div class="month-records">${monthRecords.map((record, index) => `<button type="button" class="record-card ${record.id === state.selectedId ? "active" : ""}" data-record-id="${record.id}">
        <span class="month-heading">${index === 0 ? `<span class="month-year">${year}年</span><strong>${Number(monthNumber)}月</strong><span class="month-count">${monthRecords.length} 条</span>` : ""}</span>
        <span class="record-card-content">
          <span class="record-card-title"><h3>${escapeHTML(displayTitle(record))}</h3>${record.favorite ? '<span class="favorite-mark" title="已收藏" aria-label="已收藏">★</span>' : ""}<time>${formatDateTime(record)}</time></span>
          <span class="record-preview">${escapeHTML(recordPreview(record)) || "&nbsp;"}</span>
          <span class="record-card-bottom">
            <span class="record-meta"><span class="source-pill ${sourceKind(record)}">${sourceLabel(record)}</span>${isNoAudio(record) ? "" : '<span class="mini-pill duration-pill" data-duration-for="' + record.id + '">' + formatDuration(record.duration) + '</span>'}${record.transcriptText ? '<span class="mini-pill">有转写</span>' : ""}${record.summary ? '<span class="mini-pill">有总结</span>' : ""}</span>
          </span>
          ${record.tags.length ? `<span class="record-tags" aria-label="手动添加的标签">${record.tags.slice(0, 4).map(tag => `<span class="tag">${escapeHTML(tag)}</span>`).join("")}</span>` : ""}
        </span>
      </button>`).join("")}</div>
    </section>`;
  }).join("");
  $$(".record-card").forEach(button => {
    button.addEventListener("click", () => {
      state.selectedId = button.dataset.recordId;
      state.detailTab = "summary";
      renderList();
      renderDetail();
    });
    button.addEventListener("contextmenu", event => {
      const record = getRecord(button.dataset.recordId);
      if (record) showRecordContextMenu(record, event);
    });
  });
  scheduleBackToTopUpdate();
}

async function renderDetail() {
  const record = getRecord();
  const panel = $("#record-detail");
  if (!record) {
    panel.innerHTML = '<div class="empty-state"><div><strong>选择一条音频记录</strong>在这里播放、转写、总结与打标签。</div></div>';
    scheduleBackToTopUpdate();
    return;
  }
  const token = ++detailRenderToken;
  let localBlob = null;
  let localFileUrl = "";
  if (record.hasLocal) {
    try {
      if (NATIVE && record.localPath) localFileUrl = await NATIVE.fileUrl(record.localPath);
      else localBlob = await dbGet(record.id);
    } catch (error) { console.warn(error); }
    if (token !== detailRenderToken) return;
    if (!localBlob && !localFileUrl) {
      record.hasLocal = false;
      record.localName = "";
      record.localSize = 0;
      record.localPath = "";
      saveRecords();
      renderList();
    }
  }
  if (activeObjectUrl) URL.revokeObjectURL(activeObjectUrl);
  activeObjectUrl = localBlob ? URL.createObjectURL(localBlob) : "";
  const audioSrc = activeObjectUrl || localFileUrl || record.activeUrl || record.url;
  const usingLocal = Boolean(activeObjectUrl || localFileUrl);
  const usingHttpFallback = !usingLocal && Boolean(record.activeUrl && record.activeUrl.startsWith("http:"));
  const tags = record.tags.map(tag => `<span class="tag">${escapeHTML(tag)}<button class="tag-remove" data-remove-tag="${escapeHTML(tag)}" title="移除标签">×</button></span>`).join("");
  panel.innerHTML = `
    <div class="detail-header">
      <button type="button" class="button small record-settings-button" id="open-settings">记录设置</button>
      <h2>${escapeHTML(displayTitle(record))}</h2>
      <p class="original-title">${isNoAudio(record) ? "无录音会议 · 仅保存文字资料" : ((record.alias || "").trim() ? `真实文件：${escapeHTML(record.originalName)}` : escapeHTML(record.originalName || ""))}</p>
      <p class="detail-description ${record.description ? "" : "empty"}">${record.description ? escapeHTML(record.description) : (isNoAudio(record) ? "暂无会议说明，可在“记录设置”里补充这次会议的内容、背景或结论。" : "暂无音频说明，可在“记录设置”中补充这段音频的内容、背景或结论。")}</p>
      <div class="detail-tags">${tags}<button class="button small" id="focus-tag-input">+ 标签</button></div>
      <div class="tag-add-row" id="tag-add-row" hidden><select id="existing-tag" aria-label="选择已有标签">${availableTagOptions(record)}</select><input id="new-tag" placeholder="或输入新标签，回车添加"><button class="button small" id="add-tag">添加新标签</button><button class="button small" id="cancel-tag-input">取消</button></div>
    </div>
    <div class="player-wrap">
      <div class="player-source"><span>当前播放来源：<strong>${isNoAudio(record) ? "无录音会议（仅文字资料）" : usingLocal ? "本地文件（优先）" : usingHttpFallback ? "云端链接（HTTPS 失败，已回退 HTTP）" : record.url ? "云端链接" : "无音频"}</strong></span></div>
      ${isNoAudio(record) ? `<div class="no-audio noaudio-note"><strong>此会议无录音</strong><span>不上传音频、也不填链接；会议总结、转写文档、会议说明与标签都照常保存在这条记录里。若之后拿到录音，可在下方补录本地文件或链接，记录会自动转为普通音频记录；也可以在「记录设置」里取消勾选直接转回。</span></div>` : audioSrc ? `<audio id="audio-player" controls preload="metadata" src="${escapeHTML(audioSrc)}"></audio>` : `<div class="no-audio"><span>记录已建立，但还没有可播放的音频。</span><button class="button small" id="empty-add-local">添加本地文件</button></div>`}
      <div class="file-actions">
        <button class="button small" id="replace-local">${record.hasLocal ? "替换本地文件" : "上传本地文件"}</button>
        ${record.url && !record.hasLocal ? '<button class="button small" id="download-local">下载链接为本地文件</button>' : ""}
        ${record.hasLocal ? '<button class="button small" id="remove-local">移除本地文件，保留记录</button>' : ""}
      </div>
    </div>
    <div class="detail-tabs">
      <button class="detail-tab ${state.detailTab === "summary" ? "active" : ""}" data-detail-tab="summary">会议总结</button>
      <button class="detail-tab ${state.detailTab === "transcript" ? "active" : ""}" data-detail-tab="transcript">转写文档</button>
      <button class="detail-tab ${state.detailTab === "files" ? "active" : ""}" data-detail-tab="files">文件信息</button>
    </div>
    <div class="detail-content" id="detail-content">${detailTabHTML(record)}</div>`;
  bindDetailEvents(record);
  highlightDetailKeyword(state.searchHighlight);
  scheduleBackToTopUpdate();
}

function detailTabHTML(record) {
  if (state.detailTab === "summary") {
    return `<div class="content-toolbar"><h3>会议总结</h3><div><button class="button small" id="upload-summary">上传 docx / txt / md</button>${record.summary ? '<button class="button small" id="clear-summary">清除</button>' : ""}<button class="button small" id="summary-edit">${state.summaryMode === "edit" ? "正在编辑" : "编辑"}</button><button class="button small" id="summary-preview">预览</button></div></div>
      ${record.summary ? `<div class="transcript-info"><span>${escapeHTML(record.summaryName || "会议总结文本")}</span><span>${escapeHTML(record.summaryUpdated || "")}</span></div>` : ""}
      ${state.summaryMode === "edit" ? `<textarea class="summary-editor" id="summary-editor" placeholder="记录会议结论、待办事项与重要说明">${escapeHTML(record.summary)}</textarea><p class="field-hint save-hint"><span id="summary-save-state" class="save-state saved">已自动保存</span>输入即自动保存，无需手动确认。</p>` : `<div class="markdown-preview">${record.summary ? markdownToHTML(record.summary) : "还没有会议总结，可上传 docx / txt / md，或点击右上角“编辑”开始记录。"}</div>`}`;
  }
  if (state.detailTab === "files") {
    return `<div class="content-toolbar"><h3>资料归属与落盘位置</h3><span class="source-pill ${sourceKind(record)}">${sourceLabel(record)}</span></div>
      <div class="file-info-grid">
        <div class="file-info-card"><span>${isNoAudio(record) ? "会议标题" : "真实文件名"}</span><strong>${escapeHTML(record.originalName)}</strong></div>
        <div class="file-info-card"><span>完整录音日期</span><strong>${escapeHTML(formatDateTimeISO(record))}</strong></div>
        <div class="file-info-card"><span>本地音频</span><strong>${record.hasLocal ? `${escapeHTML(record.localName || record.originalName)} · ${formatSize(record.localSize)}` : "无本地文件"}</strong></div>
        <div class="file-info-card"><span>云端链接</span><strong>${record.url ? escapeHTML(record.url) : "未设置"}${record.activeUrl ? `<br>当前回退：${escapeHTML(record.activeUrl)}` : ""}</strong></div>
        <div class="file-info-card path-card"><span>未来绿色版音频路径</span><code>${escapeHTML(archivePath(record, "audios", record.originalName.match(/\.[^.]+$/)?.[0] || ".mp3"))}</code></div>
        <div class="file-info-card path-card"><span>转写 / 总结路径</span><code>${escapeHTML(record.transcriptPath || archivePath(record, "transcripts", ".docx"))}<br>${escapeHTML(record.summaryPath || archivePath(record, "summaries", ".md"))}</code></div>
      </div>`;
  }
  const transcript = transcriptHTML(record.transcriptText);
  return `<div class="content-toolbar"><h3>语音转文字</h3><div><button class="button small" id="upload-transcript">上传 docx / txt / md</button>${record.transcriptText ? '<button class="button small" id="clear-transcript">清除转写</button>' : ""}</div></div>
    ${record.transcriptText ? `<div class="transcript-info"><span>${escapeHTML(record.transcriptName || "转写文本")}</span><span>${escapeHTML(record.transcriptUpdated || "")}</span></div>` : ""}
    ${record.transcriptText && !transcript.hasTime ? '<div class="info-callout">这份转写没有检测到时间戳，因此只提供阅读。定位播放不需要 AI，但需要原文带有 00:05、01:01:05、[00:05]、「讲话人1 00:05」或「1号讲话人 00:00:05」这样的时间信息。</div>' : ""}
    ${record.transcriptText && transcript.hasTime ? '<div class="info-callout">点击橙色时间戳即可跳转到对应播放位置；转写正文保持原样。</div>' : ""}
    ${record.transcriptText ? `<div class="transcript-text">${transcript.html}</div>` : '<div class="empty-state"><div><strong>尚未关联转写文档</strong>可上传同名 Word 文档，也可以上传 txt / md。<br>程序会直接读取 docx 正文，不需要 AI 或语音识别。</div></div>'}`;
}

function parseTimestampValue(value) {
  const parts = String(value || "").replace(/：/g, ":").split(":").map(Number);
  if (parts.some(part => !Number.isInteger(part) || part < 0)) return null;
  if (parts.length === 2) {
    if (parts[0] > 59 || parts[1] > 59) return null;
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    if (parts[0] > 99 || parts[1] > 59 || parts[2] > 59) return null;
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return null;
}

function normalizeTimestampValue(value) {
  return String(value || "").replace(/：/g, ":").split(":").map(part => part.padStart(2, "0")).join(":");
}

// 统一识别转写时间戳：方括号格式、行首时间戳、「讲话人N / N号讲话人 / Speaker N」后的时间戳。
// 只匹配这些明确位置，避免把标题或正文里的普通时间（如 14:14）误判成播放定位。
function matchTranscriptTimestamp(line) {
  const text = String(line || "");
  const patterns = [
    /[\[【]\s*((?:\d{1,2}[:：]){1,2}\d{2})\s*[\]】]/,
    /^\s*((?:\d{1,2}[:：]){1,2}\d{2})(?![\d:：])/,
    /^\s*(?:\d+\s*号\s*讲话人|讲话人\s*\d*|Speaker\s*\d+)\s*[:：]?\s*((?:\d{1,2}[:：]){1,2}\d{2})(?![\d:：])/i
  ];
  for (let index = 0; index < patterns.length; index++) {
    const match = text.match(patterns[index]);
    if (!match) continue;
    const value = normalizeTimestampValue(match[1]);
    const seconds = parseTimestampValue(value);
    if (seconds === null) continue;
    const valueStart = match.index + match[0].indexOf(match[1]);
    const removeStart = index === 0 ? match.index : valueStart;
    const removeEnd = index === 0 ? match.index + match[0].length : valueStart + match[1].length;
    return { value, display: `[${value}]`, seconds, removeStart, removeEnd };
  }
  return null;
}

function transcriptHasTimestamp(text) {
  return String(text || "").split(/\r?\n/).some(line => Boolean(matchTranscriptTimestamp(line)));
}

function transcriptHTML(text) {
  let hasTime = false;
  // 兼容已经保存的旧转写：纯空白行直接跳过，不再渲染成 &nbsp; 占位空行。
  const lines = String(text || "").split(/\r?\n/).filter(line => !BLANK_LINE_RE.test(line));
  const output = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const stamp = matchTranscriptTimestamp(line);
    if (!stamp) {
      output.push(`<div class="transcript-line plain"><p>${escapeHTML(line)}</p></div>`);
      continue;
    }
    hasTime = true;
    let cleanText = (line.slice(0, stamp.removeStart) + line.slice(stamp.removeEnd)).trim();
    // 部分转写工具把「N号讲话人 时间戳」和正文分成两行，合并到同一条时间戳下展示。
    const speakerOnly = /^(?:\d+\s*号\s*讲话人|讲话人\s*\d*|Speaker\s*\d+)\s*[:：]?$/i.test(cleanText);
    if ((!cleanText || speakerOnly) && index + 1 < lines.length) {
      cleanText = [cleanText, lines[++index]].filter(Boolean).join(" ");
    }
    output.push(`<div class="transcript-line"><button class="timestamp" data-seek="${stamp.seconds}" title="跳转到 ${stamp.display}">${stamp.display}</button><p>${escapeHTML(cleanText)}</p></div>`);
  }
  return { html: output.join(""), hasTime };
}

function markdownToHTML(markdown) {
  const lines = markdown.split(/\r?\n/);
  let inList = false;
  const output = [];
  const inline = text => escapeHTML(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`(.+?)`/g, "<code>$1</code>")
    .replace(/\[ \]/g, "☐")
    .replace(/\[x\]/gi, "☑");
  lines.forEach(line => {
    const listMatch = line.match(/^\s*[-*]\s+(.+)/);
    if (listMatch) {
      if (!inList) { output.push("<ul>"); inList = true; }
      output.push(`<li>${inline(listMatch[1])}</li>`);
      return;
    }
    if (inList) { output.push("</ul>"); inList = false; }
    if (!line.trim()) return;
    const heading = line.match(/^(#{1,3})\s+(.+)/);
    if (heading) output.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
    else if (line.startsWith("> ")) output.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
    else output.push(`<p>${inline(line)}</p>`);
  });
  if (inList) output.push("</ul>");
  return output.join("");
}

function bindDetailEvents(record) {
  $$("[data-detail-tab]").forEach(button => button.addEventListener("click", () => {
    state.detailTab = button.dataset.detailTab;
    renderDetail();
  }));
  $("#open-settings")?.addEventListener("click", () => openRecordSettings());
  const player = $("#audio-player");
  if (player) {
    // 本地文件或云端链接均以此为准：播放器一旦读到真实时长，立即写回索引并刷新列表。
    const captureDuration = () => syncRecordDuration(record, player.duration);
    player.addEventListener("loadedmetadata", captureDuration);
    player.addEventListener("durationchange", captureDuration);
  }
  if (player && !record.hasLocal) {
    player.addEventListener("error", () => {
      const failedUrl = record.activeUrl || record.url;
      const fallback = httpFallbackUrl(failedUrl);
      if (!fallback) return;
      record.activeUrl = fallback;
      saveRecords();
      player.src = fallback;
      player.load();
      showToast("HTTPS 连接失败，正在尝试 HTTP 回退；原始链接已保留。");
      renderList();
      const sourceText = $(".player-source strong");
      if (sourceText) sourceText.textContent = "云端链接（HTTPS 失败，已回退 HTTP）";
    }, { once: true });
  }
  $("#replace-local")?.addEventListener("click", () => $("#replace-audio-file").click());
  $("#empty-add-local")?.addEventListener("click", () => $("#replace-audio-file").click());
  $("#remove-local")?.addEventListener("click", async () => {
    if (!await confirmAction({ title: "移除本地音频", message: "只移除本地音频文件，保留记录、云端链接、转写、总结和标签。", confirmText: "移除", danger: true })) return;
    if (NATIVE && record.localPath) await NATIVE.deleteFile(record.localPath);
    else await dbDelete(record.id);
    record.hasLocal = false;
    record.localPath = "";
    record.localName = "";
    record.localSize = 0;
    saveRecords();
    refreshFilterOptions();
    renderList();
    renderDetail();
    showToast(record.url ? "本地文件已移除，已回退到云端链接。" : "本地文件已移除，音频资料记录仍保留。");
  });
  $("#download-local")?.addEventListener("click", async () => {
    showToast("正在下载，HTTPS 失败时会自动尝试 HTTP。 ");
    try {
      if (NATIVE) {
        const result = await NATIVE.downloadAudio(record);
        record.localPath = result.localPath;
        record.localSize = result.size;
        if (result.resolvedUrl !== record.url) record.activeUrl = result.resolvedUrl;
      } else {
        const { response, resolvedUrl } = await fetchWithHttpFallback(record.url);
        const blob = await response.blob();
        if (resolvedUrl !== record.url) record.activeUrl = resolvedUrl;
        await dbPut(record.id, blob);
        record.localSize = blob.size;
      }
      record.hasLocal = true;
      record.localName = record.originalName;
      saveRecords(); renderList(); renderDetail();
      showToast(record.activeUrl && record.activeUrl !== record.url ? "HTTPS 失败，已通过 HTTP 下载；后续优先播放本地。" : "已保存为本地文件，后续优先播放本地。");
    } catch (error) {
      console.error(error);
      showToast("下载失败：请检查链接、网络或 HTTP 回退地址是否可用。");
    }
  });
  $("#focus-tag-input")?.addEventListener("click", () => {
    $("#tag-add-row").hidden = false;
    $("#new-tag").focus();
  });
  $("#cancel-tag-input")?.addEventListener("click", () => {
    $("#tag-add-row").hidden = true;
    $("#new-tag").value = "";
    $("#existing-tag").selectedIndex = 0;
    $("#focus-tag-input").focus();
  });
  const addTag = (tagValue) => {
    const tag = String(tagValue || "").trim();
    if (!tag) return;
    if (!record.tags.includes(tag)) record.tags.push(tag);
    saveRecords(); refreshFilterOptions(); renderList(); renderDetail();
  };
  $("#existing-tag")?.addEventListener("change", event => {
    if (event.target.value) addTag(event.target.value);
  });
  $("#add-tag")?.addEventListener("click", () => addTag($("#new-tag").value));
  $("#new-tag")?.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); addTag(event.target.value); } });
  $$("[data-remove-tag]").forEach(button => button.addEventListener("click", () => {
    record.tags = record.tags.filter(tag => tag !== button.dataset.removeTag);
    saveRecords(); refreshFilterOptions(); renderList(); renderDetail();
  }));
  $("#upload-transcript")?.addEventListener("click", () => $("#transcript-file").click());
  $("#clear-transcript")?.addEventListener("click", async () => {
    if (!await confirmAction({ title: "清除转写文本", message: "清除此记录下的转写文本？原始本地 docx 文件不会被删除。", confirmText: "清除", danger: true })) return;
    record.transcriptText = ""; record.transcriptName = ""; record.transcriptUpdated = "";
    saveRecords(); renderList(); renderDetail();
  });
  $$("[data-seek]").forEach(button => button.addEventListener("click", async () => {
    const player = $("#audio-player");
    if (!player) { showToast("这条记录还没有可播放音频，请先上传本地文件或设置链接。"); return; }
    player.currentTime = Number(button.dataset.seek);
    try { await player.play(); } catch (error) { showToast("已定位，请点击播放器播放。"); }
  }));
  $("#upload-summary")?.addEventListener("click", () => $("#summary-file").click());
  $("#clear-summary")?.addEventListener("click", async () => {
    if (!await confirmAction({ title: "清除会议总结", message: "清除总结正文和已上传的原文件？此操作不会影响音频与转写。", confirmText: "清除", danger: true })) return;
    if (NATIVE && record.summaryPath) await NATIVE.deleteFile(record.summaryPath);
    record.summary = ""; record.summaryName = ""; record.summaryUpdated = ""; record.summaryPath = "";
    saveRecords(); renderList(); renderDetail();
    if (state.view === "completeness") renderCompleteness();
    showToast("会议总结已清除。");
  });
  $("#summary-edit")?.addEventListener("click", () => { state.summaryMode = "edit"; renderDetail(); });
  $("#summary-preview")?.addEventListener("click", () => { state.summaryMode = "preview"; renderDetail(); });
  const editor = $("#summary-editor");
  if (editor) editor.addEventListener("input", () => {
    record.summary = editor.value;
    const saveState = $("#summary-save-state");
    if (saveState) { saveState.textContent = "正在保存…"; saveState.className = "save-state saving"; }
    saveRecords(ok => {
      if (!saveState?.isConnected) return;
      saveState.textContent = ok ? "已自动保存" : "保存失败，请重试输入";
      saveState.className = `save-state ${ok ? "saved" : "failed"}`;
    });
    renderList();
  });
}

function renderCompleteness() {
  const checks = [
    { key: "audio", label: "音频来源", applicable: record => !isNoAudio(record), complete: record => record.hasLocal || Boolean(record.url) },
    { key: "transcript", label: "转写文档", applicable: () => true, complete: record => Boolean(record.transcriptText) },
    { key: "summary", label: "会议总结", applicable: () => true, complete: record => Boolean(record.summary && record.summary.trim()) },
    { key: "tags", label: "标签", applicable: () => true, complete: record => record.tags.length > 0 }
  ];
  const checksFor = record => checks.filter(check => check.applicable(record));
  const missingCount = record => checksFor(record).filter(check => !check.complete(record)).length;
  const pending = record => !record.ignoreMissing && missingCount(record) > 0;
  // 有欠缺且未忽略的记录置顶；组内按日期与时间新到旧。
  const records = [...activeRecords()].sort((a, b) =>
    Number(pending(b)) - Number(pending(a)) ||
    b.date.localeCompare(a.date) || (b.time || "").localeCompare(a.time || "") || b.createdAt - a.createdAt);
  $("#completeness-stats").innerHTML = checks.map(check => {
    const applicable = records.filter(check.applicable);
    const complete = applicable.filter(check.complete).length;
    const missing = applicable.length - complete;
    const note = check.key === "audio" && records.some(isNoAudio) ? "（不含无录音会议）" : "";
    return `<div class="completeness-stat"><span>${check.label}${note}</span><strong>${complete}/${applicable.length}</strong><p class="${missing ? "has-missing" : ""}">${missing ? `${missing} 条待补齐` : "全部具备"}</p></div>`;
  }).join("");
  if (!records.length) {
    $("#completeness-content").innerHTML = '<div class="completeness-empty">还没有记录，先从“添加音频”建立主记录。</div>';
    return;
  }
  $("#completeness-content").innerHTML = records.map(record => {
    const applicable = checksFor(record);
    const score = applicable.filter(check => check.complete(record)).length;
    const total = applicable.length;
    const audioState = isNoAudio(record) ? "noaudio" : (record.hasLocal || record.url ? "complete" : "missing");
    const audioLabel = isNoAudio(record) ? "无录音" : (record.hasLocal || record.url ? "已有" : "缺少");
    const audioDescription = isNoAudio(record) ? "此会议标记为无录音，仅保存文字资料" : record.hasLocal && record.url ? "本地与云端均有，播放本地" : record.hasLocal ? `本地：${record.localName || record.originalName}` : record.url ? "已有云端链接" : "没有本地文件或云端链接";
    const summaryComplete = Boolean(record.summary && record.summary.trim());
    const ignored = Boolean(record.ignoreMissing);
    return `<article class="completeness-card compact ${ignored ? "ignored" : ""}" data-completeness-record="${record.id}">
      <div class="compact-record-row">
        <button class="compact-record-main" data-open-record="${record.id}" title="查看音频详情">
          <span class="compact-title-line"><strong>${escapeHTML(displayTitle(record))}</strong><time>${formatDateTime(record)}</time>${ignored ? '<span class="ignore-badge">已忽略缺失</span>' : ""}</span>
          <span class="compact-original">${escapeHTML(record.originalName)}</span>
        </button>
        <div class="compact-assets">
          <button class="compact-asset ${audioState}" data-toggle-editor="audio-${record.id}" title="${isNoAudio(record) ? "此会议无录音，无需补齐音频" : "点击补充音频来源"}"><span>音频</span><strong>${audioLabel}</strong></button>
          <button class="compact-asset ${record.transcriptText ? "complete" : "missing"}" data-toggle-editor="transcript-${record.id}"><span>转写</span><strong>${record.transcriptText ? "已有" : "缺少"}</strong></button>
          <button class="compact-asset ${summaryComplete ? "complete" : "missing"}" data-toggle-editor="summary-${record.id}"><span>总结</span><strong>${summaryComplete ? "已有" : "缺少"}</strong></button>
          <button class="compact-asset ${record.tags.length ? "complete" : "missing"}" data-toggle-editor="tag-${record.id}"><span>标签</span><strong>${record.tags.length ? `${record.tags.length} 个` : "缺少"}</strong></button>
        </div>
        <strong class="compact-score ${score === total ? "" : "incomplete"}" title="资料完整度（无录音会议不计音频）">${score}/${total}</strong>
      </div>
      <div class="quick-editor compact-quick" data-editor="audio-${record.id}">${isNoAudio(record) ? '<span class="quick-label">此会议已标记为无录音，无需补充音频；若后续拿到录音，可在音频详情里补录本地文件或链接。</span>' : `<span class="quick-label">${escapeHTML(audioDescription)}</span>${!record.hasLocal ? `<button class="button small" data-quick-audio="${record.id}">上传本地音频</button>` : ""}${!record.url ? '<input type="url" placeholder="https://... 或 http://..." aria-label="音频链接">' : ""}${!record.url ? `<button class="button small primary" data-save-link="${record.id}">保存链接</button>` : ""}`}</div>
      <div class="quick-editor compact-quick" data-editor="transcript-${record.id}"><span class="quick-label">${record.transcriptText ? escapeHTML(record.transcriptName || "已有转写文本") : "尚未关联转写文档"}</span><button class="button small" data-quick-transcript="${record.id}">${record.transcriptText ? "替换文档" : "上传 docx / txt / md"}</button></div>
      <div class="quick-editor compact-quick summary-quick" data-editor="summary-${record.id}"><textarea placeholder="填写会议总结">${escapeHTML(record.summary)}</textarea><button class="button small primary" data-save-summary="${record.id}">保存总结</button></div>
      <div class="quick-editor compact-quick tag-quick" data-editor="tag-${record.id}"><span class="quick-label">现有：${record.tags.length ? escapeHTML(record.tags.join("、")) : "无"}</span><select class="quick-existing-tags" aria-label="选择已有标签">${availableTagOptions(record)}</select><input placeholder="或输入新标签，多个用逗号分隔" aria-label="新标签"><button class="button small primary" data-save-tags="${record.id}">添加标签</button></div>
    </article>`;
  }).join("");
  $$("[data-completeness-record]").forEach(card => card.addEventListener("contextmenu", event => {
    const record = getRecord(card.dataset.completenessRecord);
    if (record) showCompletenessContextMenu(record, event);
  }));
  $$("[data-open-record]").forEach(button => button.addEventListener("click", () => {
    state.selectedId = button.dataset.openRecord;
    state.detailTab = "summary";
    switchView("library");
  }));
  $$("[data-quick-audio]").forEach(button => button.addEventListener("click", () => {
    state.selectedId = button.dataset.quickAudio;
    $("#replace-audio-file").click();
  }));
  $$("[data-quick-transcript]").forEach(button => button.addEventListener("click", () => {
    state.selectedId = button.dataset.quickTranscript;
    $("#transcript-file").click();
  }));
  $$("[data-toggle-editor]").forEach(button => button.addEventListener("click", () => {
    const editor = $(`[data-editor="${button.dataset.toggleEditor}"]`);
    const shouldOpen = !editor.classList.contains("active");
    $$(".quick-editor", editor.closest(".completeness-card")).forEach(item => item.classList.remove("active"));
    if (shouldOpen) {
      editor.classList.add("active");
      editor.querySelector("input, textarea")?.focus();
    }
  }));
  $$("[data-save-link]").forEach(button => button.addEventListener("click", () => {
    const record = getRecord(button.dataset.saveLink);
    const input = button.parentElement.querySelector("input");
    const url = input.value.trim();
    if (!/^https?:\/\//i.test(url)) { showToast("请输入以 http:// 或 https:// 开头的链接。"); return; }
    record.url = url;
    record.activeUrl = "";
    record.noAudio = false;
    saveRecords(); refreshFilterOptions(); renderList(); renderCompleteness();
    showToast("链接已补齐，音频来源现已具备。");
  }));
  $$("[data-save-summary]").forEach(button => button.addEventListener("click", () => {
    const record = getRecord(button.dataset.saveSummary);
    record.summary = button.parentElement.querySelector("textarea").value.trim();
    saveRecords(); renderList(); renderCompleteness();
    showToast("会议总结已保存。");
  }));
  $$("[data-save-tags]").forEach(button => button.addEventListener("click", () => {
    const record = getRecord(button.dataset.saveTags);
    const input = button.parentElement.querySelector("input");
    const selectedTag = button.parentElement.querySelector(".quick-existing-tags").value;
    const newTags = input.value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean);
    const tags = [...new Set([selectedTag, ...newTags].filter(Boolean))];
    if (!tags.length) { showToast("请选择已有标签，或输入至少一个新标签。"); return; }
    record.tags = [...new Set([...record.tags, ...tags])];
    saveRecords(); refreshFilterOptions(); renderList(); renderCompleteness();
    showToast("标签已补齐。 ");
  }));
}

function renderTags() {
  const active = activeRecords();
  const tags = [...new Set(active.flatMap(record => record.tags))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const max = Math.max(1, ...tags.map(tag => active.filter(record => record.tags.includes(tag)).length));
  $("#tags-content").innerHTML = tags.length ? tags.map(tag => {
    const count = active.filter(record => record.tags.includes(tag)).length;
    return `<button class="tag-card" data-tag-filter="${escapeHTML(tag)}"><strong># ${escapeHTML(tag)}</strong><span>${count} 条音频记录 · 点击筛选</span><div><i style="width:${Math.max(12, count / max * 100)}%"></i></div></button>`;
  }).join("") : '<div class="empty-state"><strong>还没有标签</strong></div>';
  $$("[data-tag-filter]").forEach(button => button.addEventListener("click", () => {
    $("#filter-tag").value = button.dataset.tagFilter;
    switchView("library");
  }));
}

function formatDeletedAt(value) {
  if (!value) return "删除时间未知";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function renderTrash() {
  const trash = trashedRecords().sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
  updateTrashCount();
  $("#trash-summary").textContent = trash.length ? `回收站中共有 ${trash.length} 条音频记录` : "回收站是空的";
  $("#empty-trash").disabled = !trash.length;
  const content = $("#trash-content");
  if (!trash.length) {
    content.innerHTML = '<div class="trash-empty">没有待清理的音频。删除记录时，音频、转写、总结和标签都会先保留在这里。</div>';
    return;
  }
  content.innerHTML = trash.map(record => {
    const assets = [
      record.hasLocal ? "本地音频" : record.url ? "云端链接" : "无音频文件",
      record.transcriptText ? "转写文档" : "无转写",
      record.summary ? "会议总结" : "无总结",
      `${record.tags.length} 个标签`
    ];
    return `<article class="trash-card" data-trash-record="${escapeHTML(record.id)}">
      <div class="trash-card-main">
        <strong>${escapeHTML(displayTitle(record))}</strong>
        <span>${escapeHTML(record.originalName)}</span>
        <small>删除于 ${escapeHTML(formatDeletedAt(record.deletedAt))} · ${escapeHTML(formatDate(record.date))}</small>
      </div>
      <div class="trash-card-assets">${assets.map(asset => `<span>${escapeHTML(asset)}</span>`).join("")}</div>
      <button type="button" class="button small" data-restore-trash="${escapeHTML(record.id)}">恢复</button>
    </article>`;
  }).join("");
  $$("[data-restore-trash]").forEach(button => button.addEventListener("click", () => restoreRecord(button.dataset.restoreTrash)));
}

function switchView(view) {
  state.view = view;
  hideSearchResults();
  const pageView = view === "favorites" ? "library" : view;
  const titles = {
    library: "音频库",
    favorites: "收藏夹",
    completeness: "资料补齐",
    tags: "标签管理",
    trash: "回收站"
  };
  updateTrashCount();
  $$(".view").forEach(element => element.classList.toggle("active", element.id === `view-${pageView}`));
  $$(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.view === view));
  $("#page-title").textContent = titles[view];
  if (view === "library" || view === "favorites") {
    if (view === "favorites" && !filteredRecords().some(record => record.id === state.selectedId)) {
      state.selectedId = filteredRecords()[0]?.id || "";
    }
    renderList(); renderDetail();
  }
  if (view === "completeness") renderCompleteness();
  if (view === "tags") renderTags();
  if (view === "trash") renderTrash();
}

function updateFilePreview() {
  const files = [...$("#audio-files").files];
  const year = Number($("#import-year").value) || currentYear;
  const avoidFuture = $("#avoid-future").checked;
  $("#file-preview").innerHTML = files.length ? files.map(file => {
    const parsed = parseFileName(file.name, year, avoidFuture);
    const stamp = parsed.time ? `${parsed.date} ${parsed.time}` : parsed.date;
    return `<div><span>${escapeHTML(file.name)}</span><strong>${stamp}</strong></div>`;
  }).join("") : "尚未选择文件";
  const example = parseFileName("05月07日 14_30 德阳中小 威卡自控1.mp3", year, avoidFuture);
  const exampleStamp = example.time ? `${example.date} ${example.time}` : example.date;
  $("#date-rule-example").textContent = `示例：05月07日 14_30 → ${exampleStamp}；14_30 / 14:30 / 14：30 会识别为 14:30，添加后仍可在“记录设置”里修改日期与时间。`;
}

// 勾选「此会议无录音」时，隐藏音频/链接两个来源页，只显示会议名称输入。
function updateAddNoAudioUI() {
  const on = $("#no-audio-check").checked;
  state.addNoAudio = on;
  $("#add-local-pane").classList.toggle("active", !on && state.addSource === "local");
  $("#add-link-pane").classList.toggle("active", !on && state.addSource === "link");
  $("#add-noaudio-pane").classList.toggle("active", on);
  $(".source-tabs").hidden = on;
  $("#confirm-add").textContent = on ? "创建会议记录" : "创建音频记录";
  $("#confirm-add").classList.toggle("is-noaudio", on);
}

// 「记录设置」按 noAudio 切换成两套语义：无录音会议没有真实文件名，标题直接可编辑。
let settingsRecordId = "";
function updateRecordSettingsUI(syncTitleValue = false) {
  const noAudio = $("#edit-noaudio-check").checked;
  const record = getRecord(settingsRecordId) || getRecord();
  if (syncTitleValue && record) {
    // 切换模式时，标题输入框同步成该模式对应的值：会议标题 / 备注名。
    $("#edit-alias").value = noAudio ? displayTitle(record) : (record.alias || "");
  }
  $("#record-menu-dialog").classList.toggle("is-noaudio", noAudio);
  $("#record-settings-title").textContent = noAudio ? "会议信息" : "音频信息";
  $("#edit-title-label").textContent = noAudio ? "会议标题" : "备注名";
  $("#edit-alias").placeholder = noAudio ? "填写会议标题（必填）" : "留空则使用完整真实文件名";
  $("#edit-title-hint").textContent = noAudio
    ? "这是这条记录的标题；无录音会议没有真实文件名，修改后列表、详情与资料补齐都用它。"
    : "备注名只用于替换大标题；下方始终保留真实文件名。";
  $("#edit-description-label").textContent = noAudio ? "会议说明" : "音频说明";
  $("#edit-description").placeholder = noAudio
    ? "用一段文字描述这次会议的内容、背景或结论"
    : "用一段文字描述这段音频的内容、背景或结论";
  $("#edit-date-label").textContent = noAudio ? "会议日期" : "完整录音日期";
  $("#edit-time-label").textContent = noAudio ? "会议时间（时:分）" : "录音时间（时:分）";
  $("#edit-time-hint").textContent = noAudio
    ? "可手动填写会议开始时间；留空表示不记录具体时间。"
    : "从文件名识别到的时分会显示在这里，可手动修改；留空表示不记录具体时间。";
  $("#edit-url-field").hidden = noAudio;
  $("#edit-noaudio-hint").textContent = noAudio
    ? "当前是无录音会议：不显示云端链接，资料补齐也不会提示缺少音频。取消勾选即可转回普通音频记录。"
    : "勾选后转为无录音会议，标题直接作为会议名称；取消勾选后可填写云端链接，或在详情里上传本地文件。";
}

function openRecordSettings(record = getRecord()) {
  if (!record) return;
  settingsRecordId = record.id;
  const noAudio = isNoAudio(record);
  $("#edit-noaudio-check").checked = noAudio;
  // 无录音会议没有真实文件名，输入框直接显示当前会议标题；有音频记录显示备注名。
  $("#edit-alias").value = noAudio ? displayTitle(record) : (record.alias || "");
  $("#edit-description").value = record.description || "";
  $("#edit-date").value = record.date;
  $("#edit-time").value = record.time || "";
  $("#edit-url").value = record.url;
  updateRecordSettingsUI();
  $("#record-menu-dialog").showModal();
}

let completenessContextRecordId = "";
function hideCompletenessContextMenu() {
  const menu = $("#completeness-context-menu");
  if (menu) menu.hidden = true;
  completenessContextRecordId = "";
}
function showCompletenessContextMenu(record, event) {
  event.preventDefault();
  event.stopPropagation();
  hideRecordContextMenu();
  completenessContextRecordId = record.id;
  const menu = $("#completeness-context-menu");
  $("#completeness-menu-title").textContent = displayTitle(record);
  $("#completeness-menu-title").title = displayTitle(record);
  $("#completeness-ignore").textContent = record.ignoreMissing ? "取消忽略缺失" : "忽略缺失（不再置顶）";
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}
function handleCompletenessAction(action) {
  const id = completenessContextRecordId;
  hideCompletenessContextMenu();
  const record = getRecord(id);
  if (!record) return;
  if (action === "ignore") {
    record.ignoreMissing = !record.ignoreMissing;
    saveRecords();
    renderCompleteness();
    showToast(record.ignoreMissing ? "已忽略这条记录的缺失，它不会再排在最上面；右键可取消忽略。" : "已取消忽略，这条记录重新参与缺失排序。");
  } else if (action === "open") {
    state.selectedId = record.id;
    state.detailTab = "summary";
    switchView("library");
  }
}

function hideRecordContextMenu() {
  const menu = $("#record-context-menu");
  if (menu) menu.hidden = true;
  contextRecordId = "";
}

function showRecordContextMenu(record, event) {
  event.preventDefault();
  event.stopPropagation();
  contextRecordId = record.id;
  const menu = $("#record-context-menu");
  $("#context-menu-title").textContent = displayTitle(record);
  $("#context-menu-title").title = displayTitle(record);
  $("#context-favorite").textContent = record.favorite ? "取消收藏" : "收藏";
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function toggleFavorite(record) {
  record.favorite = !record.favorite;
  saveRecords();
  if (state.view === "favorites" && !record.favorite && state.selectedId === record.id) {
    state.selectedId = filteredRecords()[0]?.id || "";
  }
  renderList();
  renderDetail();
  showToast(record.favorite ? "已加入收藏夹。" : "已取消收藏，音频及全部资料仍保留在音频库中。");
}

async function handleRecordContextAction(action) {
  const record = getRecord(contextRecordId);
  hideRecordContextMenu();
  if (!record) return;
  if (action === "edit") {
    state.selectedId = record.id;
    state.detailTab = "summary";
    renderList();
    renderDetail();
    openRecordSettings(record);
  } else if (action === "favorite") {
    toggleFavorite(record);
  } else if (action === "delete") {
    await deleteRecord(record);
  }
}

async function deleteRecord(record = getRecord()) {
  if (!record) return;
  const ok = await confirmAction({ title: "移入回收站", message: "将这条音频移入回收站？音频、转写、总结和标签会全部保留，只有清空回收站时才真实删除。", confirmText: "移入回收站", danger: true });
  if (!ok) return;
  record.deleted = true;
  record.deletedAt = Date.now();
  if (state.selectedId === record.id || !getRecord()) {
    state.selectedId = ["library", "favorites"].includes(state.view) ? filteredRecords()[0]?.id || "" : activeRecords()[0]?.id || "";
  }
  saveRecords(); refreshFilterOptions();
  if ($("#record-menu-dialog").open) $("#record-menu-dialog").close();
  renderList(); renderDetail();
  if (state.view === "completeness") renderCompleteness();
  showToast("已移入回收站，可在左下角恢复；清空回收站时才真实删除文件。");
}

function restoreRecord(id) {
  const record = getAnyRecord(id);
  if (!record || !record.deleted) return;
  record.deleted = false;
  record.deletedAt = "";
  state.selectedId = record.id;
  saveRecords(); refreshFilterOptions();
  switchView("library");
  showToast("音频及全部资料已恢复到音频库。");
}

async function emptyTrash() {
  const trash = trashedRecords();
  if (!trash.length) { showToast("回收站已经是空的。"); return; }
  if (!await confirmAction({ title: "清空回收站", message: `将真实删除 ${trash.length} 条记录及其本地音频、转写、总结和标签关联？此操作不可撤销。`, confirmText: "确认清空", danger: true })) return;
  const removed = new Set();
  const failed = [];
  for (const record of trash) {
    try {
      if (NATIVE) await NATIVE.deleteRecord(record);
      else await dbDelete(record.id);
      removed.add(record.id);
    } catch (error) {
      console.error(error);
      failed.push(record);
    }
  }
  state.records = state.records.filter(record => !removed.has(record.id));
  if (!getRecord()) state.selectedId = activeRecords()[0]?.id || "";
  saveRecords(); refreshFilterOptions();
  updateTrashCount(); renderTrash(); renderList(); renderDetail();
  if (state.view === "completeness") renderCompleteness();
  if (state.view === "tags") renderTags();
  showToast(failed.length
    ? `已真实删除 ${removed.size} 条；${failed.length} 条删除失败，仍保留在回收站。`
    : `回收站已清空，${removed.size} 条记录及文件已真实删除。`);
}

async function audioDuration(blob) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio();
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(value || 0);
    };
    audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) ? Math.round(audio.duration) : 0);
    audio.onerror = () => finish(0);
    setTimeout(() => finish(0), 10000);
    audio.src = url;
  });
}

async function importLocalAudio(file) {
  const record = getRecord();
  if (!record) return;
  if (NATIVE) {
    const sourcePath = NATIVE.getPathForFile(file);
    if (!sourcePath) throw new Error("无法读取本地文件路径");
    record.localPath = await NATIVE.saveAudioFile(sourcePath, record);
  } else {
    await dbPut(record.id, file);
  }
  record.hasLocal = true;
  record.noAudio = false;
  record.localName = file.name;
  record.localSize = file.size;
  record.duration = await audioDuration(file);
  saveRecords(); refreshFilterOptions(); renderList(); renderDetail();
  if (state.view === "completeness") renderCompleteness();
  showToast("本地文件已关联，播放时将优先于云端链接。");
}

async function importTranscript(file) {
  const record = getRecord();
  if (!record) return;
  try {
    showToast("正在读取转写文档…");
    let text;
    if (/\.docx$/i.test(file.name)) text = await extractDocxText(file);
    else text = await file.text();
    const cleaned = cleanTranscriptText(text);
    if (!cleaned) throw new Error("文档正文为空");
    record.transcriptText = cleaned;
    record.transcriptName = file.name;
    record.transcriptUpdated = new Date().toLocaleString("zh-CN", { hour12: false });
    if (NATIVE) {
      const sourcePath = NATIVE.getPathForFile(file);
      record.transcriptPath = await NATIVE.saveTranscriptFile(sourcePath, record, file.name);
    }
    saveRecords(); renderList(); renderDetail();
    if (state.view === "completeness") renderCompleteness();
    const hasTime = transcriptHasTimestamp(cleaned);
    showToast(hasTime ? "转写已关联，检测到时间戳，可点击定位。" : "转写已关联；未检测到时间戳，因此只提供阅读。");
  } catch (error) {
    console.error(error);
    showToast(`读取失败：${error.message || "请确认是有效的 docx / txt / md 文件"}`);
  }
}

async function importSummary(file) {
  const record = getRecord();
  if (!record) return;
  try {
    showToast("正在读取会议总结…");
    let text;
    if (/\.docx$/i.test(file.name)) text = await extractDocxText(file, { formatted: true });
    else if (/\.(txt|md)$/i.test(file.name)) text = await file.text();
    else throw new Error("仅支持 docx / txt / md 格式");
    const cleaned = cleanTranscriptText(text);
    if (!cleaned) throw new Error("文档正文为空");
    const previousPath = record.summaryPath || "";
    record.summary = cleaned;
    record.summaryName = file.name;
    record.summaryUpdated = new Date().toLocaleString("zh-CN", { hour12: false });
    record.summaryPath = "";
    if (NATIVE) {
      const sourcePath = NATIVE.getPathForFile(file);
      record.summaryPath = await NATIVE.saveSummaryFile(sourcePath, record, file.name);
    }
    if (NATIVE && previousPath && previousPath !== record.summaryPath) await NATIVE.deleteFile(previousPath);
    state.summaryMode = "preview";
    saveRecords(); renderList(); renderDetail();
    if (state.view === "completeness") renderCompleteness();
    showToast("会议总结已关联，可预览、编辑和搜索。");
  } catch (error) {
    console.error(error);
    showToast(`读取失败：${error.message || "请确认是有效的 docx / txt / md 文件"}`);
  }
}

function docxParagraphText(paragraph) {
  const walk = node => {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const name = node.localName;
    if (name === "t") return node.textContent || "";
    if (name === "tab") return "\t";
    if (name === "br" || name === "cr") return "\n";
    return [...node.childNodes].map(walk).join("");
  };
  return walk(paragraph);
}

function docxHeadingLevel(paragraph, styleNames) {
  const styleNode = paragraph.getElementsByTagName("w:pStyle")[0];
  const styleId = styleNode?.getAttribute("w:val") || "";
  const styleName = styleNames[styleId] || styleId;
  if (/title|标题/i.test(styleName) && !/heading\s*[2-6]|标题\s*[2-6]/i.test(styleName)) return 1;
  const match = styleName.match(/heading\s*([1-6])|标题\s*([1-6])/i) || styleName.match(/^([1-6])$/);
  return match ? Number(match[1] || match[2]) : 0;
}

async function extractDocxText(file, { formatted = false } = {}) {
  if (!("DecompressionStream" in window)) throw new Error("当前浏览器不支持解压 docx，请使用新版 Edge 或 Chrome");
  const buffer = await file.arrayBuffer();
  const view = new DataView(buffer);
  let eocd = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 docx 压缩文档");
  const centralOffset = view.getUint32(eocd + 16, true);
  const entries = view.getUint16(eocd + 10, true);
  const decoder = new TextDecoder("utf-8");
  const targets = new Map();
  let cursor = centralOffset;
  for (let index = 0; index < entries; index++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const compression = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = decoder.decode(new Uint8Array(buffer, cursor + 46, nameLength));
    if (name === "word/document.xml" || name === "word/styles.xml") targets.set(name, { compression, compressedSize, localOffset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  const readEntry = async target => {
    if (!target) return null;
    const local = target.localOffset;
    const nameLength = view.getUint16(local + 26, true);
    const extraLength = view.getUint16(local + 28, true);
    const dataStart = local + 30 + nameLength + extraLength;
    if (target.compression === 8) {
      const stream = new Blob([buffer.slice(dataStart, dataStart + target.compressedSize)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Response(stream).text();
    }
    if (target.compression === 0) return decoder.decode(buffer.slice(dataStart, dataStart + target.compressedSize));
    throw new Error("暂不支持此 docx 压缩方式");
  };
  const documentTarget = targets.get("word/document.xml");
  if (!documentTarget) throw new Error("docx 中找不到正文 document.xml");
  const xml = new DOMParser().parseFromString(await readEntry(documentTarget), "application/xml");
  if (xml.querySelector("parsererror")) throw new Error("docx 正文 XML 解析失败");
  const styleNames = {};
  const stylesText = await readEntry(targets.get("word/styles.xml"));
  if (stylesText) {
    const stylesXml = new DOMParser().parseFromString(stylesText, "application/xml");
    for (const style of stylesXml.getElementsByTagName("w:style")) {
      const id = style.getAttribute("w:styleId");
      const nameNode = style.getElementsByTagName("w:name")[0];
      if (id && nameNode) styleNames[id] = nameNode.getAttribute("w:val") || id;
    }
  }
  const body = xml.getElementsByTagName("w:body")[0] || xml.documentElement;
  const blocks = [];
  for (const node of [...body.children]) {
    if (node.localName === "p") {
      const text = docxParagraphText(node).trim();
      if (!text) continue;
      const level = formatted ? docxHeadingLevel(node, styleNames) : 0;
      blocks.push(level ? `${"#".repeat(level)} ${text}` : text);
    } else if (node.localName === "tbl") {
      for (const row of [...node.children].filter(child => child.localName === "tr")) {
        const cells = [...row.children].filter(child => child.localName === "tc").map(cell =>
          [...cell.children].filter(child => child.localName === "p").map(docxParagraphText).join(" ").trim()
        ).filter(Boolean);
        if (cells.length) blocks.push(cells.join(" | "));
      }
    }
  }
  // 过滤 Word 里只有空格 / 全角空格 / 制表符的空段落，避免预览出现成片空白行。
  return cleanTranscriptText(blocks.join("\n"));
}

function bindGlobalEvents() {
  $$(".nav-item").forEach(button => button.addEventListener("click", () => switchView(button.dataset.view)));
  $("#empty-trash").addEventListener("click", emptyTrash);
  $("#reload-data").addEventListener("click", async () => {
    const ok = await confirmAction({ title: "重新加载资料", message: "将重新读取本地索引并刷新全部列表，是否继续？", confirmText: "重新加载" });
    if (ok) await reloadFromDisk();
  });
  $$("[data-context-action]").forEach(button => button.addEventListener("click", () => handleRecordContextAction(button.dataset.contextAction)));
  $$("[data-completeness-action]").forEach(button => button.addEventListener("click", () => handleCompletenessAction(button.dataset.completenessAction)));
  document.addEventListener("click", event => {
    const menu = $("#record-context-menu");
    if (!menu.hidden && !menu.contains(event.target)) hideRecordContextMenu();
    const completenessMenu = $("#completeness-context-menu");
    if (!completenessMenu.hidden && !completenessMenu.contains(event.target)) hideCompletenessContextMenu();
    if (!event.target.closest?.(".search-wrap")) hideSearchResults();
  });
  document.addEventListener("contextmenu", event => {
    if (!event.target.closest?.(".record-card, .completeness-card, .context-menu")) { hideRecordContextMenu(); hideCompletenessContextMenu(); }
  });
  document.addEventListener("keydown", event => { if (event.key === "Escape") { hideRecordContextMenu(); hideCompletenessContextMenu(); hideSearchResults(); } });
  $("#record-list").addEventListener("scroll", () => { hideRecordContextMenu(); updateBackToTopButtons(); });
  $("#record-detail").addEventListener("scroll", updateBackToTopButtons);
  $("#list-back-to-top").addEventListener("click", () => scrollPanelToTop($("#record-list"), $("#list-back-to-top")));
  $("#detail-back-to-top").addEventListener("click", () => scrollPanelToTop($("#record-detail"), $("#detail-back-to-top")));
  window.addEventListener("resize", () => { hideRecordContextMenu(); scheduleBackToTopUpdate(); });
  window.addEventListener("load", scheduleBackToTopUpdate);
  $("#global-search").addEventListener("input", () => {
    const keyword = $("#global-search").value.trim();
    state.searchHighlight = keyword;
    if (!["library", "favorites"].includes(state.view)) switchView("library");
    else renderList();
    renderSearchResults();
    highlightDetailKeyword(keyword);
  });
  $("#global-search").addEventListener("focus", () => {
    if ($("#global-search").value.trim()) renderSearchResults();
  });
  $("#global-search").addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if ($("#search-results").hidden) renderSearchResults();
      moveSearchSelection(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      const items = $$("#search-results .search-result-item");
      if (!$("#search-results").hidden && state.searchIndex >= 0 && items[state.searchIndex]) {
        event.preventDefault();
        items[state.searchIndex].click();
      } else if (!$("#search-results").hidden) {
        hideSearchResults();
      }
    } else if (event.key === "Escape") {
      hideSearchResults();
    }
  });
  ["filter-year", "filter-month", "filter-source", "filter-tag", "sort-order"].forEach(id => $(`#${id}`).addEventListener("change", renderList));
  $("#reset-filters").addEventListener("click", () => {
    ["filter-year", "filter-month", "filter-source", "filter-tag"].forEach(id => $(`#${id}`).value = "all");
    $("#sort-order").value = "date-desc"; $("#global-search").value = "";
    state.searchHighlight = "";
    hideSearchResults();
    renderList();
    highlightDetailKeyword("");
  });
  $("#open-add").addEventListener("click", () => { updateFilePreview(); updateAddNoAudioUI(); $("#add-dialog").showModal(); });
  $$("[data-close]").forEach(button => button.addEventListener("click", () => $(`#${button.dataset.close}`).close()));
  $("#no-audio-check").addEventListener("change", updateAddNoAudioUI);
  $("#edit-noaudio-check").addEventListener("change", () => updateRecordSettingsUI(true));
  $$("[data-source-tab]").forEach(button => button.addEventListener("click", () => {
    $("#no-audio-check").checked = false;
    state.addSource = button.dataset.sourceTab;
    updateAddNoAudioUI();
  }));
  $("#audio-files").addEventListener("change", updateFilePreview);
  $("#import-year").addEventListener("input", updateFilePreview);
  $("#avoid-future").addEventListener("change", updateFilePreview);
  $("#add-form").addEventListener("submit", async event => {
    event.preventDefault();
    const year = Number($("#import-year").value) || currentYear;
    const avoidFuture = $("#avoid-future").checked;
    const noAudio = $("#no-audio-check").checked;
    const newRecords = [];
    try {
      if (noAudio) {
        const name = $("#noaudio-name").value.trim();
        if (!name) { showToast("请填写会议名称 / 标题。"); return; }
        newRecords.push(makeRecord(name, parseFileName(name, year, avoidFuture), { noAudio: true }));
      } else if (state.addSource === "local") {
        const files = [...$("#audio-files").files];
        if (!files.length) { showToast("请先选择至少一个本地音频文件。"); return; }
        for (const file of files) {
          const parsed = parseFileName(file.name, year, avoidFuture);
          const record = makeRecord(file.name, parsed, { hasLocal: true, localName: file.name, localSize: file.size });
          record.duration = await audioDuration(file);
          if (NATIVE) {
            const sourcePath = NATIVE.getPathForFile(file);
            record.localPath = await NATIVE.saveAudioFile(sourcePath, record);
          } else {
            await dbPut(record.id, file);
          }
          newRecords.push(record);
        }
      } else {
        const originalName = $("#link-name").value.trim();
        const url = $("#link-url").value.trim();
        if (!originalName || !url) { showToast("请填写音频文件名和云端链接。"); return; }
        newRecords.push(makeRecord(originalName, parseFileName(originalName, year, avoidFuture), { url }));
      }
      state.records.push(...newRecords);
      state.selectedId = newRecords[0].id;
      state.detailTab = "summary";
      state.summaryMode = noAudio ? "edit" : "preview";
      saveRecords(); refreshFilterOptions();
      $("#add-dialog").close();
      $("#add-form").reset(); $("#import-year").value = currentYear; $("#avoid-future").checked = true;
      $("#no-audio-check").checked = false; $("#noaudio-name").value = "";
      updateAddNoAudioUI(); updateFilePreview();
      switchView("library");
      // 云端链接不必先打开详情：后台预探测时长，成功后自动写入索引并刷新列表。
      newRecords.forEach(record => { if (record.url && !record.hasLocal) probeUrlDuration(record); });
      showToast(noAudio
        ? `已建立 ${newRecords.length} 条无录音会议记录，可直接填写会议总结。`
        : `已建立 ${newRecords.length} 条音频记录，完整日期已归档。`);
    } catch (error) {
      console.error(error); showToast("添加失败，请重试。");
    }
  });
  $("#replace-audio-file").addEventListener("change", async event => {
    if (event.target.files[0]) await importLocalAudio(event.target.files[0]);
    event.target.value = "";
  });
  $("#transcript-file").addEventListener("change", async event => {
    if (event.target.files[0]) await importTranscript(event.target.files[0]);
    event.target.value = "";
  });
  $("#summary-file").addEventListener("change", async event => {
    if (event.target.files[0]) await importSummary(event.target.files[0]);
    event.target.value = "";
  });
  $("#save-record-settings").addEventListener("click", () => {
    const record = getRecord(settingsRecordId) || getRecord();
    if (!record) return;
    const noAudio = $("#edit-noaudio-check").checked;
    const date = $("#edit-date").value;
    if (!date) { showToast(noAudio ? "会议日期不能为空。" : "完整录音日期不能为空。"); return; }
    const titleText = $("#edit-alias").value.trim();
    if (noAudio && !titleText) { showToast("会议标题不能为空。"); return; }
    if (noAudio) {
      // 无录音会议没有真实文件名：标题直接写入名称字段，不再区分「备注名 / 真实文件名」。
      record.originalName = titleText;
      record.title = titleText;
      record.alias = "";
    } else {
      // 普通音频记录：输入框是备注名，真实文件名保持不变；链接输入框此时可见。
      // 从无录音会议转回时，输入框里可能仍是会议标题；与真实文件名相同则视为「未填备注名」。
      record.alias = titleText === record.originalName ? "" : titleText;
      const nextUrl = $("#edit-url").value.trim();
      if (nextUrl !== record.url) record.activeUrl = "";
      record.url = nextUrl;
    }
    record.noAudio = noAudio;
    record.description = $("#edit-description").value.trim();
    record.date = date;
    record.time = $("#edit-time").value || "";
    saveRecords(); refreshFilterOptions(); $("#record-menu-dialog").close(); renderList(); renderDetail();
    if (state.view === "completeness") renderCompleteness();
    if (noAudio) {
      showToast("会议标题、说明、日期与时间已保存，已标记为无录音会议。");
    } else if (!record.url && !record.hasLocal) {
      showToast("已转回普通音频记录；请在详情里上传本地文件，或下次填写云端链接。");
    } else {
      showToast("备注名、音频说明、完整日期和链接已保存。");
    }
  });
  $("#delete-record").addEventListener("click", () => deleteRecord(getRecord(settingsRecordId) || getRecord()));
}

function makeRecord(originalName, parsed, source) {
  return {
    id: `record-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    originalName, title: parsed.title, alias: "", description: "", date: parsed.date,
    time: parsed.time || "", noAudio: false, ignoreMissing: false,
    hasLocal: false, localName: "", localSize: 0, url: "", duration: 0, favorite: false, deleted: false,
    tags: [], transcriptName: "", transcriptText: "", transcriptUpdated: "", summary: "",
    summaryName: "", summaryUpdated: "", summaryPath: "",
    ...source, createdAt: Date.now()
  };
}

function updateLoadProgress(percent, label, detail) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  const status = $("#load-status");
  if (!status) return;
  $("#load-status-label").textContent = label;
  $("#load-status-detail").textContent = detail;
  $("#load-progress-value").textContent = `${value}%`;
  $("#load-progress-bar").style.width = `${value}%`;
  $("#load-progress").setAttribute("aria-valuenow", String(value));
  status.classList.toggle("complete", value === 100);
}

async function reloadFromDisk() {
  const button = $("#reload-data");
  if (button) button.disabled = true;
  updateLoadProgress(10, "正在重新加载", "读取本地索引");
  if (NATIVE) {
    try {
      await NATIVE.saveData(state.records);
      const saved = await NATIVE.loadData();
      if (Array.isArray(saved)) state.records = saved;
    } catch (error) {
      console.error(error);
      showToast("重新加载失败，已保留当前资料。");
      updateLoadProgress(100, "资料加载完成", `${activeRecords().length} 条记录已就绪`);
      if (button) button.disabled = false;
      return;
    }
  }
  if (!getRecord()) state.selectedId = activeRecords()[0]?.id || "";
  updateTrashCount();
  refreshFilterOptions();
  updateLoadProgress(55, "正在重新加载", `整理 ${activeRecords().length} 条音频记录`);
  renderList();
  if (state.view === "completeness") renderCompleteness();
  if (state.view === "tags") renderTags();
  if (state.view === "trash") renderTrash();
  if (["library", "favorites"].includes(state.view)) {
    updateLoadProgress(80, "正在重新加载", "准备当前音频");
    await renderDetail();
  }
  updateLoadProgress(100, "资料加载完成", `${activeRecords().length} 条记录已就绪`);
  showToast("资料已重新加载。");
  if (button) button.disabled = false;
}

async function init() {
  updateLoadProgress(10, "正在加载资料", "读取本地索引");
  if (NATIVE) {
    try {
      const saved = await NATIVE.loadData();
      if (Array.isArray(saved)) state.records = saved;
      if (!getRecord()) state.selectedId = activeRecords()[0]?.id || "";
      updateTrashCount();
    } catch (error) {
      console.error(error);
      showToast("读取本地索引失败，已使用备用数据。 ");
    }
  }
  updateLoadProgress(40, "正在加载资料", `整理 ${activeRecords().length} 条音频记录`);
  $("#import-year").value = currentYear;
  bindGlobalEvents();
  refreshFilterOptions();
  updateFilePreview();
  updateLoadProgress(70, "正在加载资料", "显示音频列表与筛选信息");
  renderList();
  updateLoadProgress(85, "正在加载资料", "准备当前音频与会议总结");
  await renderDetail();
  updateLoadProgress(100, "资料加载完成", `${activeRecords().length} 条记录已就绪`);
}

window.addEventListener("beforeunload", flushRecords);

init();
