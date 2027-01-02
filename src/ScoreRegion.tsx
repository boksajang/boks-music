import { useEffect, useRef, useState } from 'react';

// 곡 지도: the whole song as one strip under the toolbar — sections on top (a click selects the section), bars below
// (drag selects whole bars, a click without dragging moves the playhead, Shift+click extends the selection). The two
// handles move an edge by one bar at a time; Escape clears. Times are the song's (the score is aligned to the audio).

export type Region = { start: number; end: number };
type Section = { name: string; start: number };
type Props = {
  bars: number[]; sections: Section[]; duration: number; now: number;
  region: Region | null; onRegion: (region: Region | null) => void; onSeek: (t: number) => void;
  /** Other sections that change with the selection (같은 이름 구간), shaded lighter. */
  also?: Region[];
  disabled?: boolean;
};

const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
/** The bar a song time falls in (0-based). */
export const barAt = (bars: number[], t: number) => { let k = 0; while (k + 1 < bars.length && bars[k + 1] <= t + 1e-6) k++; return k; };
/** Bars [start, end) of the section that begins at `index`. */
export function sectionBars(bars: number[], sections: Section[], index: number): Region {
  const start = barAt(bars, sections[index].start), next = sections[index + 1];
  return { start, end: Math.max(start + 1, next ? barAt(bars, next.start) : bars.length) };
}
export const regionTimes = (bars: number[], duration: number, r: Region) => ({ from: bars[r.start] ?? 0, to: bars[r.end] ?? duration });
/** Section names that overlap the region, in order (VERSE · CHORUS). */
export function regionSections(bars: number[], sections: Section[], duration: number, r: Region) {
  const { from, to } = regionTimes(bars, duration, r);
  return sections.filter((s, i) => s.start < to - 1e-6 && (sections[i + 1]?.start ?? duration) > from + 1e-6).map(s => s.name.toUpperCase());
}
type Form = { bars: number[]; sections: Section[] };
/** The bar of `to` that stands where bar `b` of `from` does. A version keeps its original's sections in order, while a
 *  new melody may take more or fewer bars: bars are matched section by section. */
export function matchBar(from: Form, to: Form, b: number) {
  const a = [...from.sections.map(s => barAt(from.bars, s.start)), from.bars.length], c = [...to.sections.map(s => barAt(to.bars, s.start)), to.bars.length];
  if (a.length !== c.length) return Math.min(b, to.bars.length);
  let i = 0; while (i + 1 < a.length && a[i + 1] <= b) i++;
  if (i === a.length - 1) return c[i];
  return b < a[0] ? Math.min(b, c[0]) : Math.min(c[i] + b - a[i], c[i + 1]);
}
const tone = (name: string) => /chorus|hook|refrain|drop/i.test(name) ? 'chorus' : /bridge|solo|break|interlude/i.test(name) ? 'bridge' : /intro|outro|end/i.test(name) ? 'edge' : 'verse';

