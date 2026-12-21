// Microphone and speaker. Clips are mono Float32Arrays at RATE.
import { RATE, clean } from './dsp.js';

// The untouched recording behind each cleaned clip. Only tuning mode reads it.
export const rawOf = new WeakMap();

let ctx = null; // for playing. Rebuilt after each recording, because iOS changes the audio route.
let playing = null;

const session = (type) => {
  // iPhone only: 'playback' uses the loud speaker and ignores the silent switch.
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {}
};

export function stop() {
  playing?.end();
}

// Plays a clip and resolves when it ends or is stopped. Call from a tap.
export function play(clip, onProgress = () => {}) {
  stop();
  session('playback');
  if (!ctx || ctx.state === 'closed') ctx = new (window.AudioContext || window.webkitAudioContext)();
  const c = ctx;
  const buf = c.createBuffer(1, clip.length, RATE);
  buf.copyToChannel(clip, 0);
  const src = c.createBufferSource();
  src.buffer = buf;
  src.connect(c.destination);
  return new Promise((resolve) => {
    let raf = 0, timer = 0, t0 = null, over = false;
    const end = () => {
      if (over) return;
      over = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      if (playing === me) playing = null;
      try { src.stop(); } catch {}
      onProgress(0);
      resolve();
    };
    const me = (playing = { end });
    const tick = () => {
      onProgress(Math.min(1, Math.max(0, (c.currentTime - t0) / buf.duration)));
      raf = requestAnimationFrame(tick);
    };
    const go = () => {
      if (over) return;
      t0 = c.currentTime + 0.06;
      src.onended = end;
      src.start(t0);
      tick();
      timer = setTimeout(end, buf.duration * 1000 + 1500); // in case a phone call swallows the ending
    };
    if (c.state === 'running') go();
    else {
      c.resume().then(go, end);
      setTimeout(() => t0 === null && end(), 3000);
    }
  });
}

export const micSupported = () => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

// Starts recording. `onLevel` gets the loudness (0 to 1) about 30 times a second.
// Returns { stop }, and stop() gives the cleaned clip, or null if nobody spoke.
export async function record(onLevel) {
  stop();
  if (ctx) { ctx.close().catch(() => {}); ctx = null; }
  session('play-and-record');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(stream, { ...(type && { mimeType: type }), audioBitsPerSecond: 128000 });
  const parts = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);

  const meter = new (window.AudioContext || window.webkitAudioContext)();
  meter.resume().catch(() => {});
  const an = meter.createAnalyser();
  an.fftSize = 1024;
  meter.createMediaStreamSource(stream).connect(an);
  const data = new Float32Array(an.fftSize);
  // Phones differ a lot in how loud their signal is, so the wave is scaled to the
  // loudest moment so far, over a 26 dB range.
  let top = -34;
  const timer = setInterval(() => {
    an.getFloatTimeDomainData(data);
    let mean = 0, s = 0;
    for (const v of data) mean += v / data.length;
    for (const v of data) s += (v - mean) ** 2;
    const db = 10 * Math.log10(s / data.length + 1e-10);
    top = Math.max(top, db);
    onLevel(Math.min(1, Math.max(0, (db - top + 26) / 26)));
  }, 33);

  await new Promise((ok, no) => { rec.onstart = ok; rec.onerror = no; rec.start(); setTimeout(ok, 1200); });

  let done = null;
  return {
    stop: () => (done ??= (async () => {
      clearInterval(timer);
      if (rec.state !== 'inactive') {
        const ended = new Promise((ok) => (rec.onstop = ok));
        rec.stop();
        await ended;
      }
      stream.getTracks().forEach((t) => t.stop());
      meter.close().catch(() => {});
      session('playback');
      if (!parts.length) return null;
      const bytes = await new Blob(parts, { type: rec.mimeType }).arrayBuffer();
      const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const buf = await new Offline(1, 1, RATE).decodeAudioData(bytes);
      const mono = Float32Array.from(buf.getChannelData(0));
      for (let c = 1; c < buf.numberOfChannels; c++) buf.getChannelData(c).forEach((v, i) => (mono[i] += v));
      const clip = clean(mono);
      if (clip) rawOf.set(clip, mono);
      return clip;
    })()),
  };
}
