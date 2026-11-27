const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  pickFile: () => ipcRenderer.invoke('pick-file'),
  analyze: (file) => ipcRenderer.invoke('analyze', file),
  planCut: (params) => ipcRenderer.invoke('plan-cut', params),
  preview: (payload) => ipcRenderer.invoke('preview', payload),
  exportFile: (payload) => ipcRenderer.invoke('export', payload),
  openFolder: (file) => ipcRenderer.invoke('open-folder', file),
  ffmpegInfo: () => ipcRenderer.invoke('ffmpeg-info'),
  onProgress: (cb) => ipcRenderer.on('progress', (_e, data) => cb(data)),
  pathForFile: (f) => { try { return webUtils.getPathForFile(f); } catch (e) { return f && f.path ? f.path : null; } }
});
