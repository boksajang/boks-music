import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

// Mastering window: the song's spectrum with what AI artifact reduction (red) and de-essing (amber) take away,
// continuous A/B preview from any point to the end of the song, knobs for both, then the loudness settings. Maps come from the main process
// (engines/mastering_clean.py) as uint8 files: rows = log-frequency bands from 30 Hz up, columns = time.

export const DEESS_BANDS = [3500, 5000, 7000, 10000, 14000];
export type CleanOptions = { enabled: boolean; auto: boolean; haze: number; grain: number; flap: number; loHz: number };
export type DeessOptions = { enabled: boolean; auto: boolean; sensitivity: number; bands: number[] };
export type MasteringOptions = { targetLufs: number; truePeak: number; character: string; clean: CleanOptions; deess: DeessOptions };
export const cleanDefaults: Pick<MasteringOptions, 'clean' | 'deess'> = {
  clean: { enabled: true, auto: true, haze: 0.5, grain: 0.5, flap: 0.5, loHz: 4500 },
  deess: { enabled: true, auto: true, sensitivity: 0.5, bands: [0.35, 0.55, 0.55, 0.4, 0.25] },
};
type Session = { available: boolean; reason?: string; sessionId?: string; fs?: number; rows?: number; cols?: number; secondsPerCol?: number; edgesHz?: number[]; duration?: number; auto?: { haze: number; grain: number; flap: number }; autoDeess?: { bands: number[]; sensitivity: number }; deess?: boolean };
type Maps = { art: Uint8Array; ess: Uint8Array; bands: Uint8Array; need: Uint8Array };
type View = 'all' | 'artifact' | 'deess';
type Geo = { gutter: number; pw: number; specH: number; lanes: boolean; lanesTop: number; laneH: number; axisY: number };
type Stats = { name: string; highDb: number; artifact: { meanDb: number; maxDb: number; highDb: number }; deess: { meanDb: number; maxDb: number; highDb: number }; deessBands: { hz: number; activeSeconds: number; maxDb: number }[]; fc: number | null };
type Props = {
  track: { id?: unknown; title?: unknown }; artwork: ReactNode; icon: (name: string, size?: number) => ReactNode;
  initial: MasteringOptions; disabled: boolean; submitting: boolean;
  /** The user chose de-essing for this mastering (it needs the song's separated vocal); false turns it off entirely. */
  deess: boolean;
  call: (method: string, payload?: unknown) => Promise<any>; pauseMain: () => void;
  onSubmit: (options: MasteringOptions) => void; onClose: () => void;
};

