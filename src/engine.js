'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const isWin = process.platform === 'win32';
const EXE = isWin ? '.exe' : '';

function bin(name) {
  const cands = [];
  if (process.resourcesPath) cands.push(path.join(process.resourcesPath, 'bin', name + EXE));
  cands.push(path.join(__dirname, '..', 'resources', 'bin', name + EXE));
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) { /* ignore */ } }
  return name + EXE;
}
const FFMPEG = () => bin('ffmpeg');
const FFPROBE = () => bin('ffprobe');

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(cmd, args, { windowsHide: true }); } catch (e) { return reject(e); }
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => { out.push(d); if (opts.onStdout) opts.onStdout(d.toString()); });
    p.stderr.on('data', (d) => { err += d.toString(); if (opts.onStderr) opts.onStderr(d.toString()); });
    p.on('error', reject);
    p.on('close', (code) => {
      const stdout = Buffer.concat(out);
      if (code === 0 || opts.allowFail) resolve({ code, stdout, stderr: err });
      else {
        const tail = err.trim().split('\n').slice(-6).join('\n');
        reject(new Error(tail || ('ffmpeg فشل بالكود ' + code)));
      }
    });
  });
}

async function version() {
  const { stdout } = await run(FFMPEG(), ['-hide_banner', '-version']);
  const first = stdout.toString().split('\n')[0] || '';
  return { ok: true, ffmpeg: first, path: FFMPEG() };
}

function fps(rate) {
  if (!rate) return 0;
  const parts = String(rate).split('/');
  const a = parseFloat(parts[0]); const b = parseFloat(parts[1] || '1');
  return b ? a / b : a;
}

async function probe(file) {
  const { stdout } = await run(FFPROBE(), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(stdout.toString());
  const streams = j.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic === 1));
  const a = streams.find((s) => s.codec_type === 'audio');
  return {
    duration: parseFloat((j.format && j.format.duration) || '0') || 0,
    hasVideo: !!v,
    hasAudio: !!a,
    width: v ? v.width : 0,
    height: v ? v.height : 0,
    fps: v ? fps(v.r_frame_rate) : 0,
    sampleRate: a ? parseInt(a.sample_rate, 10) || 48000 : 0,
    channels: a ? a.channels || 2 : 0,
    formatName: (j.format && j.format.format_name) || ''
  };
}

function decodePcm(file, sr, ch) {
  return run(FFMPEG(), ['-v', 'error', '-i', file, '-vn', '-ac', String(ch), '-ar', String(sr), '-f', 's16le', 'pipe:1']);
}

function toInt16(buf) {
  const n = Math.floor(buf.length / 2);
  return new Int16Array(buf.buffer, buf.byteOffset, n);
}

const FRAME_MS = 20;

function frameLevels(data, sr) {
  const hop = Math.max(1, Math.round((sr * FRAME_MS) / 1000));
  const frames = [];
  for (let i = 0; i + hop <= data.length; i += hop) {
    let sum = 0, peak = 0;
    for (let j = i; j < i + hop; j++) {
      const v = data[j] / 32768;
      sum += v * v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sum / hop);
    frames.push({ t: i / sr, db: 20 * Math.log10(rms + 1e-7), peakDb: 20 * Math.log10(peak + 1e-7) });
  }
  return frames;
}

function percentile(arr, p) {
  const a = arr.slice().sort((x, y) => x - y);
  if (!a.length) return -70;
  const i = Math.min(a.length - 1, Math.max(0, Math.floor(a.length * p)));
  return a[i];
}

