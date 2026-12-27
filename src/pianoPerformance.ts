// How 피아노로 듣기 plays the score's notes like a pianist rather than a sequencer: every note gets its own velocity
// (the section's dynamic, metric accents, the melody's contour, phrase starts and endings, held notes, a little human
// variation) and its own key release (melody notes held legato into the next one, a short lift before a rest; 코드 반주 held to the end
// of its chord, as with the sustain pedal). Pure and deterministic — the player and the listening check use it.

export type PianoPart = 'vocal' | 'ins' | 'acc';
export type PianoNote = { pitch: number; start: number; end: number; part: PianoPart; ring?: number };
export type Stroke = { pitch: number; part: PianoPart; at: number; off: number; vel: number };

const BASE: Record<PianoPart, number> = { vocal: 82, ins: 76, acc: 60 };
const LEGATO_GAP = 0.45, OVERLAP = 0.03, LIFT = 0.16;

/** A stable value in [-1, 1] for a note, so the same score always sounds the same. */
const wobble = (a: number, b: number) => { const x = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Beats per bar as a player feels them: 6/8, 9/8 and 12/8 in dotted quarters. */
function beatsOf(meter: string) {
  const [n, d] = meter.split('/').map(Number);
  if (!n) return 4;
  return d === 8 && n % 3 === 0 && n > 3 ? n / 3 : n;
}

/** Where t falls in its bar: 2 = downbeat, 1 = a strong beat (the middle of 4/4), 0.5 = another beat, 0 = off the beat. */
function accentAt(t: number, bars: number[], beats: number) {
  if (!bars.length || t < bars[0]) return 0;
  let lo = 0, hi = bars.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bars[mid] <= t + 1e-6) lo = mid; else hi = mid - 1; }
  const start = bars[lo], next = bars[lo + 1] ?? start + (lo > 0 ? start - bars[lo - 1] : 2);
  const beatLength = (next - start) / beats, pos = (t - start) / beatLength, beat = Math.round(pos);
  if (Math.abs(pos - beat) * beatLength > 0.035) return 0;
  if (beat % beats === 0) return 2;
  return beats === 4 && beat === 2 ? 1 : 0.5;
}

/** A section's dynamic: the chorus opens up, an intro or outro stays back. */
function sectionLift(name: string) {
  const s = name.toLowerCase();
  if (/pre[- ]?chorus|build/.test(s)) return 3;
  if (/chorus|hook|drop|refrain/.test(s)) return 7;
  if (/bridge|solo/.test(s)) return 2;
  if (/intro|outro|ending|interlude/.test(s)) return -3;
  return 0;
}

export function perform(notes: PianoNote[], bars: number[] = [], meter = '4/4', sections: { name: string; start: number }[] = []): Stroke[] {
  const beats = beatsOf(meter), out: Stroke[] = [];
  const marks = [...sections].sort((a, b) => a.start - b.start);
  const liftAt = (t: number) => { let lift = 0; for (const m of marks) { if (m.start > t + 1e-6) break; lift = sectionLift(m.name); } return lift; };
  for (const part of ['vocal', 'ins', 'acc'] as const) {
    const line = notes.filter(n => n.part === part).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    line.forEach((n, i) => {
      const prev = line[i - 1], next = line.slice(i + 1).find(m => m.start > n.start + 1e-6);
      let vel = BASE[part] + liftAt(n.start) * (part === 'acc' ? 0.6 : 1);
      const accent = accentAt(n.start, bars, beats);
      if (part === 'acc') {
        const bass = n.pitch < 52;
        vel += bass ? 6 + accent * 2 : accent * 1.5;
        vel -= Math.max(0, n.pitch - 60) * 0.35;   // the top of the arpeggio stays light
        vel += wobble(n.start, n.pitch) * 4;
      } else {
        // The melody leans on its high points and on the beat, begins a phrase with intent and lets it end softly.
        const around = line.slice(Math.max(0, i - 3), i + 4), mean = around.reduce((s, m) => s + m.pitch, 0) / around.length;
        vel += clamp((n.pitch - mean) * 1.3, -7, 7) + accent * 3;
        if (!prev || n.start - prev.end > LEGATO_GAP) vel += 4;
        if (!next || next.start - n.end > LEGATO_GAP) vel -= 5;
        if (n.end - n.start > 0.9) vel += 3;
        vel += wobble(n.start, n.pitch) * 3;
      }
      // Key release: melody legato into the next note, a short lift before a rest; 코드 반주 held through its chord.
      let off = n.end;
      if (part === 'acc') off = Math.max(n.end, n.ring ?? n.end);
      else if (next && next.start - n.end < LEGATO_GAP) off = Math.max(n.end, next.start + OVERLAP);
      else off = n.end + LIFT;
      const at = part === 'acc' ? Math.max(0, n.start + wobble(n.pitch, n.start) * 0.006) : n.start;
      out.push({ pitch: n.pitch, part, at, off: Math.max(off, at + 0.08), vel: Math.round(clamp(vel, 28, 118)) });
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Loudness of a velocity as the SFZ map plays it (amp_veltrack 88 %). */
export const velocityGain = (vel: number) => 1 - 0.88 * (1 - (vel / 127) ** 2);
/** The SFZ velocity layer for a velocity. */
export const velocityLayer = (vel: number) => (vel < 66 ? 2 : vel < 100 ? 3 : 4);
