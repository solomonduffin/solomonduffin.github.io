// Pure audio maths: no browser APIs, so it also runs in Node for testing.
// Every clip is a mono Float32Array at RATE samples per second.

import { EAR } from './ear.js';

export const RATE = 44100;
const LOW = 16000; // the scorer listens at 16 kHz
const HOP = 160; // 10 ms
const WIN = 400; // 25 ms
const FFT = 512;
const MELS = 26;
const CEPS = 13;

export function reverse(x) {
  return Float32Array.from(x).reverse();
}

// Loudness of each 10 ms slice.
function levels(x, rate = RATE) {
  const n = Math.round(rate / 100);
  const out = new Float32Array(Math.floor(x.length / n));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let j = i * n; j < (i + 1) * n; j++) s += x[j] * x[j];
    out[i] = Math.sqrt(s / n);
  }
  return out;
}

const percentile = (a, p) => Float32Array.from(a).sort()[Math.floor((a.length - 1) * p)] ?? 0;

const dB = (v) => 20 * Math.log10(v + 1e-7);

// Finds the speech in a take: [start, end) in 10 ms slices, or null.
// A phone take also holds the mic waking up (pure zeros), room noise, a breath,
// and the taps on the record button, and none of those are the phrase.
function findSpeech(x, rate) {
  const lev = Array.from(levels(x, rate), dB);
  const real = lev.filter((v) => v > -100); // leaves out the zeros while the mic wakes up
  if (real.length < 15) return null;
  const loud = percentile(real, 0.95);

  // The room: everything well below the voice. How loud is it, and how much does it wander?
  const lowest = percentile(real, 0.03);
  if (loud < -66 || loud - lowest < 10) return null; // silence, or steady noise with no voice in it
  const under = real.filter((v) => v < (lowest + loud) / 2);
  const room = percentile(under, 0.5);
  const wander = Math.max(2, percentile(under, 0.9) - room);
  const high = Math.min(loud - 8, Math.max(loud - 27, room + wander + 3));
  const low = Math.min(high - 2, Math.max(loud - 33, room + wander));

  // Stretches of sound. A gap under 60 ms doesn't end one.
  const runs = [];
  let from = -1, last = -1;
  for (let i = 0; i <= lev.length; i++) {
    if (i < lev.length && lev[i] > high) {
      if (from < 0) from = i;
      last = i;
    } else if (from >= 0 && (i === lev.length || i - last > 6)) {
      const part = lev.slice(from, last + 1);
      runs.push({ a: from, b: last + 1, len: part.length, top: Math.max(...part), sum: part.reduce((t, v) => t + 10 ** (v / 10), 0) });
      from = -1;
    }
  }
  if (!runs.length) return null;

  // Start at the strongest stretch and work outwards. The further away a stretch is,
  // the more it has to look like speech (long and loud) and not like a tap or a breath.
  const main = runs.reduce((m, r, i) => (r.sum > runs[m].sum ? i : m), 0);
  if (runs[main].len < 6) return null;
  const belongs = (r, gap) =>
    gap <= 12 ? r.len >= 2
    : gap <= 30 ? r.len >= 6 && r.top > loud - 18
    : gap <= 150 && r.len >= 12 && r.top > loud - 10;
  let i = main, j = main;
  while (i > 0 && belongs(runs[i - 1], runs[i].a - runs[i - 1].b)) i--;
  while (j < runs.length - 1 && belongs(runs[j + 1], runs[j + 1].a - runs[j].b)) j++;

  // Take in soft edges, such as the start of "sh" or a fading vowel.
  let a = runs[i].a, b = runs[j].b;
  for (let k = 0; k < 15 && a > 0 && lev[a - 1] > low; k++) a--;
  for (let k = 0; k < 15 && b < lev.length && lev[b] > low; k++) b++;
  return [Math.max(0, a - 2), Math.min(lev.length, b + 3)];
}

// Cuts everything around the speech, then evens out the volume.
// Returns null when there is no speech in the take.
export function clean(raw, rate = RATE) {
  const x = Float32Array.from(raw);
  // Remove rumble below about 90 Hz and any constant offset.
  const k = Math.exp((-2 * Math.PI * 90) / rate);
  for (let pass = 0; pass < 2; pass++) {
    let px = 0, py = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      py = k * (py + v - px);
      px = v;
      x[i] = py;
    }
  }
  const found = findSpeech(x, rate);
  if (!found) return null;
  const n = Math.round(rate / 100);
  const y = x.slice(found[0] * n, found[1] * n);
  if (y.length < rate * 0.12) return null;
  let peak = 0, sum = 0;
  for (const v of y) { peak = Math.max(peak, Math.abs(v)); sum += v * v; }
  const gain = Math.min(0.95 / peak, 0.16 / Math.sqrt(sum / y.length), 40);
  const fade = Math.round(rate * 0.012);
  for (let i = 0; i < y.length; i++) y[i] *= gain * Math.min(1, i / fade, (y.length - 1 - i) / fade);
  return y;
}

