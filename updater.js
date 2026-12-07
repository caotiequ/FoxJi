"use strict";

const { ipcRenderer } = require("electron");

const $ = selector => document.querySelector(selector);
let localVersion = "";
let targetVersion = "";
let selectedZip = "";
let busy = false;

function formatSize(bytes) {
  if (!bytes) return "";
  const mb = bytes / 1024 / 1024;
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function compareVersions(a, b) {
  const parse = value => String(value || "0").split(".").map(part => Number.parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function setStatus(element, message, type = "") {
  element.textContent = message;
  element.className = `status ${type}`.trim();
}

async function loadLocal() {
  const info = await ipcRenderer.invoke("updater:local-info");
  localVersion = info.version || "";
  $("#local-version").textContent = localVersion || "未知（旧版）";
  $("#local-date").textContent = info.root;
}

async function inspectZip(zipPath) {
  if (!zipPath.toLowerCase().endsWith(".zip")) throw new Error("请选择 .zip 格式的绿色版更新包。");
  selectedZip = zipPath;
  targetVersion = "";
  $("#zip-path").value = zipPath;
  $("#target-version").textContent = "读取中…";
  $("#target-date").textContent = "";
  $("#start-update").disabled = true;
  $("#show-notes").disabled = true;
  $("#notes").hidden = true;
  setStatus($("#inspect-status"), "正在检查更新包…");
  try {
    const info = await ipcRenderer.invoke("updater:inspect", zipPath);
    targetVersion = info.version;
    $("#target-version").textContent = info.version;
    $("#target-date").textContent = [info.releaseDate, formatSize(info.totalSize), `${info.fileCount} 个文件`].filter(Boolean).join(" · ");
    $("#notes-range").textContent = localVersion ? `${localVersion} → ${info.version}` : `更新至 ${info.version}`;
    $("#show-notes").disabled = false;
    const relation = localVersion ? compareVersions(info.version, localVersion) : 1;
    if (relation === 0) {
      setStatus($("#inspect-status"), "当前已经是要更新的版本，无需重复更新。", "success");
    } else if (relation < 0) {
      setStatus($("#inspect-status"), "更新包版本低于当前版本，已取消更新。", "error");
    } else {
      setStatus($("#inspect-status"), `检查通过，可更新到 ${info.version}。`, "success");
      $("#start-update").disabled = false;
    }
  } catch (error) {
    $("#target-version").textContent = "无法识别";
    setStatus($("#inspect-status"), error.message, "error");
  }
}

async function showNotes() {
  if (!selectedZip) return;
  $("#show-notes").disabled = true;
  try {
    const notes = await ipcRenderer.invoke("updater:notes", selectedZip);
    $("#notes").textContent = notes;
    $("#notes").hidden = false;
    $("#notes").scrollTop = 0;
  } catch (error) {
    setStatus($("#inspect-status"), error.message, "error");
  } finally {
    $("#show-notes").disabled = false;
  }
}

async function startUpdate() {
  if (!selectedZip || busy) return;
  busy = true;
  $("#confirm-text").textContent = localVersion
    ? `将把狐小记从 ${localVersion} 更新到 ${targetVersion}。请确认已完全退出狐小记主程序；更新助手会切换到后台完成替换。`
    : `将把狐小记更新到 ${targetVersion}。请确认已完全退出狐小记主程序；更新助手会切换到后台完成替换。`;
  $("#confirm-overlay").hidden = false;
}

async function confirmUpdate() {
  $("#confirm-overlay").hidden = true;
  $("#start-update").disabled = true;
  $("#browse").disabled = true;
  $("#show-notes").disabled = true;
  $("#progress-bar").style.width = "18%";
  setStatus($("#update-status"), "正在准备后台更新程序…");
  try {
    await ipcRenderer.invoke("updater:launch", selectedZip);
    $("#progress-bar").style.width = "100%";
    setStatus($("#update-status"), "更新助手已切换到后台，正在替换程序文件。完成后会提示是否启动狐小记。", "success");
  } catch (error) {
    busy = false;
    $("#progress-bar").style.width = "0%";
    $("#browse").disabled = false;
    $("#show-notes").disabled = false;
    $("#start-update").disabled = false;
    setStatus($("#update-status"), error.message, "error");
  }
}

$("#browse").addEventListener("click", async () => {
  const result = await ipcRenderer.invoke("updater:choose-zip");
  if (!result.canceled && result.filePaths[0]) await inspectZip(result.filePaths[0]);
});

$("#show-notes").addEventListener("click", showNotes);
$("#start-update").addEventListener("click", startUpdate);
$("#cancel-update").addEventListener("click", () => { $("#confirm-overlay").hidden = true; busy = false; });
$("#confirm-update").addEventListener("click", confirmUpdate);

const card = document.querySelector(".card");
card.addEventListener("dragover", event => { event.preventDefault(); card.classList.add("drop-active"); });
card.addEventListener("dragleave", () => card.classList.remove("drop-active"));
card.addEventListener("drop", event => {
  event.preventDefault();
  card.classList.remove("drop-active");
  const file = event.dataTransfer.files[0];
  if (file) inspectZip(file.path);
});

loadLocal().catch(error => setStatus($("#inspect-status"), error.message, "error"));