export function ScoreRegion({ bars, sections, duration, now, region, onRegion, onSeek, disabled, also = [] }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: 'select' | 'start' | 'end'; anchor: number; x: number; moved: boolean; shift: boolean } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const total = Math.max(duration, bars[bars.length - 1] ?? 0, 1);
  const pct = (t: number) => `${Math.max(0, Math.min(100, t / total * 100))}%`;
  const barFromX = (clientX: number) => {
    const box = strip.current?.getBoundingClientRect(); if (!box) return 0;
    return barAt(bars, (clientX - box.left) / box.width * total);
  };

  const down = (event: React.PointerEvent, kind: 'select' | 'start' | 'end') => {
    if (disabled || event.button !== 0 || !bars.length) return;
    event.preventDefault(); event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const bar = barFromX(event.clientX);
    drag.current = { kind, anchor: kind === 'select' ? (event.shiftKey && region ? region.start : bar) : bar, x: event.clientX, moved: false, shift: event.shiftKey };
  };
  const move = (event: React.PointerEvent) => {
    const bar = barFromX(event.clientX); setHover(bar);
    const d = drag.current; if (!d) return;
    if (!d.moved && Math.abs(event.clientX - d.x) < 4) return;
    d.moved = true;
    if (d.kind === 'select') onRegion({ start: Math.min(d.anchor, bar), end: Math.max(d.anchor, bar) + 1 });
    else if (region && d.kind === 'start') onRegion({ start: Math.min(bar, region.end - 1), end: region.end });
    else if (region && d.kind === 'end') onRegion({ start: region.start, end: Math.max(region.start + 1, bar + 1) });
  };
  const up = (event: React.PointerEvent) => {
    const d = drag.current; drag.current = null; if (!d) return;
    if (d.moved || d.kind !== 'select') return;
    const bar = barFromX(event.clientX);
    if (d.shift && region) onRegion({ start: Math.min(region.start, bar), end: Math.max(region.end, bar + 1) });
    else { const box = strip.current?.getBoundingClientRect(); if (box) onSeek((event.clientX - box.left) / box.width * total); }
  };
  // Arrow keys on a focused handle move that edge by a bar.
  const nudge = (event: React.KeyboardEvent, edge: 'start' | 'end') => {
    if (!region || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault(); event.stopPropagation();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    if (edge === 'start') onRegion({ start: Math.max(0, Math.min(region.end - 1, region.start + step)), end: region.end });
    else onRegion({ start: region.start, end: Math.max(region.start + 1, Math.min(bars.length, region.end + step)) });
  };
  useEffect(() => { if (disabled) drag.current = null; }, [disabled]);

  const r = region ? regionTimes(bars, duration, region) : null;
  const every = bars.length > 96 ? 8 : 4;
  return <div className={`score-map${disabled ? ' disabled' : ''}`} role="group" aria-label="구간 선택">
    <div className="score-map-sections">
      {sections.map((s, i) => { const end = sections[i + 1]?.start ?? total, sb = sectionBars(bars, sections, i), picked = !!region && sb.start === region.start && sb.end === region.end, linked = also.some(x => x.start === sb.start && x.end === sb.end);
        return <button key={`${s.name}-${i}`} type="button" disabled={disabled} className={`score-map-section ${tone(s.name)}${picked ? ' picked' : linked ? ' linked' : ''}`} style={{ left: pct(s.start), width: `calc(${pct(end)} - ${pct(s.start)})` }}
          title={`${s.name.toUpperCase()} · ${time(s.start)}–${time(end)} 구간 선택`} onClick={() => onRegion(sectionBars(bars, sections, i))}><span>{s.name.toUpperCase()}</span></button>; })}
    </div>
    <div ref={strip} className="score-map-bars" onPointerDown={e => down(e, 'select')} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }} onPointerLeave={() => setHover(null)}
      title="끌어서 마디 선택 · 누르면 그 자리로 이동 · Shift+클릭으로 선택 넓히기">
      {bars.map((b, k) => <i key={k} className={k % every === 0 ? 'major' : ''} style={{ left: pct(b) }}>{k % every === 0 && <em>{k + 1}</em>}</i>)}
      {also.map(x => { const t = regionTimes(bars, duration, x); return <div key={x.start} className="score-map-also" style={{ left: pct(t.from), width: `calc(${pct(t.to)} - ${pct(t.from)})` }} />; })}
      {r && region && <div className="score-map-region" style={{ left: pct(r.from), width: `calc(${pct(r.to)} - ${pct(r.from)})` }}>
        <span role="slider" tabIndex={0} aria-label="선택 시작 마디" aria-valuemin={1} aria-valuemax={bars.length} aria-valuenow={region.start + 1} className="score-map-handle start" onPointerDown={e => down(e, 'start')} onKeyDown={e => nudge(e, 'start')} />
        <span role="slider" tabIndex={0} aria-label="선택 끝 마디" aria-valuemin={1} aria-valuemax={bars.length} aria-valuenow={region.end} className="score-map-handle end" onPointerDown={e => down(e, 'end')} onKeyDown={e => nudge(e, 'end')} />
      </div>}
      {hover !== null && !drag.current && <div className="score-map-hover" style={{ left: pct(bars[hover] ?? 0), width: `calc(${pct(bars[hover + 1] ?? total)} - ${pct(bars[hover] ?? 0)})` }} />}
      <div className="score-map-head" style={{ left: pct(now) }} />
    </div>
  </div>;
}
