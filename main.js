'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const engine = require('./src/engine');

let win = null;
const state = { file: null, analysis: null };

function createWindow() {
  win = new BrowserWindow({
    width: 1140, height: 860, minWidth: 940, minHeight: 620,
    backgroundColor: '#0f1116',
    show: false,
    autoHideMenuBar: true,
    title: 'Shefo Audio Tools',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });
  win.loadFile(path.join(__dirname, 'src', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-finish-load', () => {
    const auto = process.env.SHEFO_AUTO_OPEN;
    if (auto) setTimeout(() => { win.webContents.executeJavaScript('window.__shefoLoad && window.__shefoLoad(' + JSON.stringify(auto) + ')'); }, 600);
    if (process.env.SHEFO_AUTO_TAB) setTimeout(() => { win.webContents.executeJavaScript("document.querySelector('[data-tab=\"" + process.env.SHEFO_AUTO_TAB + "\"]').click()"); }, 4000);
    if (process.env.SHEFO_AUTO_ACT) setTimeout(() => { win.webContents.executeJavaScript(process.env.SHEFO_AUTO_ACT); }, 6000);
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

function sendProgress(p) { if (win && !win.isDestroyed()) win.webContents.send('progress', p); }

ipcMain.handle('ffmpeg-info', async () => {
  try { return await engine.version(); } catch (e) { return { ok: false, error: String(e.message || e) }; }
});

ipcMain.handle('pick-file', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'اختار ملف صوت أو فيديو',
    properties: ['openFile'],
    filters: [
      { name: 'كل الملفات المدعومة', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma', 'aif', 'aiff', 'mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'] },
      { name: 'صوت', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma', 'aif', 'aiff'] },
      { name: 'فيديو', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'] },
      { name: 'كل الملفات', extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('analyze', async (_e, file) => {
  state.file = file;
  const a = await engine.analyze(file, (p) => sendProgress(p));
  state.analysis = a;
  return {
    file,
    name: path.basename(file),
    duration: a.info.duration,
    hasVideo: a.info.hasVideo,
    width: a.info.width,
    height: a.info.height,
    sampleRate: a.info.sampleRate,
    channels: a.info.channels,
    noiseFloor: a.noiseFloor,
    wave: a.wave,
    speechSeconds: a.speechSeconds,
    regionCount: a.regionCount
  };
});

ipcMain.handle('plan-cut', async (_e, params) => {
  if (!state.analysis) throw new Error('مفيش ملف متحمّل');
  const plan = engine.planCut(state.analysis, params || {});
  return {
    segments: plan.segments,
    outDuration: plan.outDuration,
    removed: plan.removed,
    regionCount: plan.regionCount,
    threshold: plan.threshold
  };
});

ipcMain.handle('preview', async (_e, payload) => {
  if (!state.analysis) throw new Error('مفيش ملف متحمّل');
  const ext = payload.ext || '.wav';
  const outPath = path.join(app.getPath('temp'), 'shefo-preview-' + Date.now() + ext);
  const job = { mode: payload.mode, params: payload.params || {}, input: state.file, output: outPath, analysis: state.analysis };
  await engine.render(job, (p) => sendProgress(p));
  return { path: outPath, url: pathToFileURL(outPath).href };
});

ipcMain.handle('export', async (_e, payload) => {
  if (!state.analysis) throw new Error('مفيش ملف متحمّل');
  const base = path.basename(state.file, path.extname(state.file));
  const isVideo = state.analysis.info.hasVideo && payload.keepVideo;
  const suffix = payload.mode === 'clean' ? '-clean' : '-cut';
  const ext = payload.format || (isVideo ? '.mp4' : '.wav');
  const r = await dialog.showSaveDialog(win, {
    title: 'احفظ الملف',
    defaultPath: path.join(path.dirname(state.file), base + suffix + ext),
    filters: ext === '.mp3' ? [{ name: 'MP3', extensions: ['mp3'] }]
      : ext === '.mp4' ? [{ name: 'فيديو MP4', extensions: ['mp4'] }]
      : [{ name: 'WAV', extensions: ['wav'] }]
  });
  if (r.canceled || !r.filePath) return null;
  const job = { mode: payload.mode, params: payload.params || {}, input: state.file, output: r.filePath, analysis: state.analysis };
  await engine.render(job, (p) => sendProgress(p));
  return { path: r.filePath, url: pathToFileURL(r.filePath).href };
});

ipcMain.handle('open-folder', async (_e, file) => { if (file && fs.existsSync(file)) shell.showItemInFolder(file); return true; });
ipcMain.handle('file-url', async (_e, p) => pathToFileURL(p).href);
