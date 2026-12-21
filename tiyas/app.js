import { RATE, reverse, slow, bars, score } from './dsp.js';
import { play, stop, record, micSupported, rawOf } from './audio.js';
import { wav, zip } from './zip.js';
import { PHRASES } from './phrases.js';

const app = document.getElementById('app');
const $ = (s, el = app) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Saved choices (this phone only) ----------
const saved = (() => { try { return JSON.parse(localStorage.tiyas) ?? {}; } catch { return {}; } })();
const S = { level: 'easy', listens: 'many', slow: 'off', tries: 'one', mode: 'copy', rounds: 1, players: ['Player 1', 'Player 2', 'Player 3'], seen: [], best: {}, ...saved };
const save = () => { try { localStorage.tiyas = JSON.stringify(S); } catch {} };

// Tuning mode: open the page with #tune at the end of the address. After each try you say what
// it should have scored, and can save the recordings to improve the scoring.
if (location.hash === '#tune') { S.tune = true; save(); }
const rounds = []; // the latest tries, in memory only

// A phrase that hasn't come up lately.
function nextPhrase() {
  const list = PHRASES[S.level];
  if (!list) return null; // "Mine": the player makes one up
  let left = list.filter((p) => !S.seen.includes(p));
  if (!left.length) { S.seen = S.seen.filter((p) => !list.includes(p)); left = list; }
  const p = left[Math.floor(Math.random() * left.length)];
  S.seen.push(p);
  save();
  return p;
}

// ---------- Screens ----------
const ICON = {
  mic: '<svg viewBox="0 0 24 24"><rect class="f" x="8.5" y="2.5" width="7" height="12" rx="3.5"/><path d="M5 11.5a7 7 0 0 0 14 0M12 18.5V22"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect class="f" x="5" y="5" width="14" height="14" rx="3"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path class="f" d="M7 4.2v15.6a1 1 0 0 0 1.5.8l12.2-7.8a1 1 0 0 0 0-1.6L8.500 3.400A1 1 0 0 0 7 4.200z"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path class="f" d="M17 4.200v15.600a1 1 0 0 1-1.500.800L3.300 12.800a1 1 0 0 1 0-1.600l12.200-7.800a1 1 0 0 1 1.500.800z"/></svg>',
  slow: '<span class="half-speed">0.6x</span>',
  x: '<svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5L5 19"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  minus: '<svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
};
const QUIT = Symbol('quit');
let where = ''; // the line at the top, such as "Round 2 of 3"
let inGroup = false;
let onTap = null, onQuit = null;
let early = null; // a button tapped while a clip was still playing

function show(dir, stage, foot = '', cls = '') {
  early = null;
  document.body.className = cls;
  document.body.dataset.dir = dir;
  document.querySelector('meta[name=theme-color]').content = dir === 'fwd' ? '#FF8A3D' : '#0070BA';
  app.innerHTML = `<header class="top"><button class="x" data-quit aria-label="Quit to the start screen">${ICON.x}</button><span class="right">${esc(where)}</span></header>
    <section class="stage">${stage}</section><footer class="foot">${foot}</footer>`;
  // Shrink a phrase until its longest word fits on one line.
  app.querySelectorAll('.phrase').forEach((el) => {
    let px = parseFloat(getComputedStyle(el).fontSize);
    while (el.scrollWidth > el.clientWidth && px > 20) el.style.fontSize = `${(px -= 2)}px`;
  });
  scrollTo(0, 0);
}

// Waits for a tap on something with data-do, and gives its name.
const tap = () => new Promise((ok, no) => {
  onQuit = () => no(QUIT);
  if (early) { ok(early); early = null; } else onTap = ok;
});

app.addEventListener('click', async (e) => {
  if (e.target.closest('[data-quit]')) {
    if (inGroup) {
      const d = document.getElementById('quit');
      d.returnValue = '';
      d.showModal();
      await new Promise((r) => d.addEventListener('close', r, { once: true }));
      if (d.returnValue !== 'end') return;
    }
    stop();
    live?.stop().catch(() => {});
    live = null;
    return onQuit?.();
  }
  const b = e.target.closest('[data-do]');
  if (!b || b.disabled) return;
  if (onTap) { const f = onTap; onTap = null; f(b.dataset.do); }
  else { early = b.dataset.do; stop(); }
});

