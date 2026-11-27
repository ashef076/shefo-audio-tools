'use strict';

const $ = (s) => document.querySelector(s);

const state = { file: null, analysis: null, mode: 'clean', busy: false, plan: null, out: null };

const els = {
  drop: $('#drop'), workspace: $('#workspace'), pickBtn: $('#pickBtn'), changeBtn: $('#changeBtn'),
  fileName: $('#fileName'), fileMeta: $('#fileMeta'), wave: $('#wave'), stats: $('#stats'),
  panelClean: $('#panel-clean'), panelCut: $('#panel-cut'), denoiseSeg: $('#denoiseSeg'),
  hp: $('#hp'), breaths: $('#breaths'), norm: $('#norm'),
  minSil: $('#minSil'), keepGap: $('#keepGap'), minSilV: $('#minSilV'), keepGapV: $('#keepGapV'),
  cutFmt: $('#cutFmt'), cleanFirst: $('#cleanFirst'), cleanFmt: $('#cleanFmt'),
  previewBtn: $('#previewBtn'), exportBtn: $('#exportBtn'), result: $('#result'),
  playerWrap: $('#playerWrap'), revealBtn: $('#revealBtn'),
  bar: $('#bar'), status: $('#status'), ver: $('#ver')
};

const PHASES = {
  probe: 'بقرا الملف...', decode: 'بفك الصوت...', analyze: 'بحلل الصوت...',
  breaths: 'بخفف النفس...', render: 'بشتغل على الملف...', done: 'خلص'
};

window.api.onProgress((p) => {
  if (typeof p.pct === 'number') els.bar.style.width = Math.min(100, p.pct) + '%';
  if (p.phase && PHASES[p.phase]) setStatus(PHASES[p.phase]);
});

function setStatus(t) { els.status.textContent = t; }