function speechRegions(frames, thr) {
  const onN = Math.max(1, Math.round(60 / FRAME_MS));
  const offN = Math.max(1, Math.round(240 / FRAME_MS));
  const regions = [];
  let above = 0, below = 0, inSpeech = false, start = 0;
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].db > thr) { above++; below = 0; } else { below++; above = 0; }
    if (!inSpeech && above >= onN) { inSpeech = true; start = frames[i - onN + 1].t; }
    else if (inSpeech && below >= offN) {
      inSpeech = false;
      regions.push({ start, end: frames[i - offN + 1].t + FRAME_MS / 1000 });
    }
  }
  if (inSpeech) regions.push({ start, end: frames[frames.length - 1].t + FRAME_MS / 1000 });
  return regions.filter((r) => r.end - r.start > 0.04);
}

function waveBuckets(data, count) {
  const n = data.length;
  const out = new Array(count).fill(0);
  if (!n) return out;
  const per = Math.max(1, Math.floor(n / count));
  for (let b = 0; b < count; b++) {
    const s = b * per;
    const e = Math.min(n, s + per);
    let peak = 0;
    for (let j = s; j < e; j++) { const a = Math.abs(data[j]); if (a > peak) peak = a; }
    out[b] = Math.round((peak / 32768) * 1000) / 1000;
  }
  return out;
}

async function analyze(file, onProgress) {
  if (onProgress) onProgress({ phase: 'probe', pct: 3 });
  const info = await probe(file);
  if (!info.hasAudio) throw new Error('الملف ده مافيهوش صوت. اختار ملف صوت أو فيديو فيه صوت.');
  if (onProgress) onProgress({ phase: 'decode', pct: 10 });
  const sr = 16000;
  const { stdout } = await decodePcm(file, sr, 1);
  const data = toInt16(stdout);
  if (!data.length) throw new Error('مش قادر أقرا الصوت من الملف ده.');
  if (onProgress) onProgress({ phase: 'analyze', pct: 55 });
  const frames = frameLevels(data, sr);
  const dbs = frames.map((f) => f.db);
  const noiseFloor = Math.max(-72, Math.min(-24, percentile(dbs, 0.2)));
  const regions = speechRegions(frames, noiseFloor + 9);
  const speechSeconds = regions.reduce((a, r) => a + (r.end - r.start), 0);
  const wave = waveBuckets(data, 1400);
  if (!info.duration && frames.length) info.duration = frames.length * (FRAME_MS / 1000);
  if (onProgress) onProgress({ phase: 'done', pct: 100 });
  return { info, frames, noiseFloor, regions, speechSeconds, regionCount: regions.length, wave };
}

function planCut(analysis, opts) {
  const o = Object.assign({ sensitivity: 9, pre: 0.08, post: 0.15, minSilence: 0.5, keepGap: 0.25 }, opts || {});
  const dur = analysis.info.duration || analysis.frames.length * (FRAME_MS / 1000);
  const thr = Math.max(-62, Math.min(-16, analysis.noiseFloor + o.sensitivity));
  const regions = speechRegions(analysis.frames, thr);
  if (!regions.length) throw new Error('مالقيتش كلام في الملف. جرّب تزوّد حساسية التحليل.');
  const pre = o.pre, post = o.post;
  const segs = [];
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    const s = Math.max(0, r.start - pre);
    const e = Math.min(dur, r.end + post);
    if (segs.length) {
      const prev = segs[segs.length - 1];
      const rawGap = r.start - regions[i - 1].end;
      if (rawGap < o.minSilence) { prev.e = Math.max(prev.e, e); continue; }
      const kept = (r.start - pre) - prev.e;
      if (o.keepGap > kept) prev.e = Math.min(prev.e + (o.keepGap - kept), Math.max(prev.e, r.start - 0.04));
    }
    if (e - s > 0.05) segs.push({ s, e });
  }
  const outDuration = segs.reduce((a, b) => a + (b.e - b.s), 0);
  return { segments: segs, outDuration, removed: Math.max(0, dur - outDuration), regionCount: regions.length, threshold: thr };
}