const round = (act, icon, label, cls = '') => `<button class="round ${cls}" data-do="${act}"><i>${ICON[icon]}</i>${label}</button>`;
const phraseHtml = (p, mirrored) =>
  `<p class="phrase ${p.length > 26 ? 'long' : ''} ${mirrored ? 'mirror' : ''}" style="--len:${p.length}">${esc(p)}</p>`;

// Draws bars. `done` (0 to 1) fills in the part already played.
function wave(cv, data, done = 1, color) {
  if (!cv?.isConnected) return;
  const w = cv.clientWidth, h = cv.clientHeight, r = Math.min(3, devicePixelRatio || 1);
  if (cv.width !== Math.round(w * r)) { cv.width = Math.round(w * r); cv.height = Math.round(h * r); }
  const g = cv.getContext('2d');
  g.setTransform(r, 0, 0, r, 0, 0);
  g.clearRect(0, 0, w, h);
  g.fillStyle = color ?? getComputedStyle(cv).color;
  const step = w / data.length, bw = Math.max(1.5, step * 0.62);
  data.forEach((v, i) => {
    g.globalAlpha = (i + 0.5) / data.length <= done ? 1 : 0.32;
    const bh = Math.max(bw, v * h);
    g.beginPath();
    g.roundRect(i * step + (step - bw) / 2, (h - bh) / 2, bw, bh, bw / 2);
    g.fill();
  });
}

const seconds = (clip) => clip.length / RATE;
const barCount = (clip) => Math.round(Math.min(56, Math.max(24, seconds(clip) * 22)));

// ---------- Recording ----------
let live = null;

function micHelp(err) {
  if (!micSupported()) return 'This browser can’t record. Open this page in Safari or Chrome.';
  if (err?.name === 'NotAllowedError') return 'The microphone is blocked. On iPhone, open Settings, then Apps, Safari, Microphone, and choose Ask or Allow. Then reload this page.';
  if (err?.name === 'NotFoundError') return 'No microphone was found.';
  return 'The microphone didn’t start. Close other apps that are using it, then try again.';
}

// Shows a live wave until the player taps stop, or time runs out. Gives { clip } or { warn }.
async function capture({ dir, head, max }) {
  show(dir, `${head}<canvas class="wave tall" aria-hidden="true"></canvas>`, `<div class="rounds"><button class="round" data-do="stop" disabled><i>${ICON.stop}</i><span aria-live="polite">Starting mic</span></button></div>`);
  const cv = $('canvas'), btn = $('.round'), hist = Array(44).fill(0);
  wave(cv, hist);
  try {
    if (!micSupported()) throw new Error();
    const taps = tap();
    taps.catch(() => {});
    live = await record((v) => {
      hist.push(v); hist.shift();
      wave(cv, hist);
      btn.style.setProperty('--lvl', v.toFixed(2));
    });
    btn.disabled = false;
    $('span', btn).textContent = 'Tap to stop';
    let t;
    const away = new Promise((r) => document.addEventListener('visibilitychange', () => document.hidden && r(), { once: true }));
    await Promise.race([taps, away, new Promise((r) => (t = setTimeout(r, max * 1000)))]).finally(() => clearTimeout(t));
    btn.disabled = true;
    $('span', btn).textContent = 'One moment';
    const clip = await live.stop();
    return clip ? { clip } : { warn: 'I didn’t catch that. Try again, a little louder and closer to the phone.' };
  } catch (e) {
    live?.stop().catch(() => {}); // also when the player quits while the mic is starting
    if (e === QUIT) throw e;
    return { warn: micHelp(e) };
  } finally { live = null; }
}

const warnHtml = (w) => (w ? `<p class="note warn" role="alert">${w}</p>` : '');

// Step 1: say the phrase, as many times as it takes. Gives { clip, phrase }.
async function sayIt({ note = '', phrase = nextPhrase() } = {}) {
  let warn = '', again = false;
  for (;;) {
    const head = phrase ? phraseHtml(phrase) : '<p class="phrase" style="--len:18">Say anything</p>';
    if (!again) {
      const small = note || (phrase ? 'Say it normally. You can redo this part.' : 'A word, a name, a whole sentence. Up to 8 seconds.');
      show('fwd', `${head}<p class="note">${small}</p>${warnHtml(warn)}`,
        `<div class="rounds">${round('rec', 'mic', 'Record')}</div>${phrase ? '<button class="link" data-do="swap">Different phrase</button>' : ''}`);
      if ((await tap()) === 'swap') { phrase = nextPhrase(); warn = ''; continue; }
    }
    again = false;
    const r = await capture({ dir: 'fwd', head, max: 8 });
    if (!r.clip) { warn = r.warn; continue; }
    warn = '';
    if (await checkIt(r.clip, head)) return { clip: r.clip, phrase };
    again = true; // straight back to recording
  }
}

