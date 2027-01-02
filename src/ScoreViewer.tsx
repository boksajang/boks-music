import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import abcjs from 'abcjs';
import { PianoPlayer, type PianoNote } from './pianoSynth';
import { matchBar, ScoreRegion, regionTimes, regionSections, type Region } from './ScoreRegion';

// 악보 보기: the score YuE2 or ACE Music wrote before rendering the song (Vocal Melody, Ins Melody, chords), aligned
// to the audio in the main process. The engines write no accompaniment, so the main process adds 코드 반주 — a piano
// arpeggio made from the chord symbols around the melody (labelled as such), on its own bass staff, in the roll and on
// the keys. Three views — a piano roll that plays along with light bursting at every bar and
// at every note head, the staff (abcjs) with the playing notes lit, and the ABC text — plus ABC / MIDI / PDF export.
// The window covers the player bar, so its transport drives the main player — or, with 피아노, a sampled grand that
// plays the score without the recording (src/pianoSynth.ts); every view follows whichever is the source.
// 곡 지도 under the toolbar selects bars (src/ScoreRegion.tsx) for 구간 다시 만들기: an ACE Music song gets a new take of
// the passage (이 구간만) or from a bar to the end (여기부터 끝까지), keeping the sound (소리만 새로) or the score too (멜로디도
// 새로); a YuE2 song can be made again as a whole with the same melody. A new version compares with 원곡 here.

type Note = { pitch: number; start: number; end: number; scoreStart?: number };
type Voice = { id: string; name: string; notes: Note[]; derived?: boolean };
type Parsed = { title: string; key: string; meter: string; bpm: number; voices: Voice[]; chords: { text: string; start: number; end: number }[]; sections: { name: string; start: number }[]; bars: number[]; duration: number; accompaniment?: unknown[]; accompanimentChords?: number };
type Part = { name: string; kind?: string; start: number; end: number };
type Retake = { engine?: 'ace' | 'yue2'; available: boolean; reason?: string; bars?: number; starts?: number[]; sourceId?: string; sections?: Part[]; copy?: { available: boolean; reason?: string; sound?: boolean; passage: { start: number; end: number }; others: Part[] } };
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩';
const nth = (k: number) => CIRCLED[k] ?? `(${k + 1})`;
type Score = { title: string; abc: string; staffAbc?: string; staffVoices?: string[]; parsed: Parsed; sync: [number, number][] | null; syncNote: string; engine: string; retake?: Retake };
type Row = Record<string, any>;
type Props = {
  track: Row; artwork: ReactNode; icon: (name: string, size?: number) => ReactNode;
  call: (method: string, payload?: unknown) => Promise<any>;
  audio: () => HTMLAudioElement | null; active: boolean; playing: boolean;
  /** Starts this song in the main player, or toggles it when it is already the active song. */
  toggle: () => void;
  notify: (message: string) => void; onClose: () => void;
  /** The song this version was made again from (원곡 comparison), when it is still in the library. */
  origin?: Row | null;
  onQueued: () => Promise<void> | void; discard: (id: string) => Promise<void>;
  /** The original and its versions (this song included), in order, and the retakes of them being made. */
  versions: { id: string; label: string; title: string }[]; making: Row[];
  /** A version of this song that was just finished here (새 버전 듣기), until it is opened or put aside. */
  done?: { trackId: string; label: string } | null; dismissDone: () => void;
  /** Shows another version at the same place of the song; `begin` is that place when this window was opened so. */
  openVersion: (id: string, at: number, play: boolean) => void; begin?: { at: number; play: boolean } | null;
};
type View = 'roll' | 'staff' | 'abc';
type Source = 'song' | 'piano' | 'origin';
type Burst = { born: number; x: number; y: number | null; color: string; power: number; seed: number };

const SPANS = [6, 12, 24];
const KB = 58, HEAD = 24, CHORD = 30;
const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const BLACK = new Set([1, 3, 6, 8, 10]);
// Not blue: warm amber-gold for the singer, mint-jade for the instrument line, soft orchid for 코드 반주 — they read
// on navy and stay apart.
const COLORS: Record<string, { top: string; bottom: string; glow: string; key: string; label: string }> = {
  vocal: { top: '#ffd98a', bottom: '#ff9a5c', glow: '#ffb45a', key: '#ffc46e', label: '보컬 멜로디' },
  ins: { top: '#9af5d6', bottom: '#2fc3a6', glow: '#52e0bd', key: '#7ff0cf', label: '악기 멜로디' },
  acc: { top: '#e3cdff', bottom: '#a77bea', glow: '#b98cff', key: '#d2b4ff', label: '코드 반주' },
};
const kindOf = (voice: Voice) => voice.derived ? 'acc' : /vocal/i.test(voice.id + voice.name) ? 'vocal' : 'ins';
/** 코드 반주 first, so the melodies are drawn over it and win a key they share. */
const layered = (voices: Voice[]) => [...voices].sort((a, b) => Number(!!b.derived) - Number(!!a.derived));
/** Audio seconds → score seconds (inverse of the alignment). */
function unwarp(knots: [number, number][] | null, t: number) {
  if (!knots?.length) return t;
  if (t <= knots[0][1]) return t - knots[0][1] + knots[0][0];
  for (let k = 1; k < knots.length; k++) {
    const [s0, a0] = knots[k - 1], [s1, a1] = knots[k];
    if (t <= a1) return a1 > a0 ? s0 + (t - a0) * (s1 - s0) / (a1 - a0) : s1;
  }
  const [s, a] = knots[knots.length - 1]; return t - a + s;
}
const rand = (seed: number) => { const x = Math.sin(seed * 12.9898) * 43758.5453; return x - Math.floor(x); };

