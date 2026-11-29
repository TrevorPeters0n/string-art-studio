/* Full-screen "follow along while you thread it" mode. */

import { $, $$, nailTable, clamp } from './util.js';

const STORE_KEY = 'stringart.guide.position';
const CAN_SPEAK = 'speechSynthesis' in window;
const MAP = 460;

export class BuildGuide {
  constructor() {
    this.result = null;
    this.steps = [];
    this.i = 0;
    this.timer = 0;
    this.lock = null;     // screen wake lock, held while auto-advance runs
    this.waking = false;  // a lock request is in flight
    this.trail = document.createElement('canvas');
    this.trail.width = this.trail.height = MAP;
    this._wire();
  }

  /* ── setup ────────────────────────────────────────────────── */
  _wire() {
    $('#guideNext').addEventListener('click', () => this.go(this.i + 1));
    $('#guidePrev').addEventListener('click', () => this.go(this.i - 1));
    $('#btnGuideClose').addEventListener('click', () => this.close());
    $('#guideSlider').addEventListener('input', (e) => this.go(+e.target.value));
    $('#guideTrail').addEventListener('change', () => this.draw());
    $('#guideAuto').addEventListener('change', (e) => {
      this._auto(e.target.checked);
      // say where it starts; on iOS this tap is also what lets the timed moves speak
      if (e.target.checked) this._speak();
    });
    $('#guideSpeak').addEventListener('change', () => this._speak());
    $('#guideSpeed').addEventListener('input', () => this._paintSpeed());
    $('#guideSpeed').addEventListener('change', () => {
      if ($('#guideAuto').checked) this._auto(true);   // restart at the new pace
    });
    if (!CAN_SPEAK) {
      for (const box of [$('#guideSpeak'), $('#guideThread')]) {
        box.disabled = true;
        box.parentElement.title = 'This browser has no speech support';
      }
    }
    this._paintSpeed();   // a reload can restore the slider's last value
    $('#guideJump').addEventListener('click', () => {
      const v = prompt(`Jump to step (1 – ${this.steps.length}):`, String(this.i + 1));
      if (v !== null && !isNaN(+v)) this.go(clamp(Math.round(+v) - 1, 0, this.steps.length - 1));
    });
    $('#guideModal').addEventListener('click', (e) => {
      if (e.target.id === 'guideModal') this.close();
    });
    // a box clicked or tapped lets go of focus, so Space goes back to meaning "next";
    // one reached with Tab keeps it, and Space toggles it as usual
    $$('#guideModal input[type=checkbox]').forEach((box) =>
      box.addEventListener('click', (e) => { if (e.detail) box.blur(); }));
    // a hidden page loses its wake lock; take it back if auto-advance is still running
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.timer) this._wake(true);
    });
    this._keys = (e) => {
      if ($('#guideModal').classList.contains('hidden')) return;
      // a focused speed slider keeps its own arrow keys
      if (e.target.id === 'guideSpeed' && e.key.startsWith('Arrow')) return;
      // only a box reached with Tab still has focus here; let Space toggle it
      if (e.key === ' ' && e.target.type === 'checkbox') return;
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); this.go(this.i + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); this.go(this.i - 1); }
      else if (e.key === 'Escape') this.close();
    };
    window.addEventListener('keydown', this._keys);
  }

  fingerprint(result) {
    const first = result.layers[0]?.path.slice(0, 12).join('-') ?? '';
    return `${result.opts.nails}:${result.stats.lines}:${first}`;
  }

  open(result) {
    this.result = result;
    this.steps = [];
    result.layers.forEach((L, li) => {
      for (let k = 1; k < L.path.length; k++) {
        this.steps.push({ layer: li, colour: L.color, from: L.path[k - 1], to: L.path[k], tieOn: k === 1 });
      }
    });
    if (!this.steps.length) return;

    this.pts = nailTable(result.opts.nails, result.opts.offsetRad)
      .map((p) => ({ x: p.x * (MAP - 1), y: p.y * (MAP - 1) }));

    const slider = $('#guideSlider');
    slider.max = String(this.steps.length - 1);

    $('#guideTot').textContent = String(this.steps.length);
    // thread announcements only mean something when there is more than one thread
    $('#guideThread').parentElement.classList.toggle('hidden', result.layers.length < 2);
    $('#guideSub').textContent =
      `${result.opts.nails} nails · ${result.layers.length} thread${result.layers.length > 1 ? 's' : ''} · ` +
      `use ← → or space to move`;

    const saved = this._load();
    this.trailAt = -1;
    $('#guideModal').classList.remove('hidden');
    this.go(saved, true);
  }

  close() {
    this._auto(false);
    $('#guideAuto').checked = false;
    if (CAN_SPEAK) speechSynthesis.cancel();
    $('#guideModal').classList.add('hidden');
  }

  /* ── position ─────────────────────────────────────────────── */
  go(i, silent = false) {
    if (!this.steps.length) return;
    const from = this.i;
    this.i = clamp(i, 0, this.steps.length - 1);
    $('#guideSlider').value = String(this.i);
    if (!silent) this._save();
    this.paintText();
    this.draw();
    if (!silent) this._speak(this.i < from);
    // any move, by hand or by the timer, starts a full auto-advance wait again
    if (this.timer) this._auto(true);
  }

  paintText() {
    const s = this.steps[this.i];
    $('#guideIdx').textContent = String(this.i + 1);
    $('#guideFrom').textContent = String(s.from);
    $('#guideTo').textContent = String(s.to);
    $('#guideTo').style.color = s.colour;

    const title = this.result.layers.length > 1
      ? `Build guide — thread ${s.layer + 1} (${s.colour})`
      : 'Build guide';
    $('#guideTitle').textContent = title;

    // rewrites its own children, so nothing inside may be looked up by id
    const hint = $('.guide-hint');
    hint.innerHTML = s.tieOn
      ? `Start thread ${s.layer + 1}: tie on at nail <b>${s.from}</b>, then go around nail <b>${s.to}</b>.`
      : `From nail <b>${s.from}</b>, around nail <b>${s.to}</b>, then continue.`;

    const ol = $('#guideUpcoming');
    ol.innerHTML = '';
    for (let k = this.i + 1; k < Math.min(this.i + 13, this.steps.length); k++) {
      const li = document.createElement('li');
      li.innerHTML = `<i>${k + 1}</i> ${this.steps[k].from} &rarr; <b>${this.steps[k].to}</b>`;
      ol.appendChild(li);
    }
  }

  /* ── map ──────────────────────────────────────────────────── */
  draw() {
    const cv = $('#guideCanvas');
    if (cv.width !== MAP) { cv.width = cv.height = MAP; }
    const c = cv.getContext('2d');
    const showTrail = $('#guideTrail').checked;

    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = this.result.opts.bg;
    c.fillRect(0, 0, MAP, MAP);

    if (showTrail) {
      this._buildTrail(this.i);
      c.drawImage(this.trail, 0, 0);
    }

    // nails
    const n = this.result.opts.nails;
    const every = n > 300 ? 20 : n > 140 ? 10 : 5;
    c.font = '9px ui-monospace, monospace';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    for (let k = 0; k < n; k++) {
      const p = this.pts[k];
      c.fillStyle = 'rgba(110,110,110,.7)';
      c.beginPath(); c.arc(p.x, p.y, 1.1, 0, Math.PI * 2); c.fill();
      if (k % every === 0) {
        const a = Math.atan2(p.y - MAP / 2, p.x - MAP / 2);
        c.fillStyle = 'rgba(110,110,110,.9)';
        c.fillText(String(k), MAP / 2 + Math.cos(a) * (MAP / 2 - 9),
                              MAP / 2 + Math.sin(a) * (MAP / 2 - 9));
      }
    }

    // the current move
    const s = this.steps[this.i];
    const a = this.pts[s.from], b = this.pts[s.to];
    c.strokeStyle = '#d8a24a';
    c.lineWidth = 2;
    c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke();

    for (const [p, col, r] of [[a, '#8a8a8a', 4], [b, '#d8a24a', 6]]) {
      c.fillStyle = col;
      c.beginPath(); c.arc(p.x, p.y, r, 0, Math.PI * 2); c.fill();
    }
    c.fillStyle = '#d8a24a';
    c.font = 'bold 13px ui-monospace, monospace';
    const ang = Math.atan2(b.y - MAP / 2, b.x - MAP / 2);
    c.fillText(String(s.to), MAP / 2 + Math.cos(ang) * (MAP / 2 - 24),
                             MAP / 2 + Math.sin(ang) * (MAP / 2 - 24));
  }

  /** Offscreen trail of every step already threaded, grown incrementally. */
  _buildTrail(upto) {
    const c = this.trail.getContext('2d');
    if (this.trailAt > upto || this.trailAt < 0) {
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, MAP, MAP);
      c.lineWidth = 0.8;
      this.trailAt = -1;
    }
    for (let k = this.trailAt + 1; k < upto; k++) {
      const s = this.steps[k];
      c.strokeStyle = s.colour;
      c.globalAlpha = 0.42;
      c.beginPath();
      c.moveTo(this.pts[s.from].x, this.pts[s.from].y);
      c.lineTo(this.pts[s.to].x, this.pts[s.to].y);
      c.stroke();
    }
    c.globalAlpha = 1;
    this.trailAt = upto - 1;
  }

  /* ── extras ───────────────────────────────────────────────── */
  _auto(on) {
    clearTimeout(this.timer);
    this.timer = 0;
    if (!on) { this._wake(false); return; }
    this.timer = setTimeout(() => {
      if (this.i >= this.steps.length - 1) { this._auto(false); $('#guideAuto').checked = false; return; }
      this.go(this.i + 1);   // which schedules the next step
    }, +$('#guideSpeed').value * 1000);
    this._wake(true);
  }

  /** Keep a phone's screen on while auto-advance runs hands-free. */
  async _wake(on) {
    if (!on) { this.lock?.release(); this.lock = null; return; }
    if (this.waking || (this.lock && !this.lock.released) || !('wakeLock' in navigator)) return;
    this.waking = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (this.timer) this.lock = lock;
      else lock.release();   // auto-advance stopped while we waited
    } catch { /* refused (battery saver, hidden page…) — the screen may sleep as before */ }
    this.waking = false;
  }

  /** Say the nail to go around next, if the user asked for it. */
  _speak(back = false) {
    if (!CAN_SPEAK) return;
    speechSynthesis.cancel();   // drop a stale number, or stop one just switched off
    if ($('#guideSpeak').checked) {
      const s = this.steps[this.i];
      let say = String(s.to);
      // a new thread means picking up the next spool, so say so before the nail
      if (s.tieOn && $('#guideThread').checked && this.result.layers.length > 1) {
        say = `Thread ${s.layer + 1}, ${say}`;
      }
      // "Back" makes an accidental step backwards obvious without looking up
      if (back) say = `Back ${say}`;
      speechSynthesis.speak(new SpeechSynthesisUtterance(say));
    }
  }

  _paintSpeed() {
    $('#guideSpeedOut').textContent = `${(+$('#guideSpeed').value).toFixed(1)} s`;
  }

  _save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ fp: this.fingerprint(this.result), i: this.i }));
    } catch { /* private mode, storage disabled — position just won't persist */ }
  }

  _load() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (raw && raw.fp === this.fingerprint(this.result)) {
        return clamp(raw.i | 0, 0, this.steps.length - 1);
      }
    } catch { /* ignore */ }
    return 0;
  }
}