// Lets the player hear the original before it counts. Gives true to use it, false to record again.
async function checkIt(clip, head) {
  const data = bars(clip, barCount(clip));
  show('fwd', `${head}<canvas class="wave" aria-hidden="true"></canvas><p class="note">Happy with it? Everything is scored against this.</p>`,
    `<div class="rounds">${round('hear', 'play', 'Listen', 'ghost')}${round('redo', 'mic', 'Record again', 'ghost')}</div><button class="btn solid" data-do="keep">Use this one</button>`);
  const cv = $('canvas');
  wave(cv, data);
  for (;;) {
    const act = await tap();
    if (act !== 'hear') return act === 'keep';
    await quittable(play(clip, (p) => wave(cv, data, p || 1)));
  }
}

// Step 2: hear it backwards, then copy it. The first try that has a voice in it counts.
// Gives the try, already flipped to run forwards, or null to go back and redo the original.
async function copyIt({ heard, phrase, title, canRedo = false }) {
  const shot = inGroup && S.tries === 'one' ? ' You get one try.' : '';
  const one = S.listens === 'one';
  const slowed = S.slow === 'on' ? slow(heard) : null;
  const data = bars(heard, barCount(heard));
  const head = phrase ? phraseHtml(phrase, true) : `<p class="big">${esc(title ?? 'Copy the backwards sounds')}</p>`;
  let count = 0, warn = '';
  for (;;) {
    const can = !one || !count;
    const line = !count
      ? one ? 'You get one listen. Make it count.' : 'Listen as often as you like, then copy what you hear.'
      : one ? `That was your listen. Now copy it.${shot}` : `Copy the sounds, not the word.${shot}`;
    show('back', `${head}<canvas class="wave" aria-hidden="true"></canvas><p class="note">${line}</p>${warnHtml(warn)}`,
      `<div class="rounds">${can ? round('play', 'back', count ? 'Again' : 'Play backwards', count ? 'ghost' : '') : ''}${can && slowed ? round('slow', 'slow', 'Slow-mo', 'ghost') : ''}${count ? round('rec', 'mic', 'Record my try') : ''}</div>${canRedo ? '<button class="link" data-do="original">Redo the original</button>' : ''}`);
    const cv = $('canvas');
    wave(cv, data);
    const act = await tap();
    if (act === 'original') return null;
    if (act === 'rec') {
      const r = await capture({ dir: 'back', head, max: Math.max(4, seconds(heard) * 2 + 2) });
      if (r.clip) {
        const flipped = reverse(r.clip);
        rawOf.set(flipped, rawOf.get(r.clip));
        return flipped;
      }
      warn = r.warn;
      continue;
    }
    warn = '';
    app.querySelectorAll('[data-do]').forEach((b) => (b.disabled = true));
    await quittable(play(act === 'slow' ? slowed : heard, (p) => wave(cv, data, p || (cv.isConnected ? 0 : 1))));
    count++;
  }
}

// A group try where the score comes later. With retries on, the player can hear it and go again.
// `secret` plays it the way it was spoken, since flipping it would give the phrase away.
async function handIn({ secret = false, ...o }) {
  for (;;) {
    const flipped = await copyIt(o);
    if (S.tries === 'one') return flipped;
    const clip = secret ? reverse(flipped) : flipped, data = bars(clip, barCount(clip));
    show(secret ? 'back' : 'fwd', `<p class="big">${secret ? 'Your try' : 'Your try, flipped'}</p><canvas class="wave tall" aria-hidden="true"></canvas><p class="note">${secret ? 'Played the way you said it, so the phrase stays secret.' : 'Keep it, or have another go.'}</p>`,
      `<div class="rounds">${round('hear', secret ? 'back' : 'play', 'Listen', 'ghost')}${round('again', 'mic', 'Try again', 'ghost')}</div><button class="btn solid" data-do="keep">Use this one</button>`);
    const cv = $('canvas');
    wave(cv, data);
    let act;
    while ((act = await tap()) === 'hear') await quittable(play(clip, (p) => wave(cv, data, p || 1)));
    if (act === 'keep') return flipped;
  }
}