// Slows a clip down without lowering the pitch (overlapping slices, each
// lined up with the one before it).
export function slow(x, speed = 0.6, rate = RATE) {
  const win = Math.round(rate * 0.046) & ~1;
  const hop = win / 2;
  const seek = Math.round(rate * 0.011);
  const frames = Math.max(1, Math.floor((x.length / speed - win) / hop) + 1);
  const out = new Float32Array(frames * hop + win);
  const at = (i) => (i >= 0 && i < x.length ? x[i] : 0);
  let prev = 0;
  for (let f = 0; f < frames; f++) {
    const ideal = Math.round(f * hop * speed);
    let best = ideal;
    if (f) {
      let top = -Infinity;
      for (let d = -seek; d <= seek; d += 3) {
        let dot = 0, e = 1e-6;
        for (let j = 0; j < hop; j += 5) {
          const v = at(ideal + d + j);
          dot += v * at(prev + hop + j);
          e += v * v;
        }
        const s = dot / Math.sqrt(e);
        if (s > top) { top = s; best = ideal + d; }
      }
    }
    for (let j = 0; j < win; j++) out[f * hop + j] += at(best + j) * (0.5 - 0.5 * Math.cos((2 * Math.PI * j) / win));
    prev = best;
  }
  return out;
}

// Heights (0 to 1) of n bars for drawing the clip.
export function bars(x, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * x.length) / n), b = Math.floor(((i + 1) * x.length) / n);
    let s = 0;
    for (let j = a; j < b; j++) s += x[j] * x[j];
    out.push(Math.sqrt(s / Math.max(1, b - a)));
  }
  const top = Math.max(...out, 1e-6);
  return out.map((v) => Math.pow(v / top, 0.7));
}

// ---------- Scoring ----------

function resample(x, from, to) {
  const ratio = from / to, half = 12, n = Math.floor(x.length / ratio), out = new Float32Array(n);
  const cut = Math.min(1, to / from) * 0.92;
  const reach = Math.ceil(half * Math.max(1, ratio));
  for (let i = 0; i < n; i++) {
    const c = i * ratio, a = Math.ceil(c - reach), b = Math.floor(c + reach);
    let s = 0, w = 0;
    for (let j = a; j <= b; j++) {
      const t = c - j, p = Math.PI * t * cut;
      const h = (p ? Math.sin(p) / p : 1) * (0.5 + 0.5 * Math.cos((Math.PI * t) / (reach + 1)));
      w += h;
      if (j >= 0 && j < x.length) s += h * x[j];
    }
    out[i] = s / w;
  }
  return out;
}

const mel = (f) => 2595 * Math.log10(1 + f / 700);
const unmel = (m) => 700 * (10 ** (m / 2595) - 1);
const HAMMING = Float64Array.from({ length: WIN }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
// `warp` shifts the filters up or down to allow for a longer or shorter vocal tract.
const filters = (warp) => {
  const lo = mel(100), hi = mel(6600);
  const p = Array.from({ length: MELS + 2 }, (_, i) => (unmel(lo + ((hi - lo) * i) / (MELS + 1)) * warp * FFT) / LOW);
  return Array.from({ length: MELS }, (_, m) => {
    const w = [];
    for (let k = Math.ceil(p[m]); k <= Math.floor(p[m + 2]); k++)
      w.push([k, k < p[m + 1] ? (k - p[m]) / (p[m + 1] - p[m]) : (p[m + 2] - k) / (p[m + 2] - p[m + 1])]);
    return w;
  });
};
const WARPS = [1, 0.86, 0.93, 1.08, 1.16].map(filters);

function power(frame) {
  const n = FFT, re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    re[j] = frame[i] ?? 0;
    let m = n >> 1;
    while (m && j & m) { j ^= m; m >>= 1; }
    j |= m;
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let k = 0; k < len / 2; k++) {
      const c = Math.cos(ang * k), s = Math.sin(ang * k);
      for (let i = k; i < n; i += len) {
        const o = i + len / 2;
        const r = re[o] * c - im[o] * s, q = re[o] * s + im[o] * c;
        re[o] = re[i] - r; im[o] = im[i] - q;
        re[i] += r; im[i] += q;
      }
    }
  }
  return Float64Array.from({ length: n / 2 + 1 }, (_, i) => re[i] * re[i] + im[i] * im[i]);
}

