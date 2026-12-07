"use strict";

const { app, BrowserWindow, Menu, ipcMain, dialog } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const fsp = fs.promises;
const { pathToFileURL } = require("node:url");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const executableName = path.basename(process.execPath);
const updaterWorker = process.argv.includes("--foxji-updater-worker");
const updaterMode = updaterWorker || executableName === "更新助手.exe";
const root = updaterWorker
  ? path.resolve(require("./updater-core").argValue("foxji-root") || path.dirname(process.execPath))
  : app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, "runtime");
const folders = ["data", "audios", "transcripts", "summaries", "tags"];
if (!updaterMode) {
  for (const folder of folders) fs.mkdirSync(path.join(root, folder), { recursive: true });
  app.setPath("userData", path.join(root, "data", "profile"));
} else {
  app.setPath("userData", path.join(app.getPath("temp"), "FoxJiUpdater"));
}

function safeName(name) {
  const cleaned = String(name || "untitled").replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").trim();
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "untitled";
}

function insideRoot(relativePath) {
  const resolved = path.resolve(root, relativePath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw new Error("Invalid file path");
  return resolved;
}

function recordParts(record) {
  const [year, month] = String(record.date || "1970-01-01").split("-");
  return { year: year || "1970", month: month || "01" };
}

async function uniqueDestination(folder, record, fileName, currentRelative) {
  const { year, month } = recordParts(record);
  const directory = path.join(root, folder, year, month);
  await fsp.mkdir(directory, { recursive: true });
  const parsed = path.parse(safeName(fileName));
  let candidate = path.join(directory, parsed.name + parsed.ext);
  let relative = path.relative(root, candidate);
  if (currentRelative && relative === currentRelative) return { absolute: candidate, relative };
  if (fs.existsSync(candidate)) {
    candidate = path.join(directory, `${parsed.name}-${String(record.id).slice(-6)}${parsed.ext}`);
    relative = path.relative(root, candidate);
  }
  return { absolute: candidate, relative };
}

async function writeAtomic(filePath, content) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp`;
  await fsp.writeFile(temp, content);
  await fsp.rename(temp, filePath);
}

function summaryRelative(record) {
  const { year, month } = recordParts(record);
  const base = path.parse(safeName(record.originalName)).name;
  return path.join("summaries", year, month, `${base}.md`);
}

async function removeRelative(relativePath) {
  if (!relativePath) return;
  try { await fsp.unlink(insideRoot(relativePath)); } catch (error) { if (error.code !== "ENOENT") throw error; }
}

ipcMain.handle("foxji:load-data", async () => {
  try { return JSON.parse(await fsp.readFile(path.join(root, "data", "library.json"), "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
});

let saveDataQueue = Promise.resolve();
async function persistData(records) {
  let previous = [];
  try { previous = JSON.parse(await fsp.readFile(path.join(root, "data", "library.json"), "utf8")); } catch {}
  if (!Array.isArray(previous)) previous = [];
  const nextSummaryPaths = new Set(records.map(record => summaryRelative(record)));
  const nextSummarySources = new Set(records.map(record => record.summaryPath).filter(Boolean));
  for (const record of previous) {
    const oldSummary = summaryRelative(record);
    if (!nextSummaryPaths.has(oldSummary)) await removeRelative(oldSummary);
    if (record.summaryPath && !nextSummarySources.has(record.summaryPath)) await removeRelative(record.summaryPath);
  }
  const serialized = JSON.stringify(records, null, 2);
  await writeAtomic(path.join(root, "data", "library.json"), serialized);
  const tags = [...new Set(records.flatMap(record => record.tags || []))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  await writeAtomic(path.join(root, "tags", "tags.json"), JSON.stringify(tags, null, 2));
  for (const record of records) {
    const summaryPath = insideRoot(summaryRelative(record));
    if (record.summary && record.summary.trim()) await writeAtomic(summaryPath, record.summary);
    else await removeRelative(summaryRelative(record));
  }
  return true;
}
ipcMain.handle("foxji:save-data", (event, records) => {
  const operation = saveDataQueue.catch(() => {}).then(() => persistData(records));
  saveDataQueue = operation;
  return operation;
});

ipcMain.handle("foxji:file-url", (event, relativePath) => {
  const absolute = insideRoot(relativePath);
  return fs.existsSync(absolute) ? pathToFileURL(absolute).href : "";
});

ipcMain.handle("foxji:save-audio-file", async (event, sourcePath, record) => {
  const destination = await uniqueDestination("audios", record, record.originalName, record.localPath);
  if (path.resolve(sourcePath) !== path.resolve(destination.absolute)) await fsp.copyFile(sourcePath, destination.absolute);
  return destination.relative;
});

ipcMain.handle("foxji:save-transcript-file", async (event, sourcePath, record, fileName) => {
  const destination = await uniqueDestination("transcripts", record, fileName, record.transcriptPath);
  if (path.resolve(sourcePath) !== path.resolve(destination.absolute)) await fsp.copyFile(sourcePath, destination.absolute);
  return destination.relative;
});

ipcMain.handle("foxji:save-summary-file", async (event, sourcePath, record, fileName) => {
  const destination = await uniqueDestination("summaries", record, fileName, record.summaryPath);
  if (path.resolve(sourcePath) !== path.resolve(destination.absolute)) await fsp.copyFile(sourcePath, destination.absolute);
  return destination.relative;
});

ipcMain.handle("foxji:save-audio-buffer", async (event, buffer, record) => {
  const destination = await uniqueDestination("audios", record, record.originalName, record.localPath);
  await fsp.writeFile(destination.absolute, Buffer.from(buffer));
  return destination.relative;
});

ipcMain.handle("foxji:delete-file", async (event, relativePath) => {
  await removeRelative(relativePath);
  return true;
});

ipcMain.handle("foxji:delete-record", async (event, record) => {
  await removeRelative(record.localPath);
  await removeRelative(record.transcriptPath);
  await removeRelative(record.summaryPath);
  await removeRelative(summaryRelative(record));
  return true;
});

ipcMain.handle("foxji:download-audio", async (event, record) => {
  const original = record.url;
  const fallback = /^https:\/\//i.test(original) ? original.replace(/^https:/i, "http:") : "";
  const candidates = fallback ? [original, fallback] : [original];
  let lastError;
  for (const candidate of candidates) {
    const destination = await uniqueDestination("audios", record, record.originalName, record.localPath);
    const temp = `${destination.absolute}.download`;
    try {
      const response = await fetch(candidate, { redirect: "follow" });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temp));
      await fsp.rename(temp, destination.absolute);
      return { localPath: destination.relative, resolvedUrl: candidate, size: (await fsp.stat(destination.absolute)).size };
    } catch (error) {
      lastError = error;
      try { await fsp.unlink(temp); } catch {}
    }
  }
  throw lastError || new Error("Download failed");
});

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    backgroundColor: "#f4f5f2",
    icon: path.join(__dirname, "renderer", "assets", "foxji-app-icon.png"),
    title: "狐小记 FoxJi",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });
  let allowClose = false;
  window.on("close", event => {
    if (allowClose) return;
    event.preventDefault();
    const flush = window.webContents.executeJavaScript("state.records").then(records => {
      const operation = saveDataQueue.catch(() => {}).then(() => persistData(records));
      saveDataQueue = operation;
      return operation;
    });
    Promise.race([flush, new Promise(resolve => setTimeout(resolve, 2000))]).finally(() => {
      allowClose = true;
      if (!window.isDestroyed()) window.close();
    });
  });
  window.once("ready-to-show", () => window.show());
  window.loadFile(path.join(__dirname, "renderer", "index.html"));
}

function isFoxJiRunning() {
  if (process.platform !== "win32") return false;
  try {
    const output = require("node:child_process").execFileSync("tasklist", ["/FI", "IMAGENAME eq 狐小记.exe", "/FO", "CSV", "/NH"], { encoding: "utf8" });
    return output.includes("狐小记.exe");
  } catch { return false; }
}

function setupUpdaterIpc() {
  const core = require("./updater-core");
  ipcMain.handle("updater:choose-zip", () => dialog.showOpenDialog({
    title: "选择狐小记绿色版更新包",
    properties: ["openFile"],
    filters: [{ name: "狐小记更新包", extensions: ["zip"] }]
  }));
  ipcMain.handle("updater:local-info", () => ({ root, version: core.localVersion(root) }));
  ipcMain.handle("updater:inspect", (_event, zipPath) => {
    const info = core.inspectZip(zipPath);
    return {
      zipPath: info.zipPath,
      product: info.product,
      version: info.version,
      releaseDate: info.releaseDate,
      fileCount: info.fileCount,
      totalSize: info.totalSize,
      changelog: info.changelog
    };
  });
  ipcMain.handle("updater:notes", (_event, zipPath) => {
    const info = core.inspectZip(zipPath);
    return core.extractReleaseNotes(info.changelog, core.localVersion(root), info.version);
  });
  ipcMain.handle("updater:launch", (_event, zipPath) => {
    if (isFoxJiRunning()) throw new Error("狐小记主程序仍在运行，请先完全退出狐小记，再点击开始更新。");
    const info = core.inspectZip(zipPath);
    const current = core.localVersion(root);
    if (current && core.compareVersions(info.version, current) <= 0) {
      throw new Error(current === info.version ? "当前已经是要更新的版本，无需重复更新。" : "更新包版本低于当前版本，已取消更新。");
    }
    const worker = core.launchWorker(root, zipPath);
    setTimeout(() => app.quit(), 350);
    return { ok: true, version: info.version, workerRoot: worker.workerRoot };
  });
}

function createUpdaterWindow() {
  const window = new BrowserWindow({
    width: 780,
    height: 680,
    minWidth: 680,
    minHeight: 600,
    backgroundColor: "#f4f5f2",
    icon: path.join(__dirname, "renderer", "assets", "foxji-app-icon.png"),
    title: "狐小记 · 更新助手",
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, webSecurity: true }
  });
  window.setMenu(null);
  window.loadFile(path.join(__dirname, "updater.html"));
}

async function runUpdaterWorker() {
  const core = require("./updater-core");
  const workerRoot = path.dirname(process.execPath);
  const zipPath = core.argValue("foxji-zip");
  const parentPid = Number(core.argValue("foxji-parent")) || 0;
  try {
    await core.waitForProcessExit(parentPid);
    const result = await core.applyUpdate(root, zipPath);
    const choice = dialog.showMessageBoxSync({
      type: "info",
      title: "狐小记更新完成",
      message: `已更新到 ${result.version}`,
      detail: "程序文件已更新，data / audios / transcripts / summaries / tags 五个数据文件夹均原样保留。",
      buttons: ["立即启动狐小记", "稍后启动"],
      defaultId: 0,
      cancelId: 1
    });
    if (choice === 0) {
      const exe = path.join(root, "狐小记.exe");
      if (fs.existsSync(exe)) require("node:child_process").spawn(exe, [], { detached: true, stdio: "ignore" }).unref();
    }
  } catch (error) {
    dialog.showMessageBoxSync({
      type: "error",
      title: "狐小记更新失败",
      message: "更新未完成，程序已尝试回滚到更新前状态。",
      detail: error.message
    });
  } finally {
    try {
      const localAppData = process.env.LOCALAPPDATA || path.join(require("node:os").homedir(), "AppData", "Local");
      const resultFile = path.join(localAppData, "FoxJi", "updates", "last-result.json");
      if (fs.existsSync(resultFile) && workerRoot.includes(`${path.sep}FoxJi${path.sep}updates${path.sep}worker-`)) {
        setTimeout(() => { try { fs.rmSync(workerRoot, { recursive: true, force: true }); } catch {} }, 1200);
      }
    } catch {}
    app.quit();
  }
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  if (updaterMode) {
    if (updaterWorker) runUpdaterWorker();
    else { setupUpdaterIpc(); createUpdaterWindow(); }
    return;
  }
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