// Lets the quit button work while a sound plays.
const quittable = (job) => new Promise((ok, no) => { onQuit = () => no(QUIT); job.then(ok, no); });

const verdict = (r) =>
  r.forwards ? 'You said it forwards. Sneaky.'
  : r.total >= 94 ? 'Are you a cassette tape?'
  : r.total >= 82 ? 'Eerily good.'
  : r.total >= 65 ? 'Nearly human.'
  : r.total >= 40 ? 'A ghost with a cold.'
  : r.total >= 20 ? 'Fluent in something. Not this.'
  : 'That was a new language.';

const clipRow = (id, name, extra = '') =>
  `<li><button class="clip" data-do="${id}"><span class="p">${ICON.play}</span><span><b>${esc(name)}</b><canvas aria-hidden="true"></canvas></span><span class="s">${extra}</span></button></li>`;

async function playRow(id, clip, data) {
  const cv = $(`[data-do="${id}"] canvas`);
  await quittable(play(clip, (p) => wave(cv, data, p || 1)));
}

// Step 3: flip the try, hear it, see the score. Gives the button that was tapped.
async function reveal({ original, flipped, phrase, buttons, note = () => '' }) {
  const r = score(original, flipped);
  const entry = { phrase: phrase ?? '(own phrase)', score: r, rating: null, original: rawOf.get(original), attempt: rawOf.get(flipped) };
  if (S.tune) { rounds.push(entry); if (rounds.length > 12) rounds.shift(); }
  const data = bars(flipped, barCount(flipped)), first = bars(original, barCount(original));
  show('back', '<p class="big">Now flip it</p><canvas class="wave tall" aria-hidden="true"></canvas><p class="note">Your try, played backwards. It should sound like the real thing.</p>',
    `<div class="rounds">${round('flip', 'play', 'Flip and play')}</div>`);
  wave($('canvas'), data.slice().reverse());
  await tap();
  show('fwd', `${phrase ? phraseHtml(phrase) : '<p class="big">Your flip</p>'}<canvas class="wave tall" aria-hidden="true"></canvas>`);
  const cv = $('canvas');
  await quittable(sleep(250).then(() => play(flipped, (p) => wave(cv, data, p))));
  await quittable(sleep(300));
  const best = Math.max(S.best[S.level] ?? 0, r.total);
  const record = !inGroup && r.total > (S.best[S.level] ?? 0);
  if (!inGroup) { S.best[S.level] = best; save(); }
  show('fwd', `<div><p class="num" aria-label="Score ${r.total} out of 100">0</p></div><p class="big">${verdict(r)}</p>
    <div class="meters"><div class="meter"><p><span>Sound</span><span>${r.sound}</span></p><i style="--w:${r.sound}%"></i></div><div class="meter"><p><span>Timing</span><span>${r.timing}</span></p><i style="--w:${r.timing}%"></i></div></div>
    <ul class="clips">${clipRow('a', phrase ? `Original: ${phrase}` : 'Original')}${clipRow('b', 'Your flip')}</ul>
    ${inGroup ? `<p class="note">${note(r.total)}</p>` : `<p class="note">${record ? 'New best on this level.' : `Your best on this level: ${best}`}</p>`}
    ${S.tune ? tuneHtml() : ''}`, buttons);
  $('#rate')?.addEventListener('input', (e) => { entry.rating = +e.target.value; $('#rate-out').textContent = e.target.value; });
  wave($('[data-do=a] canvas'), first);
  wave($('[data-do=b] canvas'), data);
  countUp($('.num'), r.total);
  for (;;) {
    const act = await tap();
    if (act === 'a') await playRow('a', original, first);
    else if (act === 'b') await playRow('b', flipped, data);
    else if (act === 'save') await saveRounds();
    else return { act, r };
  }
}

const tuneHtml = () => `<div class="tune"><label for="rate">What would you give it?<output id="rate-out">?</output></label><input id="rate" type="range" min="0" max="100" step="5" value="50">
  <button class="btn line" data-do="save">Save ${rounds.length === 1 ? 'this try' : `last ${rounds.length} tries`}</button><p class="note" id="save-note" role="status">Makes one file with your voice recordings, scores and ratings.</p></div>`;