// The "shape of the sound" every 10 ms: spectrum shape, loudness, and how both change.
function spectra(clip, rate) {
  const x = resample(clip, rate, LOW);
  const n = Math.max(1, Math.floor((x.length - WIN) / HOP) + 1);
  const rows = [];
  for (let f = 0; f < n; f++) {
    const fr = new Float64Array(WIN);
    for (let i = 0; i < WIN; i++) {
      const j = f * HOP + i;
      // A symmetric emphasis filter, so a clip and its reverse are treated alike.
      fr[i] = ((x[j] ?? 0) - 0.48 * ((x[j - 1] ?? 0) + (x[j + 1] ?? 0))) * HAMMING[i];
    }
    rows.push(power(fr));
  }
  return rows;
}

// Leaves out pauses, keeping 30 ms of each so that stops such as "p" still count.
// A longer or shorter breath between words then costs nothing on the sound score.
function skipPauses(spec) {
  const lev = spec.map((p) => { let s = 0; for (let k = 4; k < 220; k++) s += p[k]; return 10 * Math.log10(s + 1e-12); });
  const loud = percentile(lev, 0.95), lowest = percentile(lev, 0.03);
  const gate = Math.max(loud - 30, Math.min(lowest + 5, loud - 16));
  let quiet = 0;
  const kept = spec.filter((_, i) => (quiet = lev[i] < gate ? quiet + 1 : 0) <= 3);
  return kept.length >= 8 ? kept : spec;
}

function features(spec, warp = 0) {
  const n = spec.length;
  const rows = spec.map((p) => WARPS[warp].map((w) => w.reduce((s, [k, v]) => s + v * p[k], 0)));
  // A noise floor 45 dB under the loudest band, so silence counts as one flat sound.
  let top = 0;
  for (const r of rows) for (const v of r) top = Math.max(top, v);
  const eps = top * 10 ** -4.5 + 1e-12;
  const cep = rows.map((r) => {
    const l = r.map((v) => Math.log(v + eps));
    return Array.from({ length: CEPS }, (_, c) => {
      let s = 0;
      for (let m = 0; m < MELS; m++) s += l[m] * Math.cos((Math.PI * c * (m + 0.5)) / MELS);
      const lift = c ? 1 + 5 * Math.sin((Math.PI * c) / 22) : 0.25;
      return (s * lift) / MELS;
    });
  });
  for (let c = 0; c < CEPS; c++) {
    let m = 0;
    for (const r of cep) m += r[c];
    m /= n;
    for (const r of cep) r[c] -= m;
  }
  // Two views of each moment, side by side: what the trained filter hears, and a
  // little of the plain sound and how it is changing.
  const g = (i) => cep[Math.max(0, Math.min(n - 1, i))];
  return cep.map((_, i) => {
    const near = [...g(i - 3), ...g(i), ...g(i + 3)];
    const out = EAR.map((row) => row.reduce((s, w, q) => s + w * near[q], 0));
    for (let c = 0; c < CEPS; c++) {
      out.push(0.6 * g(i)[c]);
      out.push(0.19 * (g(i + 1)[c] - g(i - 1)[c] + 2 * (g(i + 2)[c] - g(i - 2)[c])));
    }
    return Float32Array.from(out);
  });
}