function breathGaps(analysis, thr) {
  const out = [];
  const regions = analysis.regions;
  for (let i = 1; i < regions.length; i++) {
    const gs = regions[i - 1].end;
    const ge = regions[i].start;
    const d = ge - gs;
    if (d < 0.12 || d > 0.9) continue;
    let sum = 0, count = 0;
    for (const f of analysis.frames) { if (f.t >= gs && f.t < ge) { sum += f.db; count++; } }
    if (!count) continue;
    const avg = sum / count;
    if (avg > analysis.noiseFloor + 3 && avg < thr) out.push({ start: gs, end: ge });
  }
  return out;
}

function writeWav16(file, pcmBuf, sr, ch) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(ch, 22);
  header.writeUInt32LE(sr, 24);
  header.writeUInt32LE(sr * ch * 2, 28);
  header.writeUInt16LE(ch * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, pcmBuf]));
}

async function attenuateBreaths(file, gaps, depthDb, channels) {
  const sr = 48000;
  const ch = channels === 1 ? 1 : 2;
  const { stdout } = await decodePcm(file, sr, ch);
  const data = toInt16(stdout);
  const n = data.length;
  if (!n) return null;
  const gain = new Float32Array(n).fill(1);
  const g = Math.pow(10, -Math.abs(depthDb) / 20);
  const ramp = Math.round(sr * 0.045);
  for (const r of gaps) {
    const s0 = Math.max(0, Math.round(r.start * sr));
    const e0 = Math.min(n, Math.round(r.end * sr));
    for (let i = s0; i < e0; i++) gain[i] = Math.min(gain[i], g);
    for (let k = 0; k < ramp; k++) {
      const w = k / ramp;
      const v = 1 + (g - 1) * w;
      const i1 = s0 - ramp + k; if (i1 >= 0 && i1 < n) gain[i1] = Math.min(gain[i1], v);
      const i2 = e0 + k; if (i2 >= 0 && i2 < n) gain[i2] = Math.min(gain[i2], v);
    }
  }
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    let v = Math.round(data[i] * gain[i]);
    if (v > 32767) v = 32767;
    if (v < -32768) v = -32768;
    out.writeInt16LE(v, i * 2);
  }
  const p = path.join(os.tmpdir(), 'shefo-breath-' + Date.now() + '.wav');
  writeWav16(p, out, sr, ch);
  return p;
}

function cleanChain(params, noiseFloor) {
  const chain = [];
  if (params.highpass !== false) chain.push('highpass=f=70');
  const nr = Number(params.denoise || 0);
  if (nr > 0) {
    const nf = Math.max(-80, Math.min(-20, Math.round(noiseFloor || -50)));
    chain.push('afftdn=nr=' + nr + ':nf=' + nf + ':tn=1');
  }
  if (params.normalize !== false) chain.push('loudnorm=I=-16:TP=-1.5:LRA=11');
  return chain.join(',');
}

function progressParser(total, onProgress, phase) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const m = /^out_time_ms=(\d+)/.exec(line.trim());
      if (m && total > 0) {
        const sec = parseInt(m[1], 10) / 1000000;
        const pct = Math.max(1, Math.min(99, Math.round((sec / total) * 100)));
        if (onProgress) onProgress({ phase: phase || 'render', pct });
      }
    }
  };
}

async function renderClean(job, onProgress) {
  const { input, output, params, analysis } = job;
  const chain = cleanChain(params, analysis ? analysis.noiseFloor : -50);
  let src = input;
  let temp = null;
  if (params.breaths && analysis.info.duration && analysis.info.duration > 1800) params = Object.assign({}, params, { breaths: false });
  if (params.breaths) {
    if (onProgress) onProgress({ phase: 'breaths', pct: 2 });
    const thr = Math.max(-62, Math.min(-16, analysis.noiseFloor + 9));
    const gaps = breathGaps(analysis, thr);
    if (gaps.length) temp = await attenuateBreaths(input, gaps, Number(params.breathDepthDb || 10), analysis.info.channels);
    if (temp) src = temp;
  }
  const args = ['-y', '-hide_banner', '-v', 'error', '-i', src];
  if (chain) args.push('-af', chain);
  args.push('-ar', '48000');
  if (/\.mp3$/i.test(output)) args.push('-c:a', 'libmp3lame', '-b:a', '192k');
  else args.push('-c:a', 'pcm_s24le');
  args.push('-progress', 'pipe:1', '-nostats', output);
  try {
    await run(FFMPEG(), args, { onStdout: progressParser(analysis.info.duration, onProgress, 'render') });
  } finally {
    if (temp) { try { fs.unlinkSync(temp); } catch (e) { /* ignore */ } }
  }
  if (onProgress) onProgress({ phase: 'done', pct: 100 });
  return output;
}

