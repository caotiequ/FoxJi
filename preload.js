"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("FoxJiNative", {
  getPathForFile: file => webUtils.getPathForFile(file),
  loadData: () => ipcRenderer.invoke("foxji:load-data"),
  saveData: records => ipcRenderer.invoke("foxji:save-data", records),
  fileUrl: relativePath => ipcRenderer.invoke("foxji:file-url", relativePath),
  saveAudioFile: (sourcePath, record) => ipcRenderer.invoke("foxji:save-audio-file", sourcePath, record),
  saveTranscriptFile: (sourcePath, record, fileName) => ipcRenderer.invoke("foxji:save-transcript-file", sourcePath, record, fileName),
  saveSummaryFile: (sourcePath, record, fileName) => ipcRenderer.invoke("foxji:save-summary-file", sourcePath, record, fileName),
  saveAudioBuffer: (buffer, record) => ipcRenderer.invoke("foxji:save-audio-buffer", buffer, record),
  deleteFile: relativePath => ipcRenderer.invoke("foxji:delete-file", relativePath),
  deleteRecord: record => ipcRenderer.invoke("foxji:delete-record", record),
  downloadAudio: record => ipcRenderer.invoke("foxji:download-audio", record)
});