export function ScoreViewer({ track, artwork, icon, call, audio, active, playing, toggle, notify, onClose, origin, onQueued, discard, versions, making, done, dismissDone, openVersion, begin }: Props) {
  const [score, setScore] = useState<Score | null>(null);
  const ready = !!score;
  const [error, setError] = useState('');
  const [view, setView] = useState<View>('roll');
  const [span, setSpan] = useState(12);
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [follow, setFollow] = useState(true);
  // Piano roll view: it follows the playhead (which sits at `at` of the width, easing back to 30 % while playing) until
  // the user scrolls it with the scrollbar or the wheel. A seek, a click in the roll or starting playback follows
  // again from where the playhead is on screen, so the view never jumps when the playhead is already in sight.
  const rollView = useRef({ manual: false, t0: -3.6, at: 0.3, span: 12, playing: false, frame: 0, set: -1 });
  const [rollManual, setRollManual] = useState(false);
  const rollScroll = useRef<HTMLDivElement>(null), rollSpacer = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(0);
  const [exporting, setExporting] = useState('');
  const [source, setSource] = useState<Source>('song');
  const [pianoLoading, setPianoLoading] = useState(false);
  const [, setPianoTick] = useState(0);
  const mode = useRef<Source>('song');
  const pianoRef = useRef<PianoPlayer | null>(null);
  const piano = useCallback(() => (pianoRef.current ||= new PianoPlayer(() => setPianoTick(n => n + 1))), []);
  useEffect(() => () => { pianoRef.current?.dispose(); pianoRef.current = null; }, []);
  // 원곡: the song this version was made from, played here (the main player holds this version).
  const originRef = useRef<HTMLAudioElement | null>(null);
  const originEl = useCallback(() => {
    if (!originRef.current && origin?.audioUrl) { const el = new Audio(String(origin.audioUrl)); el.preload = 'auto'; for (const ev of ['play', 'pause', 'ended']) el.addEventListener(ev, () => setPianoTick(n => n + 1)); originRef.current = el; }
    return originRef.current;
  }, [origin?.audioUrl]);
  useEffect(() => () => { originRef.current?.pause(); originRef.current = null; }, []);
  const [region, setRegion] = useState<Region | null>(null);
  const [tail, setTail] = useState(false);
  const [retakeMode, setRetakeMode] = useState<'audio' | 'score'>('audio');
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState('');
  // 같은 이름 구간 함께 바꾸기: the other sections of the passage's kind chosen to change with it (start bars; null = the
  // default for the mode: all of them for a new melody, none for a new sound), and those a version's melody is given to.
  const [picked, setPicked] = useState<number[] | null>(null);
  const [copyPicked, setCopyPicked] = useState<number[] | null>(null);
  // In a version's window its own passage starts selected with 다른 구간에도 적용 offered; 이 구간 다시 만들기 swaps that
  // for the usual retake bar.
  const [retakeOwn, setRetakeOwn] = useState(false);
  useEffect(() => { setPicked(null); setRetakeOwn(false); }, [region?.start, region?.end]);
  const regionRef = useRef<{ from: number; to: number } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null), rollBox = useRef<HTMLDivElement>(null), staffBox = useRef<HTMLDivElement>(null), staffSheet = useRef<HTMLDivElement>(null), keys = useRef<HTMLCanvasElement>(null);
  const pressed = useRef(new Map<number, { kind: string; at: number }>());
  const clock = useRef({ last: -1, bursts: [] as Burst[] });
  const staff = useRef<{ events: { ms: number; elements: Element[] }[]; byChar: Map<number, number>; lit: Element[] }>({ events: [], byChar: new Map(), lit: [] });

  const callRef = useRef(call); callRef.current = call;
  // The parent re-renders with every player update: the frame loop and key handlers read these through a ref.
  const live = useRef({ audio, active, playing, toggle }); live.current = { audio, active, playing, toggle };
  // The place taken over from another version while this one is not in the player yet: playing starts there.
  const pending = useRef(begin && !begin.play ? begin.at : 0); if (active) pending.current = 0;
  useEffect(() => {
    let alive = true;
    callRef.current('trackScore', { trackId: track.id }).then(result => { if (alive) setScore(result); }, err => { if (alive) setError(err?.message || '악보를 불러오지 못했습니다.'); });
    return () => { alive = false; };
  }, [track.id]);
  // While 원곡 is heard, its own score is the one on screen (`seen`): a new melody would not match what sounds. The
  // passage and 다시 만들기 stay this version's.
  const [originScore, setOriginScore] = useState<Score | null>(null);
  useEffect(() => {
    if (!origin?.id || !ready) return; let alive = true;
    callRef.current('trackScore', { trackId: origin.id }).then(result => { if (alive) setOriginScore(result); }, () => {});
    return () => { alive = false; setOriginScore(null); };
  }, [origin?.id, ready]);
  const onOrigin = source === 'origin' && !!originScore && !!origin, seen = onOrigin ? originScore : score, seenTrack = onOrigin ? origin : track;

  const duration = seen?.parsed.duration ? Math.max(seen.parsed.duration, Number(seenTrack.duration) || 0) : Number(seenTrack.duration) || 0;
  // The clock every view reads: the piano when it is the source, otherwise the main player (0 when it holds another song).
  const isActive = useCallback(() => mode.current !== 'song' || live.current.active, []);
  const isPlaying = useCallback(() => (mode.current === 'piano' ? !!pianoRef.current?.playing : mode.current === 'origin' ? !!originRef.current && !originRef.current.paused : live.current.active && live.current.playing), []);
  const position = useCallback(() => (mode.current === 'piano' ? pianoRef.current?.time() ?? 0 : mode.current === 'origin' ? originRef.current?.currentTime ?? 0 : live.current.active ? live.current.audio()?.currentTime ?? 0 : pending.current), []);
  const seekRef = useRef((_t: number) => {});
  const togglePlay = useCallback(() => { if (mode.current === 'piano') piano().toggle(); else if (mode.current === 'origin') { const el = originEl(); if (el) { if (el.paused) void el.play(); else el.pause(); } } else if (!live.current.active && pending.current > 0) seekRef.current(pending.current); else live.current.toggle(); }, [piano, originEl]);
  const refollow = useCallback((t: number, at?: number) => {
    const v = rollView.current, off = (t - v.t0) / v.span;
    v.at = at ?? (off >= 0.03 && off <= 0.9 ? off : 0.3); v.manual = false; v.t0 = t - v.at * v.span; setRollManual(false);
  }, []);
  const seekTo = useCallback((t: number) => {
    const { audio: get, active: on } = live.current, el = get(), target = Math.max(0, Math.min(duration || t, t));
    refollow(target);
    if (mode.current === 'piano') { piano().seek(target); clock.current.last = target; return; }
    if (mode.current === 'origin') { const o = originEl(); if (o) { o.currentTime = target; clock.current.last = target; } return; }
    if (on && el) { el.currentTime = target; clock.current.last = target; }
    else { live.current.toggle(); setTimeout(() => { const a = get(); if (!a) return; const go = () => { a.currentTime = target; a.removeEventListener('loadedmetadata', go); }; if (a.readyState >= 1 && a.currentSrc.includes(String(track.id))) go(); else a.addEventListener('loadedmetadata', go); }, 0); }
  }, [duration, track.id, piano, originEl, refollow]);
  seekRef.current = seekTo;
  // Opened from another version: go on at the same place of the song, playing if that one was.
  const begun = useRef(false);
  useEffect(() => { if (!score || begun.current) return; begun.current = true; if (!begin) return; if (begin.play) { seekTo(begin.at); const el = live.current.audio(); if (live.current.active && el?.paused) void el.play().catch(() => {}); } else { const el = live.current.audio(); if (live.current.active && el) el.currentTime = begin.at; refollow(begin.at); } }, [score, begin, seekTo, refollow]);

  // Keys inside the window: Space plays/pauses, ←/→ step 5 s (Shift 15 s). The player's own shortcuts stay off
  // while a dialog is open.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('.modal-backdrop .modal:not(.score-viewer)')) return; // another dialog is on top
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select')) return;
      if (event.code === 'Space') { event.preventDefault(); togglePlay(); }
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); seekTo(position() + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 15 : 5)); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [togglePlay, seekTo, position]);
  useEffect(() => {
    if (!region) return;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('.modal-backdrop .modal:not(.score-viewer)')) { event.preventDefault(); event.stopPropagation(); setRegion(null); } };
    window.addEventListener('keydown', key, true); return () => window.removeEventListener('keydown', key, true);
  }, [region]);
  // A version made again opens with its new passage selected (바뀐 구간 듣기, 원곡 comparison) — once: the library
  // refreshes the track while the window is open, and a cleared or changed selection must stay as the user left it.
  const preselected = useRef(false);
  useEffect(() => {
    if (!score || preselected.current) return; preselected.current = true; const r = track.retake, bars = score.parsed.bars.length;
    // A retake of this song is being made (the window was closed or another version shown meanwhile): its passage.
    const m = making.find(job => job.trackId === track.id)?.retake;
    if (m && Number.isInteger(m.startBar) && m.startBar < bars && m.mode !== 'melody') { setRegion({ start: m.startBar, end: Math.min(bars, m.endBar ?? bars) }); setTail(m.endBar === null); return; }
    if (r && Number.isInteger(r.at?.start ?? r.startBar) && (r.at?.start ?? r.startBar) < bars) { const start = r.at?.start ?? r.startBar, end = r.at ? r.at.end : Number.isInteger(r.newEndBar) ? r.newEndBar : Number.isInteger(r.endBar) ? r.endBar : bars; setRegion({ start, end: Math.min(bars, Math.max(start + 1, end)) }); setTail(r.endBar === null || r.endBar === undefined); if (r.mode === 'audio' || r.mode === 'score') setRetakeMode(r.mode); }
  }, [score, track.retake]); // eslint-disable-line react-hooks/exhaustive-deps
  const bars = score?.parsed.bars ?? [];
  const shown: Region | null = region ? (tail ? { start: region.start, end: bars.length } : region) : null;
  const scoreStart = shown && score?.retake?.starts?.length ? [...score.retake.starts].reverse().find(b => b <= shown.start) ?? 0 : shown?.start ?? 0;
  // The passage and the map in the bars of the score on screen.
  const seenBars = seen?.parsed.bars ?? [];
  const toSeen = (x: Region): Region => (onOrigin && score ? { ...x, start: matchBar(score.parsed, seen!.parsed, x.start), end: matchBar(score.parsed, seen!.parsed, x.end) } : x);
  const fromSeen = (x: Region): Region => { if (!onOrigin || !score) return x; const start = matchBar(seen!.parsed, score.parsed, x.start); return { start, end: Math.max(start + 1, matchBar(seen!.parsed, score.parsed, x.end)) }; };
  useEffect(() => { regionRef.current = shown && seen ? regionTimes(seenBars, seen.parsed.duration, toSeen(shown)) : null; });

  const range = useMemo(() => {
    // Both scores in one range, so switching to 원곡 and back never moves the rows.
    const pitches = [score, originScore].flatMap(x => x?.parsed.voices.flatMap(v => v.notes.map(n => n.pitch)) || []);
    if (!pitches.length) return { lo: 55, hi: 79 };
    let lo = Math.min(...pitches) - 2, hi = Math.max(...pitches) + 2;
    while (hi - lo < 24) { lo--; hi++; }
    return { lo, hi };
  }, [score, originScore]);

  // ---- Piano roll -------------------------------------------------------------------------------------------
  const drawRoll = useCallback((t: number, frameMs: number, t0: number) => {
    const el = canvas.current, box = rollBox.current; if (!el || !box || !seen) return;
    const dpr = window.devicePixelRatio || 1, w = box.clientWidth, h = box.clientHeight;
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr); }
    const g = el.getContext('2d'); if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const { lo, hi } = range, rows = hi - lo + 1, top = HEAD, bottom = h - CHORD, rowH = (bottom - top) / rows;
    const pw = w - KB, px = (s: number) => KB + (s - t0) / span * pw, playX = px(t), headIn = playX >= KB - 2 && playX <= w + 2;
    const yOf = (p: number) => top + (hi - p) * rowH;
    // background rows
    const bg = g.createLinearGradient(0, top, 0, bottom); bg.addColorStop(0, '#0d1222'); bg.addColorStop(1, '#090c16');
    g.fillStyle = bg; g.fillRect(KB, top, pw, bottom - top);
    for (let p = lo; p <= hi; p++) {
      if (BLACK.has(p % 12)) { g.fillStyle = '#0a0e1a'; g.fillRect(KB, yOf(p), pw, rowH); }
      if (p % 12 === 0) { g.fillStyle = '#26304d'; g.fillRect(KB, yOf(p) + rowH - 0.5, pw, 1); }
    }
    // bars and beats
    const bars = seen.parsed.bars, beatsPerBar = Number(seen.parsed.meter.split('/')[0]) || 4;
    for (let k = 0; k < bars.length; k++) {
      const b = bars[k], next = bars[k + 1] ?? seen.parsed.duration;
      if (next < t0 || b > t0 + span) continue;
      const x = px(b); g.fillStyle = '#2c3658'; g.fillRect(x, top, 1, bottom - top);
      g.fillStyle = '#18203a'; for (let q = 1; q < beatsPerBar; q++) g.fillRect(px(b + (next - b) * q / beatsPerBar), top, 1, bottom - top);
      g.fillStyle = '#7d88a8'; g.font = '10px Pretendard, "Malgun Gothic", sans-serif'; g.fillText(String(k + 1), x + 4, top - 8);
    }
    // the passage chosen for 다시 만들기
    const sel = regionRef.current;
    if (sel && sel.to > t0 && sel.from < t0 + span) {
      const x1 = Math.max(KB, px(sel.from)), x2 = Math.min(w, px(sel.to));
      g.fillStyle = 'rgba(255,196,110,0.08)'; g.fillRect(x1, top, x2 - x1, bottom - top);
      g.fillStyle = 'rgba(255,196,110,0.55)'; if (px(sel.from) >= KB) g.fillRect(px(sel.from), top, 1.5, bottom - top); if (px(sel.to) <= w) g.fillRect(px(sel.to) - 1.5, top, 1.5, bottom - top);
    }
    // sections on the header
    g.font = '600 10.5px Pretendard, "Malgun Gothic", sans-serif';
    for (const s of seen.parsed.sections) { const x = px(s.start); if (x < KB - 120 || x > w) continue; const label = s.name.toUpperCase(), lx = Math.max(KB, x); g.fillStyle = '#090c16'; g.fillRect(lx, 1, g.measureText(label).width + 12, HEAD - 2); g.fillStyle = '#ffcf8a'; g.fillRect(lx, 4, 2, 14); g.fillText(label, lx + 6, 15); }
    // notes
    const lit = new Map<number, string>();
    for (const voice of layered(seen.parsed.voices)) {
      const kind = kindOf(voice); if (hidden[kind]) continue; const c = COLORS[kind], soft = kind === 'acc';
      for (const n of voice.notes) {
        if (n.end < t0 || n.start > t0 + span) continue;
        const x = px(n.start), x2 = px(n.end), y = yOf(n.pitch) + 1, nh = Math.max(3, rowH - 2), on = n.start <= t && n.end > t;
        if (on) lit.set(n.pitch, kind);
        const grad = g.createLinearGradient(0, y, 0, y + nh); grad.addColorStop(0, c.top); grad.addColorStop(1, c.bottom);
        g.globalAlpha = (n.end < t ? 0.42 : on ? 1 : 0.86) * (soft ? 0.62 : 1);
        if (on) { g.shadowColor = c.glow; g.shadowBlur = 16; }
        g.fillStyle = grad; g.beginPath(); g.roundRect(x, y, Math.max(3, x2 - x - 1), nh, Math.min(4, nh / 2)); g.fill();
        g.shadowBlur = 0;
        if (on) { g.globalAlpha = 0.9; g.fillStyle = '#fff8e8'; g.fillRect(x, y, 2, nh); }
        g.globalAlpha = 1;
      }
    }
    // chord lane
    g.fillStyle = '#0e1220'; g.fillRect(KB, bottom, pw, CHORD); g.fillStyle = '#232b45'; g.fillRect(KB, bottom, pw, 1);
    g.font = '600 11px Pretendard, "Malgun Gothic", sans-serif';
    for (const c of seen.parsed.chords) {
      if (c.end < t0 || c.start > t0 + span) continue;
      const x = Math.max(KB + 2, px(c.start) + 2), x2 = Math.min(w - 2, px(c.end) - 2), on = c.start <= t && c.end > t; if (x2 - x < 8) continue;
      g.fillStyle = on ? '#3a2f1c' : '#161c2e'; g.strokeStyle = on ? '#e9b765' : '#2c3552';
      g.beginPath(); g.roundRect(x, bottom + 5, x2 - x, CHORD - 10, 5); g.fill(); g.stroke();
      g.fillStyle = on ? '#ffe2a8' : '#9aa4c0'; g.save(); g.beginPath(); g.rect(x, bottom, x2 - x, CHORD); g.clip(); g.fillText(c.text, x + 7, bottom + CHORD / 2 + 4); g.restore();
    }
    // bursts: every bar the playhead reaches flares across the roll; each note head that starts sparks in its colour
    const bursts = clock.current.bursts;
    for (let k = bursts.length - 1; k >= 0; k--) {
      const b = bursts[k], age = (frameMs - b.born) / (b.y === null ? 700 : 520); if (age >= 1) { bursts.splice(k, 1); continue; }
      const fade = 1 - age, ease = 1 - (1 - age) ** 3;
      g.save(); g.globalCompositeOperation = 'lighter';
      if (b.y === null) {
        const radius = 30 + ease * (bottom - top) * 0.75 * b.power, cy = (top + bottom) / 2;
        const glow = g.createRadialGradient(b.x, cy, 0, b.x, cy, radius); glow.addColorStop(0, `rgba(255,236,190,${0.42 * fade * b.power})`); glow.addColorStop(0.35, `rgba(255,190,110,${0.18 * fade * b.power})`); glow.addColorStop(1, 'rgba(255,170,90,0)');
        g.fillStyle = glow; g.fillRect(KB, top, pw, bottom - top);
        const beam = g.createLinearGradient(b.x - 14, 0, b.x + 14, 0); beam.addColorStop(0, 'rgba(255,220,160,0)'); beam.addColorStop(0.5, `rgba(255,246,225,${0.75 * fade})`); beam.addColorStop(1, 'rgba(255,220,160,0)');
        g.fillStyle = beam; g.fillRect(b.x - 14, top, 28, bottom - top);
        for (let i = 0; i < 26 * b.power; i++) {
          const a = rand(b.seed + i) * Math.PI * 2, d = ease * (60 + rand(b.seed + i * 7) * 150) * b.power, sx = b.x + Math.cos(a) * d, sy = cy + Math.sin(a) * d * 1.6;
          if (sy < top || sy > bottom) continue;
          g.fillStyle = `rgba(255,${200 + Math.round(rand(b.seed + i * 3) * 55)},170,${fade * 0.9})`; g.beginPath(); g.arc(sx, sy, 1.2 + rand(b.seed + i * 5) * 1.8 * fade, 0, Math.PI * 2); g.fill();
        }
      } else {
        const r = 6 + ease * 26;
        const ring = g.createRadialGradient(b.x, b.y, 0, b.x, b.y, r); ring.addColorStop(0, b.color + 'cc'); ring.addColorStop(0.5, b.color + '44'); ring.addColorStop(1, b.color + '00');
        g.globalAlpha = fade; g.fillStyle = ring; g.beginPath(); g.arc(b.x, b.y, r, 0, Math.PI * 2); g.fill();
        for (let i = 0; i < 7; i++) { const a = rand(b.seed + i) * Math.PI * 2, d = ease * (10 + rand(b.seed + i * 9) * 22); g.fillStyle = '#fff6e0'; g.beginPath(); g.arc(b.x + Math.cos(a) * d, b.y + Math.sin(a) * d, 1.3 * fade, 0, Math.PI * 2); g.fill(); }
      }
      g.restore();
    }
    // playhead
    const head = g.createLinearGradient(0, top, 0, bottom); head.addColorStop(0, '#ffe7b8'); head.addColorStop(1, '#ffb86e');
    if (headIn) {
      g.save(); g.shadowColor = '#ffc778'; g.shadowBlur = 12; g.fillStyle = head; g.fillRect(playX - 1, top - 4, 2, bottom - top + 4); g.restore();
      g.fillStyle = '#ffe2a8'; g.beginPath(); g.moveTo(playX - 5, top - 8); g.lineTo(playX + 5, top - 8); g.lineTo(playX, top - 2); g.fill();
    }
    // keyboard
    g.fillStyle = '#0b0e17'; g.fillRect(0, 0, KB, h);
    for (let p = lo; p <= hi; p++) {
      const y = yOf(p), black = BLACK.has(p % 12), kind = lit.get(p);
      g.fillStyle = kind ? COLORS[kind].key : black ? '#1a1f2f' : '#d9deea';
      if (kind) { g.save(); g.shadowColor = COLORS[kind].glow; g.shadowBlur = 14; }
      g.fillRect(black ? 18 : 2, y + 0.5, black ? KB - 22 : KB - 6, Math.max(1, rowH - 1));
      if (kind) g.restore();
      if (p % 12 === 0 && rowH >= 7) { g.fillStyle = kind ? '#3b2a12' : '#5d6680'; g.font = '9.5px Pretendard, sans-serif'; g.fillText(`C${Math.floor(p / 12) - 1}`, 6, y + rowH - 2); }
    }
    g.fillStyle = '#232b45'; g.fillRect(KB - 1, 0, 1, h);
    void NAMES;
  }, [seen, range, span, hidden]);

  // ---- Keyboard under the staff: the keys of the notes sounding now go down and glow in their voice's colour ----
  const drawKeys = useCallback((t: number, frameMs: number) => {
    const el = keys.current; if (!el || !seen) return;
    const dpr = window.devicePixelRatio || 1, w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr); }
    const g = el.getContext('2d'); if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const lo = Math.floor(range.lo / 12) * 12, hi = Math.ceil((range.hi + 1) / 12) * 12 - 1;
    const now = new Map<number, string>();
    if (isActive()) for (const voice of layered(seen.parsed.voices)) { const kind = kindOf(voice); for (const n of voice.notes) if (n.start <= t && n.end > t) now.set(n.pitch, kind); }
    const map = pressed.current;
    for (const [p, kind] of now) if (map.get(p)?.kind !== kind) map.set(p, { kind, at: frameMs });
    for (const p of [...map.keys()]) if (!now.has(p)) map.delete(p);
    const whites: number[] = []; for (let p = lo; p <= hi; p++) if (!BLACK.has(p % 12)) whites.push(p);
    const ww = w / whites.length, top = 6, kh = h - top - 2, bh = kh * 0.62;
    const xOfWhite = new Map(whites.map((p, i) => [p, i * ww]));
    g.fillStyle = '#05070d'; g.fillRect(0, 0, w, h);
    const rail = g.createLinearGradient(0, 0, 0, top); rail.addColorStop(0, '#1b2236'); rail.addColorStop(1, '#0b0f1a'); g.fillStyle = rail; g.fillRect(0, 0, w, top);
    for (const p of whites) {
      const x = xOfWhite.get(p)!, on = map.get(p), drop = on ? 2 : 0;
      const face = g.createLinearGradient(0, top, 0, top + kh);
      if (on) { const c = COLORS[on.kind]; face.addColorStop(0, c.top); face.addColorStop(1, c.bottom); }
      else { face.addColorStop(0, '#e9edf6'); face.addColorStop(0.85, '#cfd5e3'); face.addColorStop(1, '#aab2c4'); }
      if (on) { g.save(); g.shadowColor = COLORS[on.kind].glow; g.shadowBlur = 18; }
      g.fillStyle = face; g.beginPath(); g.roundRect(x + 0.75, top + drop, ww - 1.5, kh - drop, [0, 0, 4, 4]); g.fill();
      if (on) g.restore();
      if (on) { const age = Math.min(1, (frameMs - on.at) / 260); g.fillStyle = `rgba(255,250,235,${0.55 * (1 - age)})`; g.beginPath(); g.roundRect(x + 0.75, top + drop, ww - 1.5, kh - drop, [0, 0, 4, 4]); g.fill(); }
      if (p % 12 === 0 && ww >= 11) { g.fillStyle = on ? '#3b2410' : '#6b7286'; g.font = `${Math.min(10, ww * 0.55)}px Pretendard, sans-serif`; g.textAlign = 'center'; g.fillText(`C${Math.floor(p / 12) - 1}`, x + ww / 2, top + kh - 6); g.textAlign = 'start'; }
    }
    for (let p = lo; p <= hi; p++) {
      if (!BLACK.has(p % 12)) continue;
      const left = xOfWhite.get(p - 1); if (left === undefined) continue;
      const bw = ww * 0.62, x = left + ww - bw / 2, on = map.get(p), drop = on ? 2 : 0;
      const face = g.createLinearGradient(0, top, 0, top + bh);
      if (on) { const c = COLORS[on.kind]; face.addColorStop(0, c.top); face.addColorStop(1, c.bottom); }
      else { face.addColorStop(0, '#2a3044'); face.addColorStop(1, '#0e111b'); }
      g.save(); if (on) { g.shadowColor = COLORS[on.kind].glow; g.shadowBlur = 16; } else { g.shadowColor = '#000'; g.shadowBlur = 4; g.shadowOffsetY = 2; }
      g.fillStyle = face; g.beginPath(); g.roundRect(x, top + drop, bw, bh - drop, [0, 0, 3, 3]); g.fill(); g.restore();
    }
    const shade = g.createLinearGradient(0, top, 0, top + 10); shade.addColorStop(0, 'rgba(0,0,0,.45)'); shade.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = shade; g.fillRect(0, top, w, 10);
  }, [seen, range, isActive]);

  // One frame loop: reads the player, spawns bursts for bars and note heads just passed, draws the roll and moves
  // the staff cursor.
  useEffect(() => {
    if (!seen) return;
    let raf = 0;
    const tick = (frameMs: number) => {
      const t = position(), c = clock.current, prev = c.last, v = rollView.current, playing = isPlaying();
      const dt = v.frame ? Math.min(0.1, (frameMs - v.frame) / 1000) : 0; v.frame = frameMs;
      if (v.span !== span) { if (v.manual) v.t0 += (v.span - span) / 2; v.span = span; }
      if (playing && !v.playing && v.manual) refollow(t);
      v.playing = playing;
      if (!v.manual) { if (playing) v.at += (0.3 - v.at) * Math.min(1, dt * 0.8); v.t0 = t - v.at * span; }
      v.t0 = Math.max(-span, Math.min(duration, v.t0));
      if (view === 'roll' && rollScroll.current && rollSpacer.current) {
        const bar = rollScroll.current, pps = bar.clientWidth / span, want = (v.t0 + span) * pps;
        rollSpacer.current.style.width = `${Math.ceil((duration + 2 * span) * pps)}px`;
        if (Math.abs(bar.scrollLeft - want) > 1) { bar.scrollLeft = want; v.set = bar.scrollLeft; }
      }
      if (prev >= 0 && t > prev && t - prev < 0.25 && view === 'roll') {
        const box = rollBox.current, w = box?.clientWidth || 800, h = box?.clientHeight || 400, playX = KB + (t - v.t0) / span * (w - KB);
        const sectionAt = new Set(seen.parsed.sections.map(s => s.start.toFixed(2)));
        const onScreen = playX >= KB && playX <= w;
        if (onScreen) for (const b of seen.parsed.bars) if (b > prev && b <= t) c.bursts.push({ born: frameMs, x: playX, y: null, color: '#ffd38a', power: sectionAt.has(b.toFixed(2)) ? 1.35 : 1, seed: b * 31 });
        const { lo, hi } = range, rowH = (h - CHORD - HEAD) / (hi - lo + 1);
        if (onScreen) for (const voice of seen.parsed.voices) { const kind = kindOf(voice); if (hidden[kind] || kind === 'acc') continue; for (const n of voice.notes) if (n.start > prev && n.start <= t) c.bursts.push({ born: frameMs, x: playX, y: HEAD + (hi - n.pitch) * rowH + rowH / 2, color: COLORS[kind].glow, power: 1, seed: n.start * 97 + n.pitch }); }
        if (c.bursts.length > 120) c.bursts.splice(0, c.bursts.length - 120);
      }
      c.last = t;
      if (view === 'roll') drawRoll(t, frameMs, v.t0);
      else if (view === 'staff') {
        const s = staff.current, ms = unwarp(seen.sync, t) * 1000;
        // The note sounding in each voice: a held vocal note stays lit while the instrument line moves.
        const latest = new Map<string, number>();
        for (let i = 0; i < s.events.length && s.events[i].ms <= ms + 15; i++) for (const el of s.events[i].elements) { const v = /abcjs-v(\d+)/.exec(el.getAttribute('class') || '')?.[1] ?? '0'; latest.set(v, s.events[i].ms); }
        const want = latest.size && isActive() && (isPlaying() || t > 0) ? s.events.filter(e => e.elements.some(el => latest.get(/abcjs-v(\d+)/.exec(el.getAttribute('class') || '')?.[1] ?? '0') === e.ms)).flatMap(e => e.elements.filter(el => latest.get(/abcjs-v(\d+)/.exec(el.getAttribute('class') || '')?.[1] ?? '0') === e.ms)) : [];
        if (want.length !== s.lit.length || want.some((e, i) => e !== s.lit[i])) {
          for (const e of s.lit) e.classList.remove('score-playing', 'score-k-vocal', 'score-k-ins', 'score-k-acc');
          for (const e of want) e.classList.add('score-playing', `score-k-${seen.staffVoices?.[Number(/abcjs-v(\d+)/.exec(e.getAttribute('class') || '')?.[1] ?? 0)] ?? 'vocal'}`);
          s.lit = want;
          if (follow && want[0] && isPlaying()) { const box = staffBox.current, r = (want[0] as Element).getBoundingClientRect(), b = box?.getBoundingClientRect(); if (box && b && (r.top < b.top + 40 || r.bottom > b.bottom - 40)) box.scrollTo({ top: box.scrollTop + r.top - b.top - b.height * 0.3, behavior: 'smooth' }); }
        }
      }
      if (view === 'staff') drawKeys(t, frameMs);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const clockTimer = setInterval(() => setNow(position()), 250);
    return () => { cancelAnimationFrame(raf); clearInterval(clockTimer); };
  }, [seen, view, drawRoll, drawKeys, position, range, hidden, follow, isActive, isPlaying, span, duration, refollow]);

  // 피아노: the score's notes with their parts and the bars; 코드 반주 rings to the end of its chord (the sustain pedal).
  useEffect(() => {
    if (!score) return;
    const chords = score.parsed.chords, notes: PianoNote[] = score.parsed.voices.flatMap(v => { const part = kindOf(v) as PianoNote['part'];
      return v.notes.map(n => ({ pitch: n.pitch, start: n.start, end: n.end, part, ring: part === 'acc' ? Math.min(n.start + 4, Math.max(n.end, chords.find(c => c.start <= n.start + 1e-6 && c.end > n.start)?.end ?? n.end)) : undefined })); });
    piano().setNotes(notes, score.parsed.bars, score.parsed.meter, score.parsed.sections);
  }, [score, piano]);
  useEffect(() => { pianoRef.current?.setMuted(Object.keys(hidden).filter(k => hidden[k])); }, [hidden]);
  // The recording starting elsewhere (media keys) takes over from the piano or 원곡.
  useEffect(() => { if (active && playing && mode.current !== 'song') { pianoRef.current?.pause(); originRef.current?.pause(); mode.current = 'song'; setSource('song'); } }, [active, playing]);
  const switchSource = async (next: Source) => {
    if (next === mode.current || pianoLoading) return;
    const p = piano();
    // Leaving 원곡 for this song: its place and state carry over.
    if (mode.current === 'origin' && next === 'song') {
      const at = position(), wasPlaying = isPlaying(); originRef.current?.pause(); mode.current = 'song'; setSource('song');
      const el = live.current.audio(); if (live.current.active && el) { el.currentTime = at; if (wasPlaying) void el.play(); } else if (wasPlaying) seekTo(at); else pending.current = at;
      clock.current.last = -1; return;
    }
    if (next === 'origin') {
      const o = originEl(); if (!o) return;
      const at = position(), wasPlaying = isPlaying();
      if (mode.current === 'piano') p.pause(); else if (live.current.active && live.current.playing) live.current.audio()?.pause();
      mode.current = 'origin'; setSource('origin'); o.currentTime = at; if (wasPlaying) void o.play(); clock.current.last = -1; return;
    }
    if (next === 'piano') {
      const at = position(), wasPlaying = isPlaying();
      if (mode.current === 'origin') originRef.current?.pause(); else if (live.current.active && live.current.playing) live.current.audio()?.pause();
      mode.current = 'piano'; setSource('piano'); setPianoLoading(true);
      try { await p.load(); } catch { mode.current = 'song'; setSource('song'); notify('피아노 소리를 불러오지 못했습니다.'); return; } finally { setPianoLoading(false); }
      p.seek(at); if (wasPlaying) void p.play(at);
    } else {
      const at = p.time(), wasPlaying = p.playing; p.pause(); mode.current = 'song'; setSource('song');
      const el = live.current.audio();
      if (live.current.active && el) { el.currentTime = at; if (wasPlaying) void el.play(); }
      else if (wasPlaying) seekTo(at); else pending.current = at;
    }
    clock.current.last = -1;
  };

  // ---- Staff ------------------------------------------------------------------------------------------------
  useEffect(() => {
    const box = staffBox.current, sheet = staffSheet.current; if (!seen || view !== 'staff' || !box || !sheet) return;
    const render = () => {
      const width = Math.max(560, box.clientWidth - 40);
      // abcjs sets an inline height on the element it draws into: it draws into the sheet, the box scrolls.
      const visual = abcjs.renderAbc(sheet, seen.staffAbc ?? seen.abc, { add_classes: true, staffwidth: width, wrap: { minSpacing: 1.6, maxSpacing: 2.6, preferredMeasuresPerLine: width > 1000 ? 5 : 4 }, foregroundColor: '#dfe4f3', selectionColor: '#ffc46e', paddingtop: 12, paddingbottom: 24, paddingleft: 12, paddingright: 12,
        // abcjs finds the note nearest the pointer (glyphs are thin): play from that note.
        clickListener: (elem: any) => { const ms = staff.current.byChar.get(elem?.startChar); if (ms !== undefined) seekScore.current(ms / 1000); } })[0];
      const timing = new abcjs.TimingCallbacks(visual, {});
      const events = (timing.noteTimings || []).filter(e => e.type === 'event' && e.elements?.length).map(e => ({ ms: e.milliseconds, elements: (e.elements || []).flat() as Element[] }));
      // A clicked note is found by its place in the ABC text (abcjs gives the click its startChar).
      const byChar = new Map<number, number>(); for (const e of timing.noteTimings || []) for (const c of [e.startChar, ...(e.startCharArray || [])]) if (typeof c === 'number' && !byChar.has(c)) byChar.set(c, e.milliseconds);
      staff.current = { events, byChar, lit: [] };
    };
    render();
    let last = box.clientWidth; const ro = new ResizeObserver(() => { if (Math.abs(box.clientWidth - last) > 40) { last = box.clientWidth; render(); } }); ro.observe(box);
    return () => ro.disconnect();
  }, [seen, view]);
  // Score seconds (a clicked note) → the song's time through the alignment.
  const seekScore = useRef((_s: number) => {});
  seekScore.current = (s: number) => {
    const knots = seen?.sync; let t = s;
    if (knots?.length) { t = s + knots[0][1] - knots[0][0]; for (let k = 1; k < knots.length; k++) { if (s <= knots[k][0]) { const [s0, a0] = knots[k - 1], [s1, a1] = knots[k]; t = s1 > s0 ? a0 + (s - s0) * (a1 - a0) / (s1 - s0) : a1; break; } if (k === knots.length - 1) t = s + knots[k][1] - knots[k][0]; } }
    seekTo(t);
  };

  const rollClick = (event: React.MouseEvent) => {
    const box = rollBox.current; if (!box) return; const r = box.getBoundingClientRect(), x = event.clientX - r.left;
    if (x < KB) return; seekTo(rollView.current.t0 + (x - KB) / (r.width - KB) * span);
  };

  // The scrollbar under the roll and the wheel over it move the view only, never the playback.
  const rollScrolled = () => {
    const bar = rollScroll.current, v = rollView.current; if (!bar || Math.abs(bar.scrollLeft - v.set) <= 1) return;
    v.manual = true; v.t0 = bar.scrollLeft / (bar.clientWidth / span) - span; v.set = bar.scrollLeft; setRollManual(true);
  };
  useEffect(() => {
    const box = rollBox.current; if (!box || view !== 'roll') return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const d = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * (event.deltaMode === 1 ? 16 : 1), v = rollView.current;
      v.manual = true; v.t0 = Math.max(-span, Math.min(duration, v.t0 + d * span / Math.max(1, box.clientWidth - KB))); setRollManual(true);
    };
    box.addEventListener('wheel', wheel, { passive: false }); return () => box.removeEventListener('wheel', wheel);
  }, [view, span, duration, score]);

  const exportAs = async (format: 'abc' | 'mid' | 'pdf') => {
    if (!seen || exporting) return; setExporting(format);
    try {
      let svg: string[] | undefined;
      if (format === 'pdf') {
        const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-10000px;top:0;width:760px;'; document.body.appendChild(host);
        try { abcjs.renderAbc(host, seen.staffAbc ?? seen.abc, { oneSvgPerLine: true, staffwidth: 700, wrap: { minSpacing: 1.6, maxSpacing: 2.6, preferredMeasuresPerLine: 4 }, foregroundColor: '#111111', paddingtop: 6, paddingbottom: 6 }); svg = [...host.querySelectorAll('svg')].map(s => { s.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); return s.outerHTML; }); }
        finally { host.remove(); }
      }
      const p = seen.parsed;
      const saved = await call('exportScore', { trackId: seenTrack.id, format, svg, meta: `${p.key} · ${p.meter} · ♩=${p.bpm} · ${seen.engine}` });
      if (saved?.fileName) notify(`${saved.fileName} 파일로 내보냈습니다.`);
    } catch (err: any) { notify(err?.message || '악보를 내보내지 못했습니다.'); }
    finally { setExporting(''); }
  };
  // 구간 듣기: from one bar before the passage.
  const listenRegion = () => {
    if (!shown || !seen) return; const at = toSeen(shown), { from } = regionTimes(seenBars, seen.parsed.duration, at), lead = at.start > 0 ? from - seenBars[at.start - 1] : 0;
    seekTo(Math.max(0, from - lead)); if (!isPlaying()) setTimeout(() => { if (!isPlaying()) togglePlay(); }, 60);
  };
  const remake = async () => {
    if (!score?.retake?.available || submitting) return;
    setSubmitting(true);
    try {
      if (score.retake.engine === 'yue2') await call('retakeTrack', { trackId: track.id });
      else { if (!shown) return; await call('retakeTrack', { trackId: track.id, mode: retakeMode, startBar: retakeMode === 'score' ? scoreStart : shown.start, endBar: tail ? null : shown.end, ...(chosen.length ? { targets: chosen } : {}) }); }
      dismissDone(); await onQueued();
    } catch (err: any) { notify(err?.message || '다시 만들기를 등록하지 못했습니다.'); }
    finally { setSubmitting(false); }
  };
  const applyCopy = async () => {
    if (!score?.retake?.copy?.available || submitting || !copyChosen.length) return;
    setSubmitting(true);
    try { await call('retakeTrack', { trackId: track.id, mode: 'copy', targets: copyChosen }); dismissDone(); await onQueued(); }
    catch (err: any) { notify(err?.message || '등록하지 못했습니다.'); }
    finally { setSubmitting(false); }
  };
  // While this song is made again its window stays usable: the bar shows the job, the song can be played meanwhile.
  const job = making.find(row => row.trackId === track.id) || null;
  const cancelJob = async () => {
    if (!job || stopping) return; setStopping(String(job.id));
    try { await call('cancelJob', { id: job.id }); await onQueued(); } catch (err: any) { notify(err?.message || '취소하지 못했습니다.'); }
    finally { setStopping(''); }
  };
  const goVersion = (id: string) => { if (id === track.id) return; const at = position(), on = isPlaying(); pianoRef.current?.pause(); originRef.current?.pause(); openVersion(id, at, on); };
  // 새 버전 듣기: its new passage, from one bar before.
  const hearDone = () => {
    if (!done || !score) return; const k = shown?.start ?? 0, at = shown ? bars[Math.max(0, k - 1)] ?? 0 : 0;
    pianoRef.current?.pause(); originRef.current?.pause(); openVersion(done.trackId, at, true);
  };
  const copyAbc = async () => { if (!seen) return; try { await call('copyText', { text: seen.abc }); notify('ABC 악보를 복사했습니다.'); } catch { notify('복사하지 못했습니다.'); } };

  const onAir = source !== 'song' || active || pending.current > 0, sounding = source === 'piano' ? !!pianoRef.current?.playing : source === 'origin' ? !!originRef.current && !originRef.current.paused : active && playing;
  const rt = score?.retake, regionInfo = shown && score ? regionTimes(bars, score.parsed.duration, shown) : null, names = shown && score ? regionSections(bars, score.parsed.sections, score.parsed.duration, shown) : [];
  // The sections of the passage's kind when the selection is one whole section (이 구간만).
  const own = shown && !tail && rt?.engine === 'ace' ? rt.sections?.find(x => x.start === shown.start && x.end === shown.end) : undefined;
  const group = own ? rt!.sections!.filter(x => x.kind === own.kind) : [];
  const others = group.filter(x => x !== own), chosen = group.length > 1 ? (picked ?? (retakeMode === 'score' ? others.map(x => x.start) : [])).filter(b => others.some(x => x.start === b)) : [];
  const offer = rt?.copy, copyChosen = offer ? (copyPicked ?? offer.others.map(x => x.start)).filter(b => offer.others.some(x => x.start === b)) : [];
  const offerShown = !!offer && !retakeOwn && (!shown || (!tail && shown.start === offer.passage.start && shown.end === offer.passage.end) || !(rt?.engine === 'ace' && rt.available));
  const also: Region[] = chosen.length ? others.filter(x => chosen.includes(x.start)) : offerShown ? offer!.others.filter(x => copyChosen.includes(x.start)) : (track.retake?.copies ?? []).filter((x: any) => Number.isInteger(x.start) && Number.isInteger(x.end));
  const originName = versions.find(v => v.id === origin?.id)?.label.split(' · ')[0] || '원곡';
  const p = seen?.parsed, current = p ? [...p.sections].reverse().find(s => s.start <= now) : undefined, chord = p?.chords.find(c => c.start <= now && c.end > now);
  const counts = p ? Object.fromEntries(p.voices.map(v => [kindOf(v), kindOf(v) === 'acc' ? `${p.accompanimentChords ?? 0}코드` : `${v.notes.length}음`])) : {};
  return <section className="modal score-viewer" role="dialog" aria-modal="true" aria-labelledby="score-heading" onClick={event => event.stopPropagation()}>
    <div className="modal-title"><div><span className="eyebrow">SCORE</span><h2 id="score-heading">악보 보기</h2></div>
      {(versions.length > 1 || making.length > 0) && <div className="score-versions" role="group" aria-label="원곡과 다시 만든 버전">
        {versions.map(v => <button key={v.id} className={`${v.id === track.id ? 'active' : ''}${done?.trackId === v.id ? ' fresh' : ''}`} aria-pressed={v.id === track.id} title={v.title} onClick={() => goVersion(v.id)}>{v.label}</button>)}
        {making.map(j => <button key={j.id} className="making" title={`${j.title} · 만들고 있는 버전`} onClick={() => goVersion(String(j.trackId))}><i className="score-dot" aria-hidden="true" />{j.status === 'queued' ? '대기 중' : '만드는 중'}{Number.isFinite(j.progress) ? ` ${Math.round(j.progress)}%` : ''}</button>)}
      </div>}
      <button title="악보 닫기" onClick={onClose}>{icon('close')}</button></div>
    <div className="score-head">
      <div className="mastering-source">{artwork}<div><strong>{String(seenTrack.title ?? '')}</strong><span>{p ? `${seen?.engine} 악보 · ${p.key} · ${p.meter} · ♩=${p.bpm} · 마디 ${p.bars.length}` : '악보를 불러오는 중입니다'}</span></div></div>
      <div className="score-export" role="group" aria-label="악보 내보내기"><span>내보내기</span>
        {(['abc', 'mid', 'pdf'] as const).map(f => <button key={f} className="secondary" disabled={!score || !!exporting} onClick={() => void exportAs(f)}>{exporting === f ? '저장 중…' : { abc: 'ABC 파일', mid: 'MIDI 파일', pdf: 'PDF 악보' }[f]}</button>)}
      </div>
    </div>
    <div className="score-toolbar">
      <div className="score-transport">
        <div className="studio-seg score-source" role="group" aria-label="들을 소리">
          <button className={source === 'song' ? 'active' : ''} disabled={!score || pianoLoading} onClick={() => void switchSource('song')} title={origin ? '다시 만든 이 곡을 재생합니다' : '원곡 음원을 재생합니다'}>{origin ? '새 버전' : '원곡'}</button>
          {origin && <button className={source === 'origin' ? 'active' : ''} disabled={!score || pianoLoading || !origin.audioUrl} onClick={() => void switchSource('origin')} title={`다시 만들기 전의 「${String(origin.title ?? '')}」을 같은 위치에서 재생하고 그 악보를 보여 줍니다`}>{originName}</button>}
          <button className={source === 'piano' ? 'active' : ''} disabled={!score || pianoLoading || !PianoPlayer.available()} onClick={() => void switchSource('piano')} title="보컬 없이 악보를 피아노로 연주합니다">{pianoLoading ? '불러오는 중' : '피아노'}</button>
        </div>
        <button className="studio-play" disabled={!score || pianoLoading} onClick={togglePlay} title={sounding ? '일시정지 (Space)' : '재생 (Space)'} aria-label={sounding ? '일시정지' : '재생'}>{icon(sounding ? 'pause' : 'play', 16)}</button>
        <span className="score-time">{time(onAir ? now : 0)} / {time(duration)}</span>
        <input type="range" className="score-seek" min={0} max={Math.max(1, duration)} step={0.1} value={onAir ? Math.min(now, duration) : 0} disabled={!score} aria-label="재생 위치" onChange={event => seekTo(Number(event.target.value))} />
        <span className="score-now">{current && <b>{current.name}</b>}{chord && <em>{chord.text}</em>}</span>
      </div>
      <div className="studio-seg" role="group" aria-label="악보 보기 방식">
        <button className={view === 'roll' ? 'active' : ''} disabled={!score} onClick={() => setView('roll')}>피아노 롤</button>
        <button className={view === 'staff' ? 'active' : ''} disabled={!score} onClick={() => setView('staff')}>오선보</button>
        <button className={view === 'abc' ? 'active' : ''} disabled={!score} onClick={() => setView('abc')}>ABC</button>
      </div>
    </div>
    {score && view !== 'abc' && <ScoreRegion bars={seenBars} sections={seen!.parsed.sections} duration={seen!.parsed.duration} now={onAir ? now : 0} region={shown && toSeen(shown)} also={also.map(toSeen)} disabled={submitting}
      onRegion={picked => { if (!picked) { setRegion(null); return; } const next = fromSeen(picked); if (tail && next.end < bars.length) setTail(false); setRegion(next); }} onSeek={seekTo} />}
    {score && view !== 'abc' && rt && <div className={`score-retake${job || done ? '' : (shown && rt.engine === 'ace' && rt.available) || (offerShown && offer!.available) ? '' : ' idle'}`} role="group" aria-label="구간 다시 만들기">
      {job ? <>
        <div className="score-retake-what" role="status"><b>{`${job.retake?.what || (job.retake?.mode === 'melody' ? '곡 전체' : '선택한 구간')} ${job.status === 'queued' ? '다시 만들기 · 차례를 기다리는 중' : '다시 만드는 중'}`}</b><span>{job.status === 'queued' ? '앞선 작업이 끝나면 바로 시작합니다.' : `${job.stage || '준비 중'} · 경과 ${time(Math.max(0, (Date.now() - new Date(job.startedAt || job.createdAt).getTime()) / 1000))}.`} 그동안 이 곡을 들으셔도 되고, 창을 닫아도 계속 만듭니다.</span></div>
        <div className={`score-making${job.status === 'running' && Number.isFinite(job.progress) ? '' : ' waiting'}`} role="progressbar" aria-label="다시 만들기 진행" aria-valuemin={0} aria-valuemax={100} {...(Number.isFinite(job.progress) ? { 'aria-valuenow': Math.round(job.progress) } : {})}><i style={Number.isFinite(job.progress) ? { width: `${job.progress}%` } : undefined} /></div>
        {shown && <button className="secondary" onClick={listenRegion} title="바꾸기 전의 소리를 한 마디 앞부터 재생합니다">{icon('play', 14)}구간 듣기</button>}
        <button className="secondary" disabled={!!stopping} onClick={() => void cancelJob()} title="만들던 버전을 버립니다. 이 곡은 그대로입니다.">{stopping ? '취소하는 중' : '만들기 취소'}</button>
      </> : done ? <>
        <div className="score-retake-what" role="status"><b>{`새 버전이 완성되었습니다 · ${done.label}`}</b><span>이 곡은 그대로 있습니다. 위의 버전 버튼으로 언제든 바꿔 들을 수 있습니다.</span></div>
        <button className="primary" onClick={hearDone} title="바뀐 구간의 한 마디 앞부터 재생합니다">{icon('play', 14)}새 버전 듣기</button>
        <button className="secondary" onClick={dismissDone} title="이 곡에 머물러 다른 구간을 고릅니다">다른 구간 고르기</button>
      </> : !offerShown && shown && rt.engine === 'ace' && rt.available && regionInfo ? <>
        <div className="score-retake-what"><b>{names.join(' · ') || '선택한 구간'}{chosen.length ? ` 외 같은 구간 ${chosen.length}곳` : ''}</b><span>마디 {shown.start + 1}–{shown.end} · {time(regionInfo.from)}–{time(regionInfo.to)}{retakeMode === 'score' && scoreStart !== shown.start ? ` · 멜로디는 ${scoreStart + 1}마디(악보 줄의 시작)부터 다시 씁니다` : ''}</span></div>
        <div className="studio-seg" role="group" aria-label="다시 만들 범위">
          <button className={!tail ? 'active' : ''} onClick={() => setTail(false)} disabled={shown.end >= bars.length && !region} title="고른 마디만 새로 만들고, 그 뒤는 원곡 그대로 이어 붙입니다">이 구간만</button>
          <button className={tail ? 'active' : ''} onClick={() => setTail(true)} title="고른 마디부터 곡 끝까지 새로 만듭니다">여기부터 끝까지</button>
        </div>
        {group.length > 1 && <div className="score-parts" role="group" aria-label={`함께 바꿀 ${own!.name.toUpperCase()}`}>
          <span>{own!.name.toUpperCase()}</span>
          {group.map((x, k) => x === own
            ? <button key={x.start} className="active own" aria-pressed="true" disabled title={`고른 구간 · 마디 ${x.start + 1}–${x.end}`}>{nth(k)}</button>
            : <button key={x.start} className={chosen.includes(x.start) ? 'active' : ''} aria-pressed={chosen.includes(x.start)} disabled={submitting}
                title={`${x.name.toUpperCase()} ${nth(k)} · 마디 ${x.start + 1}–${x.end} · ${chosen.includes(x.start) ? '함께 바꿉니다' : '그대로 둡니다'}${retakeMode === 'score' ? ' (같은 새 멜로디로 다시 부릅니다)' : ' (소리만 새로 만듭니다)'}`}
                onClick={() => setPicked(chosen.includes(x.start) ? chosen.filter(b => b !== x.start) : [...chosen, x.start])}>{nth(k)}</button>)}
        </div>}
        <div className="studio-seg" role="group" aria-label="다시 만드는 방식">
          <button className={retakeMode === 'audio' ? 'active' : ''} onClick={() => setRetakeMode('audio')} title="멜로디(악보)는 그대로 두고 연주와 노래만 새로 만듭니다">멜로디 유지 · 소리만 새로</button>
          <button className={retakeMode === 'score' ? 'active' : ''} onClick={() => setRetakeMode('score')} title="고른 마디부터 멜로디(악보)를 새로 쓰고 소리도 새로 만듭니다">멜로디도 새로</button>
        </div>
        <button className="secondary" onClick={listenRegion} title="한 마디 앞부터 재생합니다">{icon('play', 14)}구간 듣기</button>
        <button className="primary" disabled={!rt.available || submitting} title={rt.available ? `새 버전으로 저장합니다. 원곡은 그대로 남습니다.${chosen.length && retakeMode === 'score' ? ' 같은 구간까지 새 멜로디로 다시 불러 1–2분 더 걸립니다.' : ''}` : rt.reason} onClick={() => void remake()}>{submitting ? '시작하는 중' : '다시 만들기'}</button>
        <button className="secondary" onClick={() => setRegion(null)} title="선택 해제 (Esc)">선택 해제</button>
      </> : offerShown ? <>
        <div className="score-retake-what"><b>{`새 ${offer!.others[0].name.toUpperCase()} ${offer!.sound ? '연주' : '멜로디'}를 다른 ${offer!.others[0].name.toUpperCase()}에도 넣기`}</b><span>{!offer!.available ? offer!.reason : offer!.sound ? '이 버전의 새 연주에서 고른 구간을 가져와 넣습니다. 나머지는 이 버전 그대로입니다.' : '고른 구간을 이 버전의 새 멜로디로 다시 불러 이어 붙입니다. 나머지는 이 버전 그대로입니다.'}</span></div>
        <div className="score-parts" role="group" aria-label="적용할 구간">
          <span>{offer!.others[0].name.toUpperCase()}</span>
          {[{ ...offer!.passage, own: true }, ...offer!.others.map(x => ({ ...x, own: false }))].sort((x, y) => x.start - y.start).map((x, k) => x.own
            ? <button key={x.start} className="active own" aria-pressed="true" disabled title={`새 ${offer!.sound ? '연주' : '멜로디'} · 마디 ${x.start + 1}–${x.end}`}>{nth(k)}</button>
            : <button key={x.start} className={copyChosen.includes(x.start) ? 'active' : ''} aria-pressed={copyChosen.includes(x.start)} disabled={submitting || !offer!.available}
                title={`마디 ${x.start + 1}–${x.end} · ${copyChosen.includes(x.start) ? `새 ${offer!.sound ? '연주' : '멜로디'}로 바꿉니다` : '그대로 둡니다'}`}
                onClick={() => setCopyPicked(copyChosen.includes(x.start) ? copyChosen.filter(b => b !== x.start) : [...copyChosen, x.start])}>{nth(k)}</button>)}
        </div>
        {shown && <button className="secondary" onClick={listenRegion} title="한 마디 앞부터 재생합니다">{icon('play', 14)}구간 듣기</button>}
        <button className="primary" disabled={!offer!.available || submitting || !copyChosen.length} title={offer!.available ? '새 곡으로 저장합니다. 이 버전과 원곡은 그대로 남습니다.' : offer!.reason} onClick={() => void applyCopy()}>{submitting ? '시작하는 중' : `다른 ${offer!.others[0].name.toUpperCase()}에도 적용`}</button>
        {rt.engine === 'ace' && rt.available && shown && <button className="secondary" onClick={() => setRetakeOwn(true)} title="이 버전에서 이 구간을 또 새로 만듭니다">이 구간 다시 만들기</button>}
      </> : <>
        <span className="score-retake-note">{rt.engine === 'yue2' && rt.available ? 'YuE2로 만든 곡은 구간을 골라 다시 만들 수 없습니다. 같은 악보로 곡 전체를 새로 만들 수 있습니다.' : !rt.available ? rt.reason : '구간 이름을 누르거나 마디를 끌어서 다시 만들 구간을 고르세요.'}</span>
        {rt.engine === 'yue2' && rt.available && <button className="primary" disabled={submitting} onClick={() => void remake()} title="원곡은 그대로 두고, 같은 악보(멜로디)로 곡 전체를 새로 만듭니다">{submitting ? '시작하는 중' : '같은 멜로디로 다시 생성'}</button>}
        {!rt.available && shown && <button className="secondary" onClick={listenRegion} title="한 마디 앞부터 재생합니다">{icon('play', 14)}구간 듣기</button>}
      </>}
      {track.retakeFromId && !job && !done && <button className="secondary" onClick={() => void discard(String(track.id))} title="다시 만든 이 버전을 휴지통으로 옮깁니다">이 버전 버리기</button>}
    </div>}
    <div className="score-sub">
      {view === 'roll' && <>
        <div className="score-legend">{(['vocal', 'ins', 'acc'] as const).filter(k => counts[k]).map(k => <button key={k} className={`score-chip ${k}${hidden[k] ? ' off' : ''}`} aria-pressed={!hidden[k]} title={k === 'acc' ? '악보의 코드로 만든 아르페지오 반주입니다. 실제 연주된 음과 다를 수 있습니다.' : undefined} onClick={() => setHidden(h => ({ ...h, [k]: !h[k] }))}>{COLORS[k].label}<small>{counts[k]}</small></button>)}</div>
        <div className="score-sub-right">
          {rollManual && <button className="secondary score-follow-back" onClick={() => refollow(position(), 0.3)}>재생 위치로</button>}
          <div className="studio-seg" role="group" aria-label="보이는 길이">{SPANS.map(s => <button key={s} className={span === s ? 'active' : ''} onClick={() => setSpan(s)}>{s}초</button>)}</div>
        </div>
      </>}
      {view === 'staff' && <><span className="score-hint">음표를 누르면 그 자리부터 재생합니다.{counts.acc ? ' 맨 아래 「코드 반주」는 악보의 코드로 만든 아르페지오입니다.' : ''}</span><label className="score-follow"><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} />재생 위치 따라가기</label></>}
      {view === 'abc' && <><span className="score-hint">엔진이 곡을 만들기 전에 쓴 악보 원문입니다.</span><button className="secondary" disabled={!score} onClick={() => void copyAbc()}>{icon('copy', 15)}복사</button></>}
    </div>
    <div className="score-body">
      {view === 'roll' && <div className="score-roll"><div ref={rollBox} className="score-roll-canvas" onClick={rollClick}><canvas ref={canvas} /></div><div ref={rollScroll} className="score-roll-scroll" onScroll={rollScrolled} aria-label="악보 넘겨 보기"><div ref={rollSpacer} /></div></div>}
      {view === 'staff' && <><div ref={staffBox} className="score-staff"><div ref={staffSheet} /></div><canvas ref={keys} className="score-keys" aria-hidden="true" /></>}
      {view === 'abc' && score && <pre className="score-abc">{seen!.abc}</pre>}
      {!score && <div className="studio-overlay">{error ? <span className="error">{error}</span> : <><span className="studio-spinner" aria-hidden="true" /><span>악보를 읽고 음원과 시간을 맞추고 있습니다</span><small>처음 열 때만 몇 초 걸립니다</small></>}</div>}
    </div>
    {seen?.syncNote && <p className="score-note">{seen.syncNote}</p>}
  </section>;
}