function fmtDur(sec) {
  if (!isFinite(sec) || sec <= 0) return '0:00';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function msg(e) { return (e && (e.message || e.toString())) || 'حصلت مشكلة'; }

function setBusy(b) {
  state.busy = b;
  [els.previewBtn, els.exportBtn, els.pickBtn, els.changeBtn].forEach((x) => { if (x) x.disabled = b; });
  if (!b) els.bar.style.width = '0%';
}

/* ---------- file loading ---------- */

async function pick() {
  const f = await window.api.pickFile();
  if (f) load(f);
}

async function load(file) {
  if (state.busy) return;
  state.file = file;
  state.plan = null;
  state.out = null;
  els.drop.classList.add('hidden');
  els.workspace.classList.remove('hidden');
  els.result.classList.add('hidden');
  els.playerWrap.innerHTML = '';
  els.fileName.textContent = file.split(/[\\/]/).pop();
  els.fileMeta.textContent = '';
  els.stats.textContent = '';
  setBusy(true);
  setStatus('بحلل الملف...');
  try {
    const a = await window.api.analyze(file);
    state.analysis = a;
    els.fileMeta.textContent = [
      fmtDur(a.duration),
      a.hasVideo ? `فيديو ${a.width}×${a.height}` : 'صوت',
      a.channels === 1 ? 'مونو' : 'ستيريو'
    ].join(' · ');
    drawWave();
    await refreshPlan();
    setStatus('جاهز');
  } catch (e) {
    setStatus('مشكلة: ' + msg(e));
    state.analysis = null;
  } finally {
    setBusy(false);
  }
}

/* ---------- plan / stats ---------- */

async function refreshPlan() {
  if (!state.analysis) return;
  if (state.mode !== 'cut') {
    state.plan = null;
    const a = state.analysis;
    els.stats.textContent = `المدة ${fmtDur(a.duration)} · الكلام حوالي ${fmtDur(a.speechSeconds)} · مستوى الدوشة ${Math.abs(Math.round(a.noiseFloor))} dB`;
    drawWave();
    return;
  }
  try {
    const plan = await window.api.planCut(cutParams());
    state.plan = plan;
    const pct = plan.removed > 0 ? Math.round((plan.removed / state.analysis.duration) * 100) : 0;
    els.stats.textContent = `هتشيل ${fmtDur(plan.removed)} (${pct}%) · عدد السكتات ${plan.regionCount} · المدة بعد القص ${fmtDur(plan.outDuration)}`;
    drawWave();
  } catch (e) {
    state.plan = null;
    els.stats.textContent = msg(e);
    drawWave();
  }
}

let planTimer = null;
function schedulePlan() {
  clearTimeout(planTimer);
  planTimer = setTimeout(refreshPlan, 180);
}

/* ---------- waveform ---------- */

function drawWave() {
  const cv = els.wave;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(200, cv.clientWidth);
  const h = cv.clientHeight || 130;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const a = state.analysis;
  if (!a) return;
  const dur = a.duration || 1;

  if (state.mode === 'cut' && state.plan) {
    ctx.fillStyle = 'rgba(255,107,107,0.13)';
    let cursor = 0;
    for (const s of state.plan.segments) {
      if (s.s > cursor) ctx.fillRect((cursor / dur) * w, 0, ((s.s - cursor) / dur) * w, h);
      cursor = s.e;
    }
    if (cursor < dur) ctx.fillRect((cursor / dur) * w, 0, ((dur - cursor) / dur) * w, h);
  }

  const peaks = a.wave || [];
  const n = peaks.length;
  if (!n) return;
  let top = 0;
  for (let i = 0; i < n; i++) if (peaks[i] > top) top = peaks[i];
  const gain = top > 0.02 ? Math.min(6, 0.95 / top) : 1;
  const mid = h / 2;
  const bw = w / n;
  ctx.fillStyle = state.mode === 'cut' ? '#2dd4a7' : '#78e0c3';
  for (let i = 0; i < n; i++) {
    const amp = Math.max(0.8, Math.min(1, peaks[i] * gain) * (mid - 5));
    ctx.fillRect(i * bw, mid - amp, Math.max(1, bw * 0.92), amp * 2);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.beginPath();
  ctx.moveTo(0, mid);
  ctx.lineTo(w, mid);
  ctx.stroke();
}

window.addEventListener('resize', drawWave);

/* ---------- params ---------- */

function cleanParams() {
  const on = els.denoiseSeg.querySelector('.on');
  return {
    denoise: Number(on ? on.dataset.v : 14),
    highpass: els.hp.checked,
    breaths: els.breaths.checked,
    breathDepthDb: 10,
    normalize: els.norm.checked
  };
}

function cutParams() {
  return Object.assign(cleanParams(), {
    minSilence: Number(els.minSil.value),
    keepGap: Number(els.keepGap.value),
    cleanFirst: els.cleanFirst.checked
  });
}

function outSpec() {
  if (!state.analysis) return { ext: '.wav', keepVideo: false };
  const hasVideo = !!state.analysis.hasVideo;
  if (state.mode === 'clean') return { ext: els.cleanFmt.value === 'mp3' ? '.mp3' : '.wav', keepVideo: false };
  const v = els.cutFmt.value;
  if (v === 'mp4') return { ext: '.mp4', keepVideo: true };
  if (v === 'wav') return { ext: '.wav', keepVideo: false };
  if (v === 'mp3') return { ext: '.mp3', keepVideo: false };
  return hasVideo ? { ext: '.mp4', keepVideo: true } : { ext: '.wav', keepVideo: false };
}

/* ---------- actions ---------- */

async function doPreview() {
  if (!state.analysis || state.busy) return;
  const spec = outSpec();
  setBusy(true);
  setStatus('بعمل معاينة...');
  try {
    const params = state.mode === 'clean' ? cleanParams() : cutParams();
    const r = await window.api.preview({ mode: state.mode, params, ext: spec.ext, keepVideo: spec.keepVideo });
    showPlayer(r.url, spec.ext === '.mp4');
    setStatus('المعاينة جاهزة');
  } catch (e) {
    setStatus('مشكلة: ' + msg(e));
  } finally {
    setBusy(false);
  }
}

async function doExport() {
  if (!state.analysis || state.busy) return;
  const spec = outSpec();
  setBusy(true);
  setStatus('بصدّر الملف...');
  try {
    const params = state.mode === 'clean' ? cleanParams() : cutParams();
    const r = await window.api.exportFile({ mode: state.mode, params, format: spec.ext, keepVideo: spec.keepVideo });
    if (!r) { setStatus('اتلغى الحفظ'); return; }
    state.out = r.path;
    showPlayer(r.url, spec.ext === '.mp4');
    setStatus('اتحفظ: ' + r.path);
  } catch (e) {
    setStatus('مشكلة: ' + msg(e));
  } finally {
    setBusy(false);
  }
}

function showPlayer(url, isVideo) {
  els.result.classList.remove('hidden');
  els.playerWrap.innerHTML = '';
  const el = document.createElement(isVideo ? 'video' : 'audio');
  el.src = url;
  el.controls = true;
  if (isVideo) { el.playsInline = true; }
  els.playerWrap.appendChild(el);
  els.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  el.play().catch(() => {});
}

/* ---------- wiring ---------- */

els.pickBtn.addEventListener('click', pick);
els.changeBtn.addEventListener('click', pick);
els.previewBtn.addEventListener('click', doPreview);
els.exportBtn.addEventListener('click', doExport);
els.revealBtn.addEventListener('click', () => { if (state.out) window.api.openFolder(state.out); });

document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.remove('on'));
    t.classList.add('on');
    state.mode = t.dataset.tab;
    els.panelClean.classList.toggle('hidden', state.mode !== 'clean');
    els.panelCut.classList.toggle('hidden', state.mode !== 'cut');
    els.result.classList.add('hidden');
    refreshPlan();
  });
});

els.denoiseSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  els.denoiseSeg.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
  b.classList.add('on');
});

els.minSil.addEventListener('input', () => {
  els.minSilV.textContent = Number(els.minSil.value).toFixed(2) + ' ث';
  schedulePlan();
});
els.keepGap.addEventListener('input', () => {
  els.keepGapV.textContent = Number(els.keepGap.value).toFixed(2) + ' ث';
  schedulePlan();
});
els.cleanFirst.addEventListener('change', schedulePlan);

['dragenter', 'dragover'].forEach((ev) => {
  document.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); els.drop.classList.add('over'); });
});
['dragleave', 'dragend'].forEach((ev) => {
  document.addEventListener(ev, (e) => { e.preventDefault(); els.drop.classList.remove('over'); });
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();
  els.drop.classList.remove('over');
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!f) return;
  let p = null;
  try { p = window.api.pathForFile ? window.api.pathForFile(f) : (f.path || null); } catch (err) { p = f.path || null; }
  if (p) load(p);
  else setStatus('مش قادر أوصل للملف، استخدم زرار "اختار ملف".');
});

els.ver.textContent = 'v1.0.0';

window.api.ffmpegInfo().then((info) => {
  if (!info || !info.ok) setStatus('تنبيه: مش لاقي ffmpeg. جرّب تعيد تثبيت البرنامج.');
});

window.__shefoLoad = load;