function buildCutScript(segments, hasVideo, chain, fpsVal) {
  const lines = [];
  const parts = [];
  segments.forEach((seg, i) => {
    const dur = seg.e - seg.s;
    if (hasVideo) lines.push(`[0:v]trim=start=${seg.s.toFixed(3)}:end=${seg.e.toFixed(3)},setpts=PTS-STARTPTS[v${i}];`);
    const fade = Math.min(0.012, dur / 4);
    lines.push(`[0:a]atrim=start=${seg.s.toFixed(3)}:end=${seg.e.toFixed(3)},asetpts=PTS-STARTPTS,` +
      `afade=t=in:st=0:d=${fade.toFixed(3)},afade=t=out:st=${(dur - fade).toFixed(3)}:d=${fade.toFixed(3)}[a${i}];`);
    parts.push(hasVideo ? `[v${i}][a${i}]` : `[a${i}]`);
  });
  const outs = hasVideo ? '[vcat][acat]' : '[acat]';
  lines.push(`${parts.join('')}concat=n=${segments.length}:v=${hasVideo ? 1 : 0}:a=1${outs};`);
  if (hasVideo) lines.push(`[vcat]null[vout];`);
  lines.push(chain ? `[acat]${chain}[aout]` : `[acat]anull[aout]`);
  return lines.join('\n');
}

async function renderCut(job, onProgress) {
  const { input, output, params, analysis } = job;
  const keepVideo = !!params.keepVideo && analysis.info.hasVideo;
  const plan = planCut(analysis, params);
  if (!plan.segments.length) throw new Error('مفيش حاجة تتقص');
  const chain = params.cleanFirst !== false ? cleanChain(params, analysis.noiseFloor) : '';
  const script = buildCutScript(plan.segments, keepVideo, chain, analysis.info.fps);
  const scriptPath = path.join(os.tmpdir(), 'shefo-cut-' + Date.now() + '.txt');
  fs.writeFileSync(scriptPath, script, 'utf8');
  const args = ['-y', '-hide_banner', '-v', 'error', '-i', input, '-filter_complex_script', scriptPath];
  if (keepVideo) {
    args.push('-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p');
    args.push('-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
  } else {
    args.push('-map', '[aout]', '-ar', '48000');
    if (/\.mp3$/i.test(output)) args.push('-c:a', 'libmp3lame', '-b:a', '192k');
    else args.push('-c:a', 'pcm_s24le');
  }
  args.push('-progress', 'pipe:1', '-nostats', output);
  try {
    await run(FFMPEG(), args, { onStdout: progressParser(plan.outDuration, onProgress, 'render') });
  } finally {
    try { fs.unlinkSync(scriptPath); } catch (e) { /* ignore */ }
  }
  if (onProgress) onProgress({ phase: 'done', pct: 100 });
  return output;
}

async function render(job, onProgress) {
  if (!job.analysis) throw new Error('مفيش تحليل للملف');
  if (job.mode === 'clean') return renderClean(job, onProgress);
  return renderCut(job, onProgress);
}

module.exports = { analyze, planCut, render, probe, version, breathGaps, cleanChain, speechRegions, frameLevels, percentile, writeWav16 };