async function saveRounds() {
  const files = [], info = [];
  rounds.forEach((t, i) => {
    const n = String(i + 1).padStart(2, '0');
    if (t.original) files.push([`${n}-original.wav`, wav(t.original, RATE)]);
    if (t.attempt) files.push([`${n}-try.wav`, wav(t.attempt, RATE)]);
    info.push({ n, phrase: t.phrase, rating: t.rating, score: t.score });
  });
  files.push(['info.json', JSON.stringify({ browser: navigator.userAgent, rounds: info }, null, 1)]);
  const file = new File([zip(files)], 'tiyas-clips.zip', { type: 'application/zip' });
  const note = $('#save-note');
  try {
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else {
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
    note.textContent = 'Done. Each save holds your latest 12 tries.';
  } catch (e) {
    note.textContent = e.name === 'AbortError' ? 'Not saved.' : 'Saving didn’t work. Try once more.';
  }
}

function countUp(el, to) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return void (el.textContent = to);
  const t0 = performance.now();
  const f = (t) => {
    const p = Math.min(1, Math.max(0, (t - t0) / 900));
    el.textContent = Math.round(to * (1 - (1 - p) ** 3));
    if (p < 1 && el.isConnected) requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
}

// ---------- Solo ----------
async function solo() {
  inGroup = false;
  where = { easy: 'Easy', medium: 'Medium', hard: 'Hard', mine: 'Free play' }[S.level];
  const buttons = (phrase) => `<button class="btn solid" data-do="next">Next phrase</button>
    <div class="picks small"><button class="btn line" data-do="again">Try this one again</button><button class="btn line" data-do="same">${phrase ? 'Same phrase, new' : 'Make a new'} recording</button></div>`;
  let t = await sayAndCopy();
  for (;;) {
    const { act } = await reveal({ ...t, buttons: buttons(t.phrase) });
    t = await sayAndCopy(act === 'again' ? t : act === 'same' ? { phrase: t.phrase } : {});
  }
}

// Steps 1 and 2 for one player. Give it an `original` to copy that same clip again.
// Otherwise the player can go back and redo the original until the try is recorded.
async function sayAndCopy({ phrase, original } = {}) {
  for (;;) {
    const t = original ? { clip: original, phrase } : await sayIt({ phrase });
    const flipped = await copyIt({ heard: reverse(t.clip), phrase: t.phrase, canRedo: !original });
    if (flipped) return { original: t.clip, flipped, phrase: t.phrase };
    phrase = t.phrase;
  }
}

// ---------- Group games ----------
const MODES = {
  copy: { name: 'Same clip', about: 'One player records. Everyone else copies that clip. Closest match wins.', turns: (n, r) => r * n * (n - 1), unit: 'Everyone leads once per round.' },
  own: { name: 'Own phrase', about: 'Everyone gets their own phrase. Highest total wins.', turns: (n, r) => r * n, unit: 'Everyone plays once per round.' },
  guess: { name: 'Guess the phrase', about: 'Hear only the backwards clip. First to guess it scores.', turns: (n, r) => r * n, unit: 'Everyone records once per round.' },
  phone: { name: 'Reverse telephone', about: 'Each player copies the player before. One team, one score.', turns: (n, r) => r * n, unit: 'One chain per round.' },
};

async function setup() {
  where = 'Play with friends';
  inGroup = false;
  for (;;) {
    const n = S.players.length, m = MODES[S.mode];
    const y = scrollY;
    show('fwd', `
      <fieldset><legend>Players</legend><div class="names">${S.players.map((p, i) => `<div><input data-i="${i}" value="${esc(p)}" maxlength="14" aria-label="Name of player ${i + 1}" autocomplete="off" enterkeyhint="done">${n > 2 ? `<button data-do="del${i}" aria-label="Remove ${esc(p)}">${ICON.x}</button>` : ''}</div>`).join('')}</div>
        ${n < 8 ? '<button class="link" data-do="add">Add player</button>' : ''}</fieldset>
      <fieldset><legend>Game</legend><div class="modes">${Object.entries(MODES).map(([k, v]) => `<label><input type="radio" name="mode" value="${k}" ${k === S.mode ? 'checked' : ''}><div><b>${v.name}</b>${v.about}</div></label>`).join('')}</div></fieldset>
      ${S.mode === 'guess' ? '' : `<fieldset><legend>Backwards tries</legend>${seg('tries', [['one', 'One shot'], ['many', 'Retries allowed']])}</fieldset>`}
      <div class="step"><span><b>Rounds</b><br>${m.unit}</span><div><button data-do="less" aria-label="Fewer rounds" ${S.rounds < 2 ? 'disabled' : ''}>${ICON.minus}</button><output>${S.rounds}</output><button data-do="more" aria-label="More rounds" ${S.rounds > 4 ? 'disabled' : ''}>${ICON.plus}</button></div></div>`,
      `<button class="btn solid" data-do="start">Start, ${m.turns(n, S.rounds)} turns</button>`, 'setup');
    scrollTo(0, y);
    $('.names').addEventListener('input', (e) => { S.players[e.target.dataset.i] = e.target.value; save(); });
    $('.stage').addEventListener('change', (e) => { if (e.target.name === 'tries') { S.tries = e.target.value; save(); } });
    $('.modes').addEventListener('change', (e) => { S.mode = e.target.value; const f = onTap; onTap = null; f?.('redraw'); });
    const act = await tap();
    if (act === 'add') { let k = n + 1; while (S.players.includes(`Player ${k}`)) k++; S.players.push(`Player ${k}`); }
    else if (act.startsWith('del')) S.players.splice(+act.slice(3), 1);
    else if (act === 'more') S.rounds++;
    else if (act === 'less') S.rounds--;
    S.players = S.players.map((p, i) => (act === 'start' ? p.trim() || `Player ${i + 1}` : p));
    save();
    if (act === 'start') return group();
  }
}

async function pass(name, note, button = `I’m ${name}`) {
  show('fwd', `<div class="to"><p class="note">Pass the phone to</p>${phraseHtml(name)}</div><p class="note">${note}</p>`, `<button class="btn solid" data-do="go">${esc(button)}</button>`);
  await tap();
}

// A list of clips to play in turn. A score appears once its clip has been heard.
async function gallery({ title, note, original, rows, button }) {
  const all = [{ name: original.name, clip: original.clip }, ...rows].map((r) => ({ ...r, data: bars(r.clip, barCount(r.clip)) }));
  const heard = new Set();
  show('fwd', `<div>${title}</div><p class="note">${note}</p><ul class="clips">${all.map((r, i) => clipRow(`r${i}`, r.name, i ? '?' : '&nbsp;')).join('')}</ul>`,
    `<button class="btn line" data-do="all">Play them all</button><button class="btn solid" data-do="next">${button}</button>`);
  all.forEach((r, i) => wave($(`[data-do=r${i}] canvas`), r.data));
  const one = async (i) => {
    await playRow(`r${i}`, all[i].clip, all[i].data);
    if (i && !heard.has(i)) { heard.add(i); countUp($(`[data-do=r${i}] .s`), all[i].score); }
  };
  for (;;) {
    const act = await tap();
    if (act === 'next') return;
    if (act === 'all') for (let i = 0; i < all.length && !early; i++) { await one(i); if (!early) await quittable(sleep(350)); }
    else await one(+act.slice(1));
  }
}

const ranked = (P) => P.map((p) => ({ ...p })).sort((a, b) => b.pts - a.pts);
const tableHtml = (P) => {
  const top = Math.max(1, ...P.map((p) => p.pts));
  return `<ol class="table">${ranked(P).map((p) => `<li><p><span>${esc(p.name)}</span><span>${p.pts}</span></p><i style="--w:${(p.pts / top) * 100}%"></i></li>`).join('')}</ol>`;
};

async function group() {
  inGroup = true;
  const P = S.players.map((name) => ({ name, pts: 0 }));
  const N = P.length, R = S.rounds;
  const team = [];
  const secret = 'Step away so nobody hears you, and keep the screen to yourself.';

  for (let r = 0; r < R; r++) {
    where = `Round ${r + 1} of ${R}`;

    if (S.mode === 'copy') {
      for (const lead of P) {
        await pass(lead.name, 'You lead this one. Record a phrase for everyone to copy.');
        const { clip, phrase } = await sayIt();
        const heard = reverse(clip), rows = [];
        for (const p of P) {
          if (p === lead) continue;
          await pass(p.name, `Copy ${esc(lead.name)}’s clip backwards.`);
          const flipped = await handIn({ heard, phrase });
          const s = score(clip, flipped, { otherVoice: true }).total;
          p.pts += s;
          rows.push({ name: p.name, clip: flipped, score: s });
        }
        await gallery({ title: phrase ? phraseHtml(phrase) : '<p class="big">Who got closest?</p>', note: 'Every try, flipped. Play one to see its score.', original: { name: `${lead.name}, original`, clip }, rows, button: 'Next' });
      }
    }

    if (S.mode === 'own') {
      for (const p of P) {
        await pass(p.name, S.level === 'mine' ? 'Make up your own phrase.' : 'A phrase is waiting for you.');
        let t = await sayAndCopy(), best = 0;
        for (;;) {
          const { act, r: s } = await reveal({ ...t,
            note: (now) => (S.tries === 'many' ? `Your best try counts: ${Math.max(best, now)}` : ''),
            buttons: `<button class="btn solid" data-do="next">Next</button>${S.tries === 'many' ? '<button class="btn line" data-do="again">Try this one again</button>' : ''}` });
          best = Math.max(best, s.total);
          if (act === 'next') break;
          t = await sayAndCopy(t);
        }
        p.pts += best;
      }
    }

    if (S.mode === 'guess') {
      for (const p of P) {
        await pass(p.name, secret);
        const { clip, phrase } = await sayIt({ note: 'Say it where nobody can hear, then come back.' });
        await guessing(P, p, clip, phrase);
      }
    }

    if (S.mode === 'phone') {
      const line = P.map((_, i) => P[(i + r) % N]);
      await pass(line[0].name, `You start the chain. ${secret}`);
      const { clip, phrase } = await sayIt({ note: 'Say it where nobody can hear.' });
      let last = clip;
      const rows = [];
      for (const p of line.slice(1)) {
        await pass(p.name, 'Listen somewhere quiet, on your own. Then copy what you hear.');
        last = await handIn({ heard: reverse(last), title: 'Copy the backwards sounds', secret: true });
        rows.push({ name: p.name, clip: last, score: score(clip, last, { otherVoice: true }).total });
      }
      team.push(rows.at(-1).score);
      await gallery({ title: phrase ? phraseHtml(phrase) : '<p class="big">The whole chain</p>', note: 'Gather round. Here is how it fell apart, one player at a time.', original: { name: `${line[0].name}, original`, clip }, rows, button: r + 1 < R ? 'Next chain' : 'Team score' });
    } else if (r + 1 < R) {
      show('fwd', `<p class="big">After round ${r + 1}</p>${tableHtml(P)}`, '<button class="btn solid" data-do="next">Next round</button>');
      await tap();
    }
  }

  where = MODES[S.mode].name;
  inGroup = false;
  const again = '<button class="btn solid" data-do="again">Play again</button><button class="btn line" data-do="setup">Change players or game</button>';
  if (S.mode === 'phone') {
    const avg = Math.round(team.reduce((a, b) => a + b, 0) / team.length);
    show('fwd', `<p class="num" aria-label="Team score ${avg} out of 100">0</p><p class="big">${avg >= 60 ? 'The message survived.' : avg >= 30 ? 'Parts of the message survived.' : 'The message is gone forever.'}</p><p class="note">How close the last player got to the first phrase${R > 1 ? `, averaged over ${R} chains` : ''}.</p>`, again);
    countUp($('.num'), avg);
  } else {
    const t = ranked(P), win = t.filter((p) => p.pts === t[0].pts);
    const title = win.length === N ? 'Everyone ties' : win.length > 1 ? 'A tie' : `${win[0].name} wins`;
    show('fwd', `<div>${phraseHtml(title)}</div>${tableHtml(P)}`, again);
  }
  return (await tap()) === 'again' ? group() : setup();
}

async function guessing(P, reader, clip, phrase) {
  const heard = reverse(clip), data = bars(heard, barCount(heard));
  const slowed = S.slow === 'on' ? slow(heard) : null, one = S.listens === 'one';
  let count = 0;
  for (;;) {
    const worth = Math.max(20, 100 - 20 * Math.max(0, count - 1));
    const can = !one || !count;
    show('back', `<p class="big">What did ${esc(reader.name)} say?</p><canvas class="wave tall" aria-hidden="true"></canvas>
      <p class="note">${!count ? `Everyone else, listen. ${one ? 'You get one listen.' : 'Each extra listen costs 20 points.'}` : `A right guess is worth ${worth} now. ${esc(reader.name)} gets half.`}</p>`,
      `<div class="rounds">${can ? round('play', 'back', count ? 'Again' : 'Play backwards', count ? 'ghost' : '') : ''}${can && slowed ? round('slow', 'slow', 'Slow-mo', 'ghost') : ''}</div>
      ${count ? `<p class="note">Who guessed it?</p><div class="picks">${P.map((p, i) => (p === reader ? '' : `<button class="btn solid" data-do="p${i}">${esc(p.name)}</button>`)).join('')}<button class="btn line wide" data-do="none">Nobody</button></div>` : ''}`);
    const cv = $('canvas');
    wave(cv, data);
    const act = await tap();
    if (act === 'play' || act === 'slow') {
      app.querySelectorAll('[data-do]').forEach((b) => (b.disabled = true));
      await quittable(play(act === 'slow' ? slowed : heard, (p) => wave(cv, data, p)));
      count++;
      continue;
    }
    const who = act === 'none' ? null : P[+act.slice(1)];
    if (who) { who.pts += worth; reader.pts += worth / 2; }
    const fwd = bars(clip, barCount(clip));
    show('fwd', `${phrase ? phraseHtml(phrase) : '<p class="big">Here is the answer</p>'}<p class="note">${who ? `${esc(who.name)} gets ${worth}, ${esc(reader.name)} gets ${worth / 2}.` : 'Nobody scores.'}</p><ul class="clips">${clipRow('a', 'Hear it forwards')}</ul>`,
      '<button class="btn solid" data-do="next">Next</button>');
    wave($('.clip canvas'), fwd);
    while ((await tap()) === 'a') await playRow('a', clip, fwd);
    return;
  }
}

// ---------- Home ----------
const seg = (name, opts) => `<div class="seg">${opts.map(([v, t]) => `<label><input type="radio" name="${name}" value="${v}" ${S[name] === v ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>`;

async function home() {
  inGroup = false;
  early = null;
  document.body.className = 'home';
  document.body.dataset.dir = 'fwd';
  document.querySelector('meta[name=theme-color]').content = '#FF8A3D';
  app.innerHTML = `<section class="half a"><h1>Say it</h1><canvas id="w1" aria-hidden="true"></canvas></section>
    <section class="half b"><div><canvas id="w2" aria-hidden="true"></canvas><p class="echo mirror" aria-hidden="true">Say it</p></div>
      <p class="tag">Say it, hear it backwards, copy that, then flip it back.</p>
      <fieldset><legend>Phrases</legend>${seg('level', [['easy', 'Easy'], ['medium', 'Medium'], ['hard', 'Hard'], ['mine', 'My own']])}</fieldset>
      <div class="pair"><fieldset><legend>Listens</legend>${seg('listens', [['one', 'One'], ['many', 'No limit']])}</fieldset><fieldset><legend>Slow-mo</legend>${seg('slow', [['off', 'Off'], ['on', 'On']])}</fieldset></div>
      <button class="btn go" data-do="solo">Play solo</button><button class="btn line" data-do="group">Play with friends</button>${S.tune ? '<button class="link" data-do="untune">Tuning mode is on. Turn it off</button>' : ''}</section>`;
  scrollTo(0, 0);
  $('.b').addEventListener('change', (e) => { S[e.target.name] = e.target.value; save(); });
  const shape = Array.from({ length: 40 }, (_, i) => Math.abs(Math.sin(i * 0.55) * Math.sin(i * 0.21 + 0.6)) * 0.85 + 0.12);
  const draw = () => { half($('#w1'), shape, true, '#210D16'); half($('#w2'), shape, false, '#fff'); };
  draw();
  addEventListener('resize', draw);
  const act = await tap().finally(() => removeEventListener('resize', draw));
  if (act === 'untune') { S.tune = false; save(); history.replaceState(null, '', location.pathname); return; }
  return act === 'solo' ? solo() : setup();
}

// One half of a wave: bars that stand on (or hang from) the line where the colours meet.
function half(cv, data, up, color) {
  if (!cv) return;
  const w = cv.clientWidth, h = cv.clientHeight, r = Math.min(3, devicePixelRatio || 1), g = cv.getContext('2d');
  cv.width = w * r; cv.height = h * r;
  g.scale(r, r);
  g.fillStyle = color;
  const step = w / data.length, bw = step * 0.62;
  (up ? data : data.slice().reverse()).forEach((v, i) => {
    const bh = v * h;
    g.beginPath();
    g.roundRect(i * step + (step - bw) / 2, up ? h - bh : 0, bw, bh, up ? [bw / 2, bw / 2, 0, 0] : [0, 0, bw / 2, bw / 2]);
    g.fill();
  });
}

addEventListener('hashchange', () => location.hash === '#tune' && location.reload());
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
for (;;) {
  try { await home(); } catch (e) { if (e !== QUIT) { console.error(e); await sleep(300); } }
}