// Lines the two clips up, letting either one run ahead a little, and returns
// the average difference and how much stretching it took. Up to a quarter of
// either clip can be skipped at each end, at `skip` per slice, so a leftover
// noise at the edge doesn't get matched against the word.
function align(A, B, skip) {
  const n = A.length, m = B.length;
  const band = Math.max(12, 0.22 * Math.max(n, m));
  const D = new Float64Array(n * m).fill(Infinity), L = new Float64Array(n * m), W = new Float64Array(n * m);
  for (let i = 0; i < n; i++) {
    const mid = (i * m) / n;
    for (let j = Math.max(0, Math.floor(mid - band)); j < Math.min(m, Math.ceil(mid + band) + 1); j++) {
      const a = A[i], b = B[j];
      let d = 0;
      for (let c = 0; c < a.length; c++) d += (a[c] - b[c]) ** 2;
      d = Math.sqrt(d);
      let best = Infinity, k = -1, off = 0;
      const t = i * m + j;
      if (i && j && D[t - m - 1] < best) { best = D[t - m - 1]; k = t - m - 1; }
      if (i && D[t - m] + 0.35 < best) { best = D[t - m] + 0.35; k = t - m; off = 1; }
      if (j && D[t - 1] + 0.35 < best) { best = D[t - 1] + 0.35; k = t - 1; off = 1; }
      if ((!i && j <= m / 4) || (!j && i <= n / 4)) {
        const cut = (i + j) * skip;
        if (cut <= best) { D[t] = cut + d; L[t] = i + j + 1; W[t] = 0; continue; }
      }
      if (k < 0) continue;
      D[t] = best + d; L[t] = L[k] + 1; W[t] = W[k] + off;
    }
  }
  let cost = Infinity, warp = 0;
  const finish = (t, left) => {
    const c = (D[t] + left * skip) / (L[t] + left);
    if (c < cost) { cost = c; warp = W[t] / L[t]; }
  };
  for (let i = Math.ceil(n * 0.75) - 1; i < n; i++) finish(i * m + m - 1, n - 1 - i);
  for (let j = Math.ceil(m * 0.75) - 1; j < m; j++) finish((n - 1) * m + j, m - 1 - j);
  return { cost, warp };
}

// The average difference between any moment of A and any moment of B: what a
// cost would be with no match at all. Costs are judged against this, so a
// noisy room or a different mic shifts both and cancels out.
function chance(A, B) {
  let s = 0, k = 0;
  for (let i = 0; i < A.length; i += 2)
    for (let j = 0; j < B.length; j += 2) {
      let d = 0;
      for (let c = 0; c < A[i].length; c++) d += (A[i][c] - B[j][c]) ** 2;
      s += Math.sqrt(d);
      k++;
    }
  return s / k;
}

const SKIP = 0.75;

export function measure(original, attempt, rate = RATE) {
  const A = features(skipPauses(spectra(original, rate))), spec = skipPauses(spectra(attempt, rate));
  const against = (F) => {
    const c = chance(A, F), m = align(A, F, c * SKIP);
    return { ...m, cost: m.cost / c };
  };
  let best = null;
  WARPS.forEach((_, w) => {
    const m = against(features(spec, w));
    if (w) m.cost += 0.012; // only shift when it clearly helps
    if (!best || m.cost < best.cost) best = m;
  });
  return {
    cost: best.cost,
    warp: best.warp,
    forwards: against(features(spec.slice().reverse())).cost,
    ratio: attempt.length / original.length,
  };
}

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

// Cost to points. Generous on purpose: nobody copies backwards speech exactly, so a
// recognisable try should land around 70 to 80. Checked on real recordings of 76 people with
// uneven loudness and room noise added. To make the game harder, lower the middle numbers.
const CURVE = [[0.17, 100], [0.24, 97], [0.34, 94], [0.42, 88], [0.5, 83], [0.58, 76], [0.67, 64], [0.72, 45], [0.77, 24], [0.82, 12], [0.88, 4], [0.95, 0]];
function points(cost) {
  if (cost <= CURVE[0][0]) return 100;
  for (let i = 1; i < CURVE.length; i++) {
    const [x1, y1] = CURVE[i], [x0, y0] = CURVE[i - 1];
    if (cost < x1) return y0 + ((y1 - y0) * (cost - x0)) / (x1 - x0);
  }
  return 0;
}

// `total`, `sound` (how alike the noises are) and `timing` (how alike the pace
// is) run from 0 to 100. Set `otherVoice` when a different person made the
// original: two voices never match as closely as one voice matches itself.
export function score(original, attempt, { rate = RATE, otherVoice = false } = {}) {
  const m = measure(original, attempt, rate);
  const sound = points(m.cost - (otherVoice ? 0.03 : 0));
  const timing = 100 * clamp(1.12 - Math.abs(Math.log(m.ratio)) / Math.log(2.4)) * clamp(1.4 - m.warp);
  const forwards = m.forwards < 0.6 && m.forwards < m.cost * 0.8;
  const total = Math.round(sound * (0.85 + 0.0015 * timing));
  return {
    total: forwards ? Math.min(20, total) : total,
    sound: Math.round(sound),
    timing: Math.round(timing),
    forwards,
    raw: m,
  };
}