const CHUNK_SECONDS = 15; // the preview streams the song in rendered chunks that join sample for sample
const pct = (v: number) => `${Math.round(v * 100)}%`;
const khz = (hz: number) => `${(hz / 1000).toFixed(hz % 1000 ? 1 : 0)} kHz`;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const db = (v: number) => `${v > 0.05 ? '+' : ''}${v.toFixed(1).replace('-', '−')} dB`;
const timeT = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const hzLabel = (hz: number) => hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${Math.round(hz)} Hz`;
const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Spectrum brightness → navy / blue-grey / white (Boks Breath's colours). */
const LUT = (() => {
  const stops: [number, number[]][] = [[0, [5, 7, 11]], [0.28, [12, 28, 54]], [0.55, [36, 82, 140]], [0.8, [112, 162, 214]], [1, [226, 236, 250]]];
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const v = i / 255; let k = 0;
    while (k < stops.length - 2 && v > stops[k + 1][0]) k++;
    const [a, ca] = stops[k], [b, cb] = stops[k + 1], u = clamp((v - a) / (b - a), 0, 1);
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = ca[c] + (cb[c] - ca[c]) * u;
  }
  return lut;
})();
const RED = [255, 70, 52], AMBER = [255, 182, 54];
const OVERLAY_DB = 12, MIN_SPAN = 1.5, HIGH_FROM = 1500, LANE_ORDER = [4, 3, 2, 1, 0];
/** Where each de-ess band is the main one: between the geometric midpoints of the neighbouring centres. */
const BAND_ZONES = DEESS_BANDS.map((c, i) => [i ? Math.sqrt(DEESS_BANDS[i - 1] * c) : c * 2 ** -0.25, i < DEESS_BANDS.length - 1 ? Math.sqrt(c * DEESS_BANDS[i + 1]) : 24000]);
/** Spectrum on top; in the de-ess view five gain-reduction lanes (highest band on top) share its time axis. */
const geometry = (w: number, h: number, lanes: boolean): Geo => {
  const gutter = 46, axisY = h - 20, pw = Math.max(1, w - gutter);
  if (!lanes) return { gutter, pw, specH: axisY, lanes, lanesTop: axisY, laneH: 0, axisY };
  const lanesH = clamp(Math.round(axisY * 0.38), 80, 150);
  return { gutter, pw, specH: axisY - lanesH - 6, lanes, lanesTop: axisY - lanesH, laneH: lanesH / DEESS_BANDS.length, axisY };
};
const freqRange = (s: Session, freq: 'full' | 'high') => {
  const e = s.edgesHz!, rows = s.rows!;
  let r0 = 0; if (freq === 'high') while (r0 < rows - 8 && e[r0 + 1] <= HIGH_FROM) r0++;
  return { r0, fLo: e[r0], fHi: e[rows] };
};

/** A knob: drag up/down, wheel or arrow keys; double-click returns to the default. */
function Knob({ label, sub, value, onChange, format = pct, min = 0, max = 1, step = 0.01, fallback, disabled, meter, onActive }: { label: string; sub?: string; value: number; onChange: (v: number) => void; format?: (v: number) => string; min?: number; max?: number; step?: number; fallback: number; disabled?: boolean; meter?: number; onActive?: (on: boolean) => void }) {
  const drag = useRef<{ y: number; v: number } | null>(null);
  const set = (v: number) => onChange(clamp(Math.round(v / step) * step, min, max));
  const u = (value - min) / (max - min), a0 = -135, a = a0 + 270 * u;
  const arc = (from: number, to: number) => { const p = (d: number) => [22 + 16 * Math.sin(d * Math.PI / 180), 22 - 16 * Math.cos(d * Math.PI / 180)]; const [x0, y0] = p(from), [x1, y1] = p(to); return `M${x0} ${y0} A16 16 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`; };
  return <div className={`knob${disabled ? ' disabled' : ''}`} onPointerEnter={() => onActive?.(true)} onPointerLeave={() => onActive?.(false)} onFocus={() => onActive?.(true)} onBlur={() => onActive?.(false)}>
    <span className="knob-value">{format(value)}</span>
    <svg width="44" height="44" viewBox="0 0 44 44" role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={format(value)} aria-disabled={disabled}
      onPointerDown={event => { if (disabled) return; (event.target as Element).setPointerCapture(event.pointerId); drag.current = { y: event.clientY, v: value }; }}
      onPointerMove={event => { if (!drag.current) return; set(drag.current.v + (drag.current.y - event.clientY) / 160 * (max - min) * (event.shiftKey ? 0.2 : 1)); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onWheel={event => { if (disabled) return; set(value + (event.deltaY < 0 ? 1 : -1) * step * (event.shiftKey ? 1 : 2)); }}
      onKeyDown={event => { if (disabled) return; const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key]; if (d) { event.preventDefault(); set(value + d * step * (event.shiftKey ? 5 : 1)); } else if (event.key === 'Home') set(min); else if (event.key === 'End') set(max); }}
      onDoubleClick={() => { if (!disabled) set(fallback); }}>
      <path d={arc(a0, 135)} className="knob-track" />
      {u > 0.005 && <path d={arc(a0, a)} className="knob-fill" />}
      <circle cx="22" cy="22" r="11.5" className="knob-cap" />
      <line x1="22" y1="22" x2={22 + 9 * Math.sin(a * Math.PI / 180)} y2={22 - 9 * Math.cos(a * Math.PI / 180)} className="knob-pointer" />
    </svg>
    {meter !== undefined && <span className="knob-meter" title="재생 위치에서 줄이는 양"><i style={{ width: `${clamp(meter, 0, 1) * 100}%` }} /></span>}
    <span className="knob-label">{label}</span>{sub && <span className="knob-sub">{sub}</span>}
  </div>;
}

export function MasteringStudio({ track, artwork, icon, initial, disabled, submitting, deess: deessChosen, call, pauseMain, onSubmit, onClose }: Props) {
  const [options, setOptions] = useState<MasteringOptions>(() => ({ ...initial, clean: { ...cleanDefaults.clean, ...initial.clean }, deess: { ...cleanDefaults.deess, ...initial.deess, enabled: deessChosen && (initial.deess?.enabled ?? true), bands: [...(initial.deess?.bands || cleanDefaults.deess.bands)] } }));
  const [session, setSession] = useState<Session | null>(null);
  const [stage, setStage] = useState<{ stage: string; progress: number | null; detail?: string }>({ stage: '마스터링 창을 준비하고 있습니다', progress: 0.02 });
  const [stageSince, setStageSince] = useState<{ stage: string; at: number; now: number }>({ stage: '', at: Date.now(), now: Date.now() });
  const [error, setError] = useState('');
  const [stats, setStats] = useState<Stats | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [view, setView] = useState<View>('all');
  const [freq, setFreq] = useState<'full' | 'high'>('full');
  const [win, setWin] = useState<[number, number] | null>(null);
  const [focusBand, setFocusBand] = useState<number | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; lines: string[] } | null>(null);
  const [start, setStart] = useState(0);
  const [mode, setMode] = useState<'a' | 'b'>('b');
  const [playing, setPlaying] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [playhead, setPlayhead] = useState<number | null>(null);
  const spectrum = useRef<Uint8Array | null>(null);
  const maps = useRef<Maps | null>(null);
  const mapsVersion = useRef(0);
  const picture = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // Web Audio preview: every chunk plays as an original (A) and a processed (B) source started at the same instant,
  // so A/B switches the gains without a gap; chunks are fetched ahead while the song plays.
  const audio = useRef<{ ctx: AudioContext; a: GainNode; b: GainNode } | null>(null);
  const stream = useRef<{ gen: number; songAt: number; ctxAt: number; next: number; end: number; sources: AudioBufferSourceNode[]; fetching: boolean; timer: number } | null>(null);
  const streamGen = useRef(0);
  const drag = useRef<{ x: number; win: [number, number] | null; moved: boolean } | null>(null);
  const request = useRef(0);
  const ready = !!session?.available && !!session.sessionId;
  const media = (name: string) => `boks-media://mastering/${session?.sessionId}/${name}`;
  const cleanParams = useMemo(() => ({ clean: options.clean, deess: options.deess }), [options.clean, options.deess]);
  const previewStale = useRef(false);
  // De-essing works on the song's vocal: off for good when the user declined the separation or there is no vocal.
  const deessAllowed = deessChosen && !error && session?.deess !== false;
  const cleanOn = ready && options.clean.enabled, deessOn = ready && deessAllowed && options.deess.enabled;
  const lanesOn = view === 'deess' && deessOn;
  const duration = session?.duration || 0;
  const span = useCallback((): [number, number] => win ?? [0, duration || 1], [win, duration]);

  // Real stages of the first analysis (decode → spectrum → auto-fit), sent by the main process while the window opens.
  useEffect(() => window.boks?.onProgress?.(value => {
    const v = value as { kind?: string; trackId?: string; stage?: string; progress?: number | null; detail?: string };
    if (v.kind === 'mastering-open' && v.trackId === String(track.id) && v.stage) setStage({ stage: v.stage, progress: typeof v.progress === 'number' ? v.progress : null, detail: v.detail });
  }), [track.id]);

  // Open the worker with the window (separating the vocal first when de-essing needs it); close both with the window.
  useEffect(() => {
    let alive = true;
    const openId = Math.random().toString(36).slice(2);
    call('masteringOpen', { trackId: String(track.id), deess: deessChosen, openId }).then(async (result: Session) => {
      if (!alive) return;
      if (!result.deess) setOptions(o => ({ ...o, deess: { ...o.deess, enabled: false } }));
      if (!result.available) { setSession(result); setOptions(o => ({ ...o, clean: { ...o.clean, enabled: false }, deess: { ...o.deess, enabled: false } })); return; }
      const bytes = new Uint8Array(await (await fetch(`boks-media://mastering/${result.sessionId}/spectrum.u8`)).arrayBuffer());
      if (!alive) return;
      spectrum.current = bytes;
      setStage(s => ({ stage: `${s.stage.startsWith('2/2') ? '2/2 · ' : ''}${result.deess ? 'AI 아티팩트와 치찰음을' : 'AI 아티팩트를'} 얼마나 줄일지 계산하고 있습니다`, progress: 0.88 }));
      // Both clean-ups start from what this song needs (measured on open), unless the user set the knobs by hand.
      setOptions(o => ({ ...o,
        clean: o.clean.auto && result.auto ? { ...o.clean, ...result.auto } : o.clean,
        deess: o.deess.auto && result.autoDeess ? { ...o.deess, bands: [...result.autoDeess.bands], sensitivity: result.autoDeess.sensitivity } : o.deess }));
      setSession(result);
    }).catch(e => { if (!alive) return; setError(String(e instanceof Error ? e.message : e)); setOptions(o => ({ ...o, deess: { ...o.deess, enabled: false } })); });
    return () => { alive = false; stopStream(); void audio.current?.ctx.close().catch(() => {}); audio.current = null; void call('masteringClose', { openId }); };
  }, [track.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-analyse after the knobs settle (the first time at once); a newer request wins.
  useEffect(() => {
    if (!ready) return;
    const id = ++request.current;
    const timer = setTimeout(async () => {
      setAnalyzing(true);
      try {
        const result = await call('masteringAnalyze', { sessionId: session!.sessionId, options: cleanParams });
        const [art, ess, bands, need] = await Promise.all(['art', 'ess', 'bands', 'need'].map(async kind => new Uint8Array(await (await fetch(media(`${result.name}-${kind}.u8`))).arrayBuffer())));
        if (id !== request.current) return;
        maps.current = { art, ess, bands, need }; mapsVersion.current++; setStats(result); setError('');
        if (previewStale.current) { previewStale.current = false; if (stream.current) void playFrom(position()); }
      } catch (e) { if (id === request.current) setError(String(e instanceof Error ? e.message : e)); }
      finally { if (id === request.current) setAnalyzing(false); }
    }, stats ? 320 : 0);
    return () => clearTimeout(timer);
  }, [ready, cleanParams]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (stream.current) previewStale.current = true; }, [cleanParams]); // eslint-disable-line react-hooks/exhaustive-deps

  const draw = useCallback(() => {
    const el = canvas.current, s = session, boxEl = box.current; if (!el || !boxEl) return;
    const ratio = window.devicePixelRatio || 1, w = boxEl.clientWidth, h = boxEl.clientHeight;
    if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) { el.width = Math.round(w * ratio); el.height = Math.round(h * ratio); }
    const ctx = el.getContext('2d')!; ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, w, h);
    const g = geometry(w, h, lanesOn), { gutter, pw, specH } = g;
    ctx.fillStyle = '#070a12'; ctx.fillRect(gutter, 0, pw, g.axisY);
    const spec = spectrum.current; if (!s?.rows || !s.cols || !spec || !s.edgesHz) return;
    const [t0, t1] = span(), spc = s.secondsPerCol || 0.01, rows = s.rows, cols = s.cols, total = t1 - t0;
    const { r0, fLo, fHi } = freqRange(s, freq), vis = rows - r0;
    const m = maps.current, art = cleanOn && view !== 'deess' ? m?.art : undefined, ess = deessOn && view !== 'artifact' ? m?.ess : undefined;
    // One picture column per device pixel: each keeps the strongest value of the song columns behind it, so a
    // 10 ms de-essed sibilant stays visible in the whole-song view. Rebuilt only when what it shows changes.
    const outW = Math.max(1, Math.round(pw * ratio)), key = [mapsVersion.current, t0, t1, view, freq, outW, !!art, !!ess].join('|');
    if (picture.current?.key !== key) {
      const off = picture.current?.canvas || document.createElement('canvas'); off.width = outW; off.height = vis;
      const octx = off.getContext('2d')!, img = octx.createImageData(outW, vis), d = img.data, c0 = t0 / spc, per = total / spc / outW, dim = view === 'deess' ? 0.62 : 1;
      for (let x = 0; x < outW; x++) {
        const a = clamp(Math.floor(c0 + x * per), 0, cols - 1), b = Math.max(a + 1, Math.min(cols, Math.floor(c0 + (x + 1) * per)));
        for (let r = r0; r < rows; r++) {
          let sv = 0, rv = 0, ev = 0; const base = r * cols;
          for (let c = a; c < b; c++) { const i = base + c; if (spec[i] > sv) sv = spec[i]; if (art && art[i] > rv) rv = art[i]; if (ess && ess[i] > ev) ev = ess[i]; }
          const v = sv * 3, o = ((rows - 1 - r) * outW + x) * 4;
          let R = LUT[v] * dim, G = LUT[v + 1] * dim, B = LUT[v + 2] * dim;
          const ra = rv / 255 * (OVERLAY_DB / 18) * 0.8, ea = Math.min(0.92, ev / 255 * 1.5);
          if (ra > 0.01) { R += (RED[0] - R) * ra; G += (RED[1] - G) * ra; B += (RED[2] - B) * ra; }
          if (ea > 0.01) { R += (AMBER[0] - R) * ea; G += (AMBER[1] - G) * ea; B += (AMBER[2] - B) * ea; }
          d[o] = R; d[o + 1] = G; d[o + 2] = B; d[o + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      picture.current = { key, canvas: off };
    }
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(picture.current.canvas, 0, 0, outW, vis, gutter, 0, pw, specH);
    const lf0 = Math.log(fLo), lf1 = Math.log(fHi), fy = (hz: number) => specH - (Math.log(hz) - lf0) / (lf1 - lf0) * specH;
    ctx.font = '10px Pretendard, "Malgun Gothic", sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const hz of freq === 'high' ? [2000, 5000, 10000, 20000] : [100, 1000, 5000, 10000]) { if (hz <= fLo || hz >= fHi) continue; const y = fy(hz); ctx.fillStyle = '#8f9bb3'; ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : String(hz), gutter - 7, y); ctx.fillStyle = '#ffffff12'; ctx.fillRect(gutter, Math.round(y), pw, 1); }
    // De-ess view: the band zones on the spectrum (the one under the pointer filled), labelled at the right edge.
    if (view === 'deess') BAND_ZONES.forEach(([lo, hi], i) => {
      const yTop = Math.max(0, fy(Math.min(hi, fHi))), yBot = Math.min(specH, fy(Math.max(lo, fLo))); if (yBot - yTop < 2) return;
      const on = focusBand === i;
      if (on) { ctx.fillStyle = '#ffb6361f'; ctx.fillRect(gutter, yTop, pw, yBot - yTop); }
      ctx.fillStyle = on ? '#ffb636cc' : '#ffb63640'; ctx.fillRect(gutter, Math.round(yBot), pw, 1);
      ctx.textAlign = 'left'; ctx.fillStyle = on ? '#ffd28a' : '#ffb636b0'; ctx.fillText(`${khz(DEESS_BANDS[i])} 대역`, gutter + 8, (yTop + yBot) / 2);
    });
    if (cleanOn && view !== 'deess' && options.clean.loHz > fLo) { const y = Math.round(fy(options.clean.loHz)) + 0.5; ctx.strokeStyle = '#ff8a7acc'; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(gutter, y); ctx.lineTo(gutter + pw, y); ctx.stroke(); ctx.setLineDash([]); const tag = `${(options.clean.loHz / 1000).toFixed(1)} kHz 위 정리`; ctx.textAlign = 'left'; const tw = ctx.measureText(tag).width; ctx.fillStyle = '#0b0e17c8'; ctx.fillRect(gutter + 6, y - 17, tw + 10, 14); ctx.fillStyle = '#ffb0a4'; ctx.fillText(tag, gutter + 11, y - 10); }
    // De-ess lanes: grey = what the band's sibilants would need, amber = what is taken away, dashed = the knob's limit.
    if (g.lanes && m) {
      const per = total / spc / pw, c0 = t0 / spc;
      LANE_ORDER.forEach((band, i) => {
        const y0 = g.lanesTop + i * g.laneH, lh = g.laneH - 1, on = focusBand === band;
        ctx.fillStyle = on ? '#2a2313' : i % 2 ? '#0d1121' : '#0a0d19'; ctx.fillRect(gutter, y0, pw, lh);
        for (let x = 0; x < pw; x++) {
          const a = clamp(Math.floor(c0 + x * per), 0, cols - 1), b = Math.max(a + 1, Math.min(cols, Math.floor(c0 + (x + 1) * per)));
          let nv = 0, av = 0; const base = band * cols;
          for (let c = a; c < b; c++) { if (m.need[base + c] > nv) nv = m.need[base + c]; if (m.bands[base + c] > av) av = m.bands[base + c]; }
          if (nv > 2) { const hh = nv / 255 * (lh - 1); ctx.fillStyle = '#8a95b452'; ctx.fillRect(gutter + x, y0 + lh - hh, 1, hh); }
          if (av > 2) { const hh = av / 255 * (lh - 1); ctx.fillStyle = on ? '#ffc65a' : '#ffb636e0'; ctx.fillRect(gutter + x, y0 + lh - hh, 1, hh); }
        }
        const cap = y0 + lh - options.deess.bands[band] * (lh - 1);
        ctx.strokeStyle = '#ffffff70'; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(gutter, Math.round(cap) + 0.5); ctx.lineTo(gutter + pw, Math.round(cap) + 0.5); ctx.stroke(); ctx.setLineDash([]);
        ctx.textAlign = 'right'; ctx.fillStyle = on ? '#ffd28a' : '#c9a35c'; ctx.fillText(khz(DEESS_BANDS[band]).replace(' kHz', 'k'), gutter - 7, y0 + lh / 2);
      });
    }
    // Time ticks.
    const steps = [0.2, 0.5, 1, 2, 5, 10, 15, 30, 60], stepS = steps.find(v => total / v <= 10) || 60;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = '#8f9bb3';
    for (let t = Math.ceil(t0 / stepS - 1e-9) * stepS; t <= t1 + 1e-9; t += stepS) { const x = gutter + (t - t0) / total * pw; ctx.fillRect(x, g.axisY, 1, 4); ctx.fillText(stepS < 1 ? timeT(t) : time(t), clamp(x, gutter + 14, gutter + pw - 14), g.axisY + 6); }
    // Where playback starts (or stopped) and the playhead.
    ctx.save(); ctx.beginPath(); ctx.rect(gutter, 0, pw, g.axisY); ctx.clip();
    if (playhead === null && start > 0) { ctx.fillStyle = '#9fc2ffaa'; ctx.fillRect(gutter + (start - t0) / total * pw - 0.75, 0, 1.5, g.axisY); }
    if (playhead !== null) { const x = gutter + (playhead - t0) / total * pw; ctx.fillStyle = '#ffffff'; ctx.fillRect(x - 0.75, 0, 1.5, g.axisY); }
    ctx.restore();
  }, [session, span, view, freq, lanesOn, cleanOn, deessOn, options.clean.loHz, options.deess.bands, focusBand, start, playhead, stats]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { draw(); }, [draw]);
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(() => draw()); ro.observe(el); return () => ro.disconnect(); }, [draw]);

  // Zoom (wheel at the pointer, +/−, 곡 전체) and pan (drag, Shift+wheel) in time.
  const zoomAt = useCallback((anchor: number | null, factor: number) => {
    if (!duration) return;
    setWin(current => {
      const [a, b] = current ?? [0, duration], now = b - a, next = clamp(now * factor, MIN_SPAN, duration);
      if (next >= duration - 1e-6) return null;
      const at = anchor ?? (a + b) / 2, u = (at - a) / now, na = clamp(at - u * next, 0, duration - next);
      return [na, na + next];
    });
  }, [duration]);
  const panBy = useCallback((seconds: number) => setWin(current => { if (!current) return current; const w = current[1] - current[0], na = clamp(current[0] + seconds, 0, duration - w); return [na, na + w]; }), [duration]);
  useEffect(() => {
    const el = box.current; if (!el || !ready) return;
    const wheel = (event: WheelEvent) => {
      const rect = el.getBoundingClientRect(), x = event.clientX - rect.left - 46; if (x < 0) return;
      event.preventDefault();
      const [t0, t1] = span(), pw = rect.width - 46;
      if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) panBy(((event.shiftKey ? event.deltaY : 0) + event.deltaX) / pw * (t1 - t0));
      else zoomAt(t0 + x / pw * (t1 - t0), event.deltaY < 0 ? 1 / 1.35 : 1.35);
    };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  }, [ready, span, zoomAt, panBy]);

  // Preview: plays from the chosen point to the end of the song (or until stopped); turning a knob while it plays
  // restarts at the same place with the new sound once the maps are recomputed.
  const position = () => { const st = stream.current, au = audio.current; return st && au ? clamp(st.songAt + Math.max(0, au.ctx.currentTime - st.ctxAt), 0, duration) : start; };
  const stopStream = () => {
    const st = stream.current; stream.current = null; streamGen.current++;
    if (st) { clearInterval(st.timer); for (const source of st.sources) { try { source.stop(); } catch { /* not started */ } } }
  };
  const ensureAudio = () => {
    if (audio.current && audio.current.ctx.state !== 'closed') return audio.current;
    const ctx = new AudioContext(session?.fs ? { sampleRate: session.fs } : undefined), a = ctx.createGain(), b = ctx.createGain();
    a.connect(ctx.destination); b.connect(ctx.destination); a.gain.value = mode === 'a' ? 1 : 0; b.gain.value = mode === 'b' ? 1 : 0;
    return (audio.current = { ctx, a, b });
  };
  const fetchChunk = async (gen: number) => {
    const st = stream.current, au = audio.current; if (!st || !au || st.gen !== gen || st.fetching || st.next >= duration - 0.01) return;
    st.fetching = true;
    try {
      const result = await call('masteringPreview', { sessionId: session!.sessionId, options: cleanParams, start: st.next, length: CHUNK_SECONDS });
      if (stream.current !== st || st.gen !== gen) return; // a newer playback took over; its files may be gone
      const [a, b] = await Promise.all(['a', 'b'].map(async kind => au.ctx.decodeAudioData(await (await fetch(media(`${result.name}-${kind}.wav`))).arrayBuffer())));
      if (stream.current !== st || st.gen !== gen) return;
      const now = au.ctx.currentTime;
      if (!st.ctxAt) { st.ctxAt = now + 0.05; st.songAt = result.start; st.end = st.ctxAt; }
      // Fell behind (a slow chunk): play on at once and shift the clock so the playhead stays true.
      if (st.end < now + 0.02) { st.ctxAt += now + 0.02 - st.end; st.end = now + 0.02; }
      for (const [buffer, gain] of [[a, au.a], [b, au.b]] as const) { const source = au.ctx.createBufferSource(); source.buffer = buffer; source.connect(gain); source.start(st.end); st.sources.push(source); }
      st.end += result.length; st.next = result.start + result.length; st.sources = st.sources.slice(-6);
    } catch (e) { if (stream.current === st) { setError(String(e instanceof Error ? e.message : e)); stopStream(); setPlaying(false); setPlayhead(null); } }
    finally { st.fetching = false; }
  };
  const playFrom = async (at: number) => {
    if (!ready || !duration) return;
    stopStream(); pauseMain();
    const au = ensureAudio(); await au.ctx.resume();
    const gen = streamGen.current, from = clamp(at, 0, Math.max(0, duration - 0.5));
    const st = { gen, songAt: from, ctxAt: 0, next: from, end: 0, sources: [] as AudioBufferSourceNode[], fetching: false, timer: 0 };
    stream.current = st; setStart(from); setLoadingPreview(true);
    await fetchChunk(gen); setLoadingPreview(false);
    if (stream.current !== st) return;
    setPlaying(true);
    st.timer = window.setInterval(() => {
      if (stream.current !== st) return;
      if (st.end - au.ctx.currentTime < 8) void fetchChunk(gen);
      if (st.next >= duration - 0.01 && au.ctx.currentTime >= st.end) { stopStream(); setPlaying(false); setPlayhead(null); setStart(0); }
    }, 250);
  };
  const pausePreview = () => { const at = position(); stopStream(); setPlaying(false); setPlayhead(null); setStart(at); };
  const togglePlay = () => { if (!ready) return; if (stream.current) pausePreview(); else void playFrom(start); };
  // Smooth playhead (and live de-ess meters) while the preview plays.
  useEffect(() => {
    if (!playing) return;
    let frame = 0; const tick = () => { if (stream.current?.ctxAt) setPlayhead(position()); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick); return () => cancelAnimationFrame(frame);
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps
  const switchMode = (next: 'a' | 'b') => {
    if (next === mode) return; setMode(next);
    const au = audio.current; if (au) { const t = au.ctx.currentTime; au.a.gain.setTargetAtTime(next === 'a' ? 1 : 0, t, 0.004); au.b.gain.setTargetAtTime(next === 'b' ? 1 : 0, t, 0.004); }
  };

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement; if (target.closest('select, input, textarea') || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (event.key === ' ' && !target.closest('button')) { event.preventDefault(); togglePlay(); }
      else if (key === 'a') switchMode('a');
      else if (key === 'b') switchMode('b');
      else if ((key === '+' || key === '=') && !target.closest('[role="slider"]')) zoomAt(playhead, 1 / 1.6);
      else if ((key === '-' || key === '_') && !target.closest('[role="slider"]')) zoomAt(playhead, 1.6);
      else if (key === '0' && !target.closest('[role="slider"]')) setWin(null);
    };
    document.addEventListener('keydown', keys); return () => document.removeEventListener('keydown', keys);
  });

  // Pointer on the spectrum: a click plays from there, a drag pans (when zoomed in), hovering shows the exact values.
  const pointAt = (clientX: number, clientY: number) => {
    const s = session, rect = box.current?.getBoundingClientRect(); if (!s?.rows || !s.cols || !s.edgesHz || !rect) return null;
    const g = geometry(rect.width, rect.height, lanesOn), x = clientX - rect.left - g.gutter, y = clientY - rect.top;
    if (x < 0 || x > g.pw || y < 0 || y > g.axisY) return null;
    const [t0, t1] = span(), t = t0 + x / g.pw * (t1 - t0), col = clamp(Math.floor(t / (s.secondsPerCol || 0.01)), 0, s.cols - 1);
    return { g, x: x + g.gutter, y, t, col };
  };
  const readout = (event: React.PointerEvent) => {
    const p = pointAt(event.clientX, event.clientY), s = session, m = maps.current; if (!p || !s?.rows || !s.cols || !s.edgesHz) { setHover(null); return; }
    const { g, t, col } = p, lines: string[] = [];
    if (g.lanes && p.y >= g.lanesTop) {
      const band = LANE_ORDER[clamp(Math.floor((p.y - g.lanesTop) / g.laneH), 0, LANE_ORDER.length - 1)], i = band * s.cols + col;
      lines.push(`${khz(DEESS_BANDS[band])} 대역 · ${timeT(t)}`);
      if (m) { lines.push(`줄이는 양 ${db(-m.bands[i] / 255 * OVERLAY_DB)}`); lines.push(`필요한 양 ${db(-m.need[i] / 255 * OVERLAY_DB)} · 한도 ${db(-options.deess.bands[band] * OVERLAY_DB)}`); }
      setFocusBand(band);
    } else if (p.y <= g.specH) {
      const { r0, fLo, fHi } = freqRange(s, freq), hz = Math.exp(Math.log(fLo) + (g.specH - p.y) / g.specH * (Math.log(fHi) - Math.log(fLo)));
      const row = clamp(r0 + Math.floor((g.specH - p.y) / g.specH * (s.rows - r0)), 0, s.rows - 1), i = row * s.cols + col;
      lines.push(`${timeT(t)} · ${hzLabel(hz)}`);
      if (m && cleanOn && view !== 'deess') lines.push(`AI 아티팩트 ${db(-m.art[i] / 255 * OVERLAY_DB)}`);
      if (m && deessOn && view !== 'artifact') lines.push(`디에싱 ${db(-m.ess[i] / 255 * OVERLAY_DB)}`);
      if (view === 'deess') { const zone = BAND_ZONES.findIndex(([lo, hi]) => hz >= lo && hz < hi); setFocusBand(zone >= 0 ? zone : null); }
    } else { setHover(null); return; }
    setHover({ x: p.x, y: p.y, lines });
  };
  const pointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => { if (!ready || event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); drag.current = { x: event.clientX, win, moved: false }; };
  const pointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (d) {
      const dx = event.clientX - d.x; if (Math.abs(dx) > 4) d.moved = true;
      if (d.moved && d.win && box.current) { const w = d.win[1] - d.win[0], na = clamp(d.win[0] - dx / (box.current.clientWidth - 46) * w, 0, duration - w); setWin([na, na + w]); setHover(null); return; }
    }
    readout(event);
  };
  const pointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current; drag.current = null; if (!d || d.moved) return;
    const p = pointAt(event.clientX, event.clientY); if (!p || !duration) return;
    void playFrom(p.t);
  };

  const setClean = (patch: Partial<CleanOptions>) => { setOptions(o => ({ ...o, clean: { ...o.clean, ...patch, ...('haze' in patch || 'grain' in patch || 'flap' in patch ? { auto: false } : {}) } })); if (!('enabled' in patch) && view === 'deess') setView('artifact'); };
  const showDeess = () => { setView('deess'); setFreq('high'); };
  const setDeess = (patch: Partial<DeessOptions>) => { setOptions(o => ({ ...o, deess: { ...o.deess, ...patch, ...('bands' in patch || 'sensitivity' in patch ? { auto: false } : {}) } })); if (!('enabled' in patch) && view !== 'deess') showDeess(); };
  const autoClean = () => session?.auto && setOptions(o => ({ ...o, clean: { ...o.clean, ...session.auto!, auto: true } }));
  const autoDeess = () => session?.autoDeess && setOptions(o => ({ ...o, deess: { ...o.deess, bands: [...session.autoDeess!.bands], sensitivity: session.autoDeess!.sensitivity, auto: true } }));
  const cleanOff = !cleanOn, deessOff = !deessOn;
  const knobsDisabled = disabled || submitting;
  const loading = !error && (!session || (session.available && !stats));
  // A stage without a known percentage (the vocal separation) shows a moving bar and the time it has taken.
  useEffect(() => {
    if (!loading) return;
    setStageSince(s => s.stage === stage.stage ? s : { stage: stage.stage, at: Date.now(), now: Date.now() });
    const timer = setInterval(() => setStageSince(s => ({ ...s, now: Date.now() })), 1000);
    return () => clearInterval(timer);
  }, [loading, stage.stage]);
  const elapsed = Math.max(0, Math.floor((stageSince.now - stageSince.at) / 1000));
  const liveCol = playing && playhead !== null && session?.cols ? clamp(Math.floor(playhead / (session.secondsPerCol || 0.01)), 0, session.cols - 1) : null;
  const meterOf = (band: number) => liveCol !== null && maps.current && deessOn ? maps.current.bands[band * session!.cols! + liveCol] / 255 : 0;
  const [v0, v1] = span();

  return <section className="modal mastering-modal mastering-studio" role="dialog" aria-modal="true" aria-labelledby="mastering-heading" onClick={event => event.stopPropagation()}>
    <div className="mastering-glow" />
    <div className="modal-title"><div><span className="eyebrow">MASTERING STUDIO</span><h2 id="mastering-heading">사운드의 마지막 터치</h2></div><button title="마스터링 닫기" disabled={submitting} onClick={onClose}>{icon('close')}</button></div>
    <div className="studio-head">
      <div className="mastering-source">{artwork}<div><strong>{String(track.title ?? '')}</strong><span>{deessAllowed ? '곡을 재서 AI 아티팩트와 보컬 치찰음을 정리한 뒤 음량과 피크를 맞춥니다' : '곡을 재서 AI 아티팩트를 정리한 뒤 음량과 피크를 맞춥니다'}.</span></div></div>
      <div className="studio-transport">
        <button className="studio-play" disabled={!ready || loadingPreview} onClick={togglePlay} aria-label={playing ? '미리듣기 멈춤' : '미리듣기'} title="미리듣기 (Space)">{icon(playing ? 'pause' : 'play', 18)}</button>
        <div className="studio-seg" role="group" aria-label="비교 듣기"><button className={mode === 'a' ? 'active' : ''} disabled={!ready} onClick={() => switchMode('a')} title="원본 듣기 (A)">A 원본</button><button className={mode === 'b' ? 'active' : ''} disabled={!ready} onClick={() => switchMode('b')} title="처리본 듣기 (B)">B 처리본</button></div>
        <span className="studio-time">{loadingPreview ? '미리듣기 준비 중…' : playing || start > 0 ? `${time(playhead ?? start)} / ${time(duration)}` : '스펙트럼을 누르면 그 자리부터 재생합니다'}</span>
      </div>
    </div>
    <div className="studio-toolbar">
      <div className="studio-seg" role="group" aria-label="표시할 처리"><button className={view === 'all' ? 'active' : ''} disabled={!ready} onClick={() => setView('all')}>전체</button><button className={view === 'artifact' ? 'active' : ''} disabled={!ready} onClick={() => setView('artifact')}>AI 아티팩트</button><button className={view === 'deess' ? 'active' : ''} disabled={!ready || !deessAllowed} onClick={showDeess} title={deessAllowed ? '보컬 대역별로 줄어드는 양을 봅니다' : '이번 마스터링에서는 디에싱을 하지 않습니다'}>디에싱 대역</button></div>
      <div className="studio-seg" role="group" aria-label="주파수 범위"><button className={freq === 'full' ? 'active' : ''} disabled={!ready} onClick={() => setFreq('full')}>전체 대역</button><button className={freq === 'high' ? 'active' : ''} disabled={!ready} onClick={() => setFreq('high')} title="1.5 kHz 위만 크게 봅니다">고역 확대</button></div>
      <div className="studio-zoomer" role="group" aria-label="시간 확대">
        <button disabled={!ready || !win} onClick={() => zoomAt(null, 1.6)} title="축소 (−)" aria-label="축소">−</button>
        <span>{`${win ? timeT(v0) : time(v0)} – ${win ? timeT(v1) : time(v1)}`}</span>
        <button disabled={!ready || (!!win && v1 - v0 <= MIN_SPAN + 1e-6)} onClick={() => zoomAt(playhead ?? (win || !start ? null : start), 1 / 1.6)} title="확대 (+)" aria-label="확대">+</button>
        <button className="wide" disabled={!ready || !win} onClick={() => setWin(null)} title="곡 전체 보기 (0)">곡 전체</button>
      </div>
      <span className="studio-hint">휠: 확대 · 끌기: 이동 · 클릭: 그 위치 듣기</span>
    </div>
    <div className="studio-spectrum" ref={box}>
      <canvas ref={canvas} className={win ? 'zoomed' : ''} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerLeave={() => { setHover(null); if (view === 'deess') setFocusBand(null); }} aria-label="스펙트럼: 누르면 그 위치부터 미리듣기, 휠로 확대" />
      {hover && <><div className="studio-crosshair" style={{ left: hover.x }} /><div className="studio-readout" style={{ left: hover.x, top: hover.y }} data-flip={hover.x > (box.current?.clientWidth || 0) - 220 ? 'left' : undefined}>{hover.lines.map((line, i) => <span key={i}>{line}</span>)}</div></>}
      {loading && <div className="studio-loading" role="status" aria-live="polite"><div className="studio-loading-card"><span className="studio-spinner" aria-hidden="true" /><strong>{stage.stage}</strong>{stage.progress === null && <span className="studio-elapsed">{stage.detail ? `${stage.detail} · ` : ''}{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')} 경과</span>}<div className={`studio-progress${stage.progress === null ? ' indeterminate' : ''}`}><i style={stage.progress === null ? undefined : { width: `${Math.round(clamp(stage.progress, 0, 1) * 100)}%` }} /></div><small>{stage.stage.startsWith('1/2') ? '디에싱은 보컬에만 적용하므로 보컬을 먼저 분리합니다. 곡 길이와 PC에 따라 30초에서 몇 분이 걸리며, 분리한 보컬은 다음에 다시 씁니다.' : '곡 길이에 따라 몇 초 걸립니다. 끝나면 줄어드는 부분이 색으로 표시됩니다.'}</small></div></div>}
      {session && !session.available && <div className="studio-overlay">{session.reason}<small>음량·피크 마스터링은 그대로 사용할 수 있습니다.</small></div>}
      {error && <div className="studio-overlay error">{error}</div>}
      {ready && stats && <div className="studio-legend">
        {view !== 'deess' && cleanOn && <span className="red">AI 아티팩트 저감</span>}
        {view !== 'artifact' && deessOn && <span className="amber">보컬 치찰음 저감</span>}
        {lanesOn && <><span className="need">필요한 양</span><span className="cap">노브 한도</span></>}
        {analyzing && <span className="busy">다시 계산하는 중…</span>}
      </div>}
    </div>
    <div className="studio-cards">
      <section className={`studio-card${cleanOff ? ' off' : ''}${view === 'artifact' ? ' viewing' : ''}`}>
        <header><button className={`studio-power${options.clean.enabled ? ' on' : ''}`} disabled={!ready || knobsDisabled} aria-pressed={options.clean.enabled} onClick={() => setClean({ enabled: !options.clean.enabled })} title="AI 아티팩트 저감 켜기/끄기">{icon('power', 14)}</button><div><strong>AI 아티팩트 저감</strong><span>{stats && options.clean.enabled ? `4 kHz 위 에너지 ${db(stats.artifact.highDb)}` : '고역 잡음층·지글거림·깜빡임을 줄입니다'}</span></div><button className="studio-auto" disabled={cleanOff || knobsDisabled || !session?.auto} onClick={autoClean} title="곡을 재서 정한 세기로 되돌립니다">{options.clean.auto ? '자동 맞춤 적용됨' : '자동 맞춤'}</button></header>
        <div className="knob-row">
          <Knob label="노이즈 플로어" sub="FLOOR" value={options.clean.haze} fallback={session?.auto?.haze ?? 0.5} disabled={cleanOff || knobsDisabled} onChange={v => setClean({ haze: v })} />
          <Knob label="뮤지컬 노이즈" sub="MUSICAL" value={options.clean.grain} fallback={session?.auto?.grain ?? 0.5} disabled={cleanOff || knobsDisabled} onChange={v => setClean({ grain: v })} />
          <Knob label="대역 플러터" sub="FLUTTER" value={options.clean.flap} fallback={session?.auto?.flap ?? 0.5} disabled={cleanOff || knobsDisabled} onChange={v => setClean({ flap: v })} />
          <Knob label="시작 주파수" sub="FROM" value={options.clean.loHz} min={2000} max={10000} step={100} fallback={4500} format={khz} disabled={cleanOff || knobsDisabled} onChange={v => setClean({ loHz: v })} />
        </div>
      </section>
      <section className={`studio-card deess${deessOff ? ' off' : ''}${view === 'deess' ? ' viewing' : ''}`}>
        <header><button className={`studio-power${deessAllowed && options.deess.enabled ? ' on' : ''}`} disabled={!ready || knobsDisabled || !deessAllowed} aria-pressed={deessAllowed && options.deess.enabled} onClick={() => setDeess({ enabled: !options.deess.enabled })} title={deessAllowed ? '디에싱 켜기/끄기' : '이번 마스터링에서는 디에싱을 하지 않습니다'}>{icon('power', 14)}</button><div><strong>디에싱 · 보컬</strong><span>{!deessAllowed ? (deessChosen ? '보컬이 없어 이번 마스터링에서는 디에싱을 하지 않습니다' : '디에싱 없이 마스터링합니다 (보컬 분리를 선택하지 않음)') : stats && options.deess.enabled ? `보컬 치찰음 최대 ${db(-stats.deess.maxDb)} · 곡의 4 kHz 위 ${db(stats.deess.highDb)}` : '보컬의 튀는 치찰음만 대역별로 줄입니다'}</span></div><button className="studio-auto" disabled={deessOff || knobsDisabled || !session?.autoDeess} onClick={autoDeess} title="곡을 재서 정한 대역별 세기로 되돌립니다">{options.deess.auto ? '자동 맞춤 적용됨' : '자동 맞춤'}</button></header>
        <div className="knob-row">
          {DEESS_BANDS.map((hz, i) => <Knob key={hz} label={khz(hz)} sub={stats && options.deess.enabled ? `${stats.deessBands[i]?.activeSeconds ?? 0}초 작동` : 'MAX 12 dB'} value={options.deess.bands[i]} fallback={session?.autoDeess?.bands[i] ?? cleanDefaults.deess.bands[i]} disabled={deessOff || knobsDisabled} meter={meterOf(i)} onActive={on => setFocusBand(on ? i : null)} onChange={v => setDeess({ bands: options.deess.bands.map((b, j) => j === i ? v : b) })} />)}
          <Knob label="민감도" sub="THRESHOLD" value={options.deess.sensitivity} fallback={session?.autoDeess?.sensitivity ?? 0.5} disabled={deessOff || knobsDisabled} onChange={v => setDeess({ sensitivity: v })} />
        </div>
      </section>
    </div>
    <div className="studio-footer">
      <div className="studio-loudness">
        <label>목표 음량<select value={options.targetLufs} disabled={knobsDisabled} onChange={event => setOptions({ ...options, targetLufs: Number(event.target.value) })}>{[-14, -12, -10, -8].map(value => <option key={value} value={value}>{value} LUFS · {({ '-14': '자연스럽게', '-12': '적당히', '-10': '강하게', '-8': '더 강하게' } as Record<string, string>)[value]}</option>)}</select></label>
        <label>최대 피크<select value={options.truePeak} disabled={knobsDisabled} onChange={event => setOptions({ ...options, truePeak: Number(event.target.value) })}>{[-2, -1, -0.5, 0].map(value => <option key={value} value={value}>{value} dBTP</option>)}</select></label>
        <label>사운드 성향<select value={options.character} disabled={knobsDisabled} onChange={event => setOptions({ ...options, character: event.target.value })}><option value="gentle">부드럽게</option><option value="balanced">균형 있게</option><option value="punchy">힘 있게</option></select></label>
      </div>
      <div className="modal-buttons"><button className="secondary" disabled={submitting} onClick={onClose}>취소</button><button className="primary mastering-submit" disabled={knobsDisabled || (!session && !error)} onClick={() => onSubmit({ ...options, deess: { ...options.deess, enabled: deessAllowed && options.deess.enabled } })}>{submitting ? '작업 준비 중…' : '마스터링 시작'}</button></div>
    </div>
  </section>;
}
