"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");

const USER_FOLDERS = new Set(["data", "audios", "transcripts", "summaries", "tags"]);
const MANAGED_ROOT_NAMES = new Set([
  "狐小记.exe", "更新助手.exe", "FoxJi.exe", "resources", "locales", "version.json",
  "CHANGELOG.md", "README.md", "LICENSE", "LICENSES.chromium.html", "version",
  "chrome_100_percent.pak", "chrome_200_percent.pak", "d3dcompiler_47.dll",
  "dxcompiler.dll", "electron_wer.dll", "ffmpeg.dll", "icudtl.dat", "resources.pak",
  "snapshot_blob.bin", "v8_context_snapshot.bin", "vk_swiftshader.dll",
  "vk_swiftshader_icd.json", "vulkan-1.dll"
]);

function argValue(name) {
  const prefix = `--${name}=`;
  const item = process.argv.find(value => value.startsWith(prefix));
  return item ? item.slice(prefix.length) : "";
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

function safeRelative(name) {
  const normalized = String(name || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length || parts.some(part => part === ".." || part === ".")) return "";
  if (/^[A-Za-z]:/.test(normalized)) return "";
  return parts.join("/");
}

function readZipCatalog(buffer) {
  const eocdStart = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= eocdStart; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 ZIP 压缩包。");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("ZIP 目录损坏，无法读取更新包。");
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const rawName = buffer.subarray(offset + 46, offset + 46 + nameLength);
    const name = (flags & 0x800 ? rawName.toString("utf8") : rawName.toString("latin1")).replace(/\\/g, "/");
    const relative = safeRelative(name);
    if (!relative) throw new Error(`更新包含不安全路径：${name}`);
    if (flags & 1) throw new Error("不支持加密的 ZIP 更新包。");
    if (![0, 8].includes(method)) throw new Error(`不支持的 ZIP 压缩方式：${method}`);
    entries.push({ name, relative, method, compressedSize, size, localOffset, directory: name.endsWith("/") });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntry(buffer, entry) {
  const offset = entry.localOffset;
  if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== 0x04034b50) {
    throw new Error(`ZIP 数据损坏：${entry.name}`);
  }
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const start = offset + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > buffer.length) throw new Error(`ZIP 数据不完整：${entry.name}`);
  const compressed = buffer.subarray(start, end);
  const data = entry.method === 8 ? zlib.inflateRawSync(compressed) : Buffer.from(compressed);
  if (data.length !== entry.size) throw new Error(`ZIP 解压长度不一致：${entry.name}`);
  return data;
}

function detectPackagePrefix(entries) {
  const names = new Set(entries.map(entry => entry.relative));
  if (names.has("狐小记.exe") || names.has("FoxJi.exe")) return "";
  const roots = [...names].map(name => name.split("/")[0]).filter(name => !name.includes("."));
  if (!roots.length) return "";
  const prefix = roots[0];
  return names.has(`${prefix}/狐小记.exe`) || names.has(`${prefix}/FoxJi.exe`) ? prefix : "";
}

function stripPrefix(relative, prefix) {
  if (!prefix) return relative;
  return relative.startsWith(prefix + "/") ? relative.slice(prefix.length + 1) : relative;
}

