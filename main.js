"use strict";

const { app, BrowserWindow, Menu, ipcMain, nativeImage } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const fsp = fs.promises;
const { pathToFileURL } = require("node:url");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const root = app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, "runtime");
const folders = ["data", "audios", "transcripts", "summaries", "tags"];
for (const folder of folders) fs.mkdirSync(path.join(root, folder), { recursive: true });
app.setPath("userData", path.join(root, "data", "profile"));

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
  for (const record of previous) {
    const oldSummary = summaryRelative(record);
    if (!nextSummaryPaths.has(oldSummary)) await removeRelative(oldSummary);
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

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