function extractReleaseNotes(changelog, fromVersion, toVersion) {
  const lines = String(changelog || "").replace(/\r\n/g, "\n").split("\n");
  const sections = [];
  let current = null;
  for (const line of lines) {
    const heading = line.match(/^##\s+(\d+\.\d+\.\d+)[^\n]*/);
    if (heading) {
      if (current) sections.push(current);
      current = { version: heading[1], body: [] };
    } else if (current) current.body.push(line);
  }
  if (current) sections.push(current);
  const filtered = sections.filter(section => {
    if (compareVersions(section.version, toVersion) > 0) return false;
    return !fromVersion || compareVersions(section.version, fromVersion) > 0;
  });
  if (!filtered.length && fromVersion && compareVersions(fromVersion, toVersion) === 0) {
    const same = sections.find(section => compareVersions(section.version, toVersion) === 0);
    if (same) filtered.push(same);
  }
  if (!filtered.length) return toVersion ? `未找到 ${fromVersion || "当前版本"} 之后至 ${toVersion} 的更新说明。` : "更新包中暂无更新说明。";
  return filtered.map(section => `## ${section.version}\n\n${section.body.join("\n").trim()}`).join("\n\n---\n\n");
}

function inspectZip(zipPath) {
  const buffer = fs.readFileSync(zipPath);
  const catalog = readZipCatalog(buffer);
  const prefix = detectPackagePrefix(catalog);
  const files = new Map();
  for (const entry of catalog) {
    const relative = stripPrefix(entry.relative, prefix);
    if (relative && !entry.directory) files.set(relative, entry);
  }
  if (!files.has("狐小记.exe") && !files.has("FoxJi.exe")) throw new Error("更新包中未找到狐小记主程序。");
  if (!files.has("resources/app.asar")) throw new Error("更新包缺少 resources/app.asar。");
  const asar = readZipEntry(buffer, files.get("resources/app.asar"));
  if (asar.length < 16 || asar.readUInt32LE(0) !== 4 || asar.readUInt32LE(4) < 8 || asar.readUInt32LE(8) + 4 !== asar.readUInt32LE(4) || 16 + asar.readUInt32LE(4) > asar.length) {
    throw new Error("更新包中的 resources/app.asar 损坏或不是有效的狐小记程序。");
  }
  let version = "";
  let releaseDate = "";
  let product = "狐小记";
  if (files.has("version.json")) {
    try {
      const metadata = JSON.parse(readZipEntry(buffer, files.get("version.json")).toString("utf8"));
      version = String(metadata.version || "");
      releaseDate = String(metadata.releaseDate || "");
      product = String(metadata.product || metadata.name || product);
    } catch (error) { throw new Error(`version.json 无法读取：${error.message}`); }
  }
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("更新包缺少有效的 version.json 版本信息。");
  let changelog = "";
  if (files.has("CHANGELOG.md")) changelog = readZipEntry(buffer, files.get("CHANGELOG.md")).toString("utf8");
  return {
    zipPath,
    product,
    version,
    releaseDate,
    changelog,
    prefix,
    fileCount: files.size,
    totalSize: [...files.values()].reduce((sum, entry) => sum + entry.size, 0),
    catalog,
    buffer
  };
}

function extractPackage(info, destination) {
  fs.mkdirSync(destination, { recursive: true });
  let written = 0;
  for (const entry of info.catalog) {
    const relative = stripPrefix(entry.relative, info.prefix);
    if (!relative || entry.directory || USER_FOLDERS.has(relative.split("/")[0])) continue;
    const target = path.resolve(destination, relative);
    if (!target.startsWith(path.resolve(destination) + path.sep)) throw new Error(`不安全路径：${entry.name}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, readZipEntry(info.buffer, entry));
    written += 1;
  }
  return written;
}

function localVersion(root) {
  try {
    const metadata = JSON.parse(fs.readFileSync(path.join(root, "version.json"), "utf8"));
    if (/^\d+\.\d+\.\d+$/.test(metadata.version)) return metadata.version;
  } catch {}
  return "";
}

function isManagedRootName(name) {
  return MANAGED_ROOT_NAMES.has(name) || /\.(?:dll|pak|bin|dat|exe)$/i.test(name);
}

function listManagedEntries(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => isManagedRootName(entry.name))
    .map(entry => entry.name);
}

function linkOrCopy(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.linkSync(source, target);
  } catch {
    fs.copyFileSync(source, target);
  }
}

function mirrorTree(source, target, useHardLink = true) {
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(source)) mirrorTree(path.join(source, name), path.join(target, name), useHardLink);
  } else if (useHardLink) {
    linkOrCopy(source, target);
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
}

function backupProgram(root, backupRoot) {
  fs.mkdirSync(backupRoot, { recursive: true });
  for (const name of listManagedEntries(root)) mirrorTree(path.join(root, name), path.join(backupRoot, name));
}

function removeTreeManual(target) {
  const previousNoAsar = process.noAsar;
  process.noAsar = true;
  try {
    if (!fs.existsSync(target)) return;
    const stat = fs.lstatSync(target);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(target)) removeTreeManual(path.join(target, name));
      fs.rmdirSync(target);
    } else {
      fs.unlinkSync(target);
    }
  } finally {
    process.noAsar = previousNoAsar;
  }
}

function clearManagedProgram(root) {
  for (const name of listManagedEntries(root)) removeTreeManual(path.join(root, name));
}

function copyPackageToRoot(stage, root) {
  fs.mkdirSync(root, { recursive: true });
  for (const entry of fs.readdirSync(stage, { withFileTypes: true })) {
    if (USER_FOLDERS.has(entry.name)) continue;
    mirrorTree(path.join(stage, entry.name), path.join(root, entry.name), false);
  }
}

function rollbackProgram(root, backupRoot) {
  clearManagedProgram(root);
  if (!fs.existsSync(backupRoot)) return;
  for (const entry of fs.readdirSync(backupRoot, { withFileTypes: true })) {
    if (USER_FOLDERS.has(entry.name)) continue;
    mirrorTree(path.join(backupRoot, entry.name), path.join(root, entry.name));
  }
}

function waitForProcessExit(pid, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (!pid) return resolve();
      try { process.kill(pid, 0); } catch { return resolve(); }
      if (Date.now() - started > timeoutMs) return reject(new Error("等待更新助手退出超时。"));
      setTimeout(check, 150);
    };
    check();
  });
}

function prepareWorker(root) {
  const localAppData = process.env.LOCALAPPDATA || path.join(require("node:os").homedir(), "AppData", "Local");
  const updateRoot = path.join(localAppData, "FoxJi", "updates");
  const workerRoot = path.join(updateRoot, "worker-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8));
  fs.mkdirSync(workerRoot, { recursive: true });
  for (const name of listManagedEntries(root)) mirrorTree(path.join(root, name), path.join(workerRoot, name));
  const workerExe = path.join(workerRoot, "更新助手.exe");
  if (!fs.existsSync(workerExe)) throw new Error("未找到更新助手程序，请重新解压完整绿色版。");
  for (const old of fs.readdirSync(updateRoot)) {
    if (!old.startsWith("worker-")) continue;
    const full = path.join(updateRoot, old);
    try { if (Date.now() - fs.statSync(full).mtimeMs > 86400000) removeTreeManual(full); } catch {}
  }
  return { workerRoot, workerExe, updateRoot };
}

function launchWorker(root, zipPath) {
  const prepared = prepareWorker(root);
  const args = [
    "--foxji-updater-worker",
    `--foxji-root=${root}`,
    `--foxji-zip=${zipPath}`,
    `--foxji-parent=${process.pid}`
  ];
  const child = spawn(prepared.workerExe, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return prepared;
}

function debugUpdate(updateRoot, message) {
  if (process.env.FOXJI_UPDATER_DEBUG !== "1") return;
  try { fs.appendFileSync(path.join(updateRoot, "updater-debug.log"), `${new Date().toISOString()} ${message}\n`); } catch {}
}

async function applyUpdate(root, zipPath) {
  const localAppData = process.env.LOCALAPPDATA || path.join(require("node:os").homedir(), "AppData", "Local");
  const updateRoot = path.join(localAppData, "FoxJi", "updates");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const stage = path.join(updateRoot, "stage-" + stamp);
  const backup = path.join(updateRoot, "backup-" + stamp);
  const resultFile = path.join(updateRoot, "last-result.json");
  fs.mkdirSync(updateRoot, { recursive: true });
  debugUpdate(updateRoot, `start root=${root} zip=${zipPath}`);
  const previousNoAsar = process.noAsar;
  process.noAsar = true;
  try {
    const info = inspectZip(zipPath);
    debugUpdate(updateRoot, `inspected ${info.version}`);
    extractPackage(info, stage);
    debugUpdate(updateRoot, `extracted stage=${stage}`);
    backupProgram(root, backup);
    debugUpdate(updateRoot, `backup=${backup}`);
    clearManagedProgram(root);
    debugUpdate(updateRoot, "cleared old program");
    copyPackageToRoot(stage, root);
    debugUpdate(updateRoot, "copied new program");
    removeTreeManual(stage);
    debugUpdate(updateRoot, "removed staging files");
    const result = { ok: true, version: info.version, finishedAt: new Date().toISOString(), backup };
    fs.writeFileSync(resultFile, JSON.stringify(result, null, 2));
    return result;
  } catch (error) {
    debugUpdate(updateRoot, `error=${error.message}`);
    try { rollbackProgram(root, backup); debugUpdate(updateRoot, "rollback ok"); } catch (rollbackError) { error.message += `；回滚失败：${rollbackError.message}`; }
    const result = { ok: false, error: error.message, finishedAt: new Date().toISOString(), backup };
    fs.writeFileSync(resultFile, JSON.stringify(result, null, 2));
    throw error;
  } finally {
    process.noAsar = previousNoAsar;
  }
}

module.exports = {
  USER_FOLDERS,
  argValue,
  compareVersions,
  inspectZip,
  extractReleaseNotes,
  localVersion,
  launchWorker,
  applyUpdate,
  waitForProcessExit
};
