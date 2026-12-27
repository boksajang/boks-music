// Song scores: YuE2 (replay.json `abc`, written in its cot=full plan) and ACE Music (its `abc` stage) both write the
// song's melody as ABC before rendering audio — Vocal Melody and Ins Melody voices, chord symbols, `% section`
// comments, Q: tempo. parseScore reads that ABC (and ordinary ABC 2.1 beyond the engines' subset: tuplets, broken
// rhythm, chords in brackets, inline fields) into timed notes for the piano roll and the MIDI export.
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

const natural = {C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const MAJOR_FIFTHS = {Cb:-7,Gb:-6,Db:-5,Ab:-4,Eb:-3,Bb:-2,F:-1,C:0,G:1,D:2,A:3,E:4,B:5,'F#':6,'C#':7};
const MINOR_FIFTHS = {Ab:-7,Eb:-6,Bb:-5,F:-4,C:-3,G:-2,D:-1,A:0,E:1,B:2,'F#':3,'C#':4,'G#':5,'D#':6,'A#':7};

function keySignature(text = '') {
  const m = /^\s*([A-G])([#b]?)\s*(m(?:in(?:or)?)?|maj(?:or)?|aeo(?:lian)?|ion(?:ian)?)?/i.exec(text);
  const result = {C:0,D:0,E:0,F:0,G:0,A:0,B:0};
  if (!m || /^none/i.test(text.trim())) return {signature:result,name:'C',fifths:0};
  const tonic = m[1].toUpperCase()+(m[2]||''), minor = /^(m|min|aeo)/i.test(m[3]||'') && !/^maj/i.test(m[3]||'');
  const fifths = (minor ? MINOR_FIFTHS : MAJOR_FIFTHS)[tonic] ?? 0;
  for (const letter of (fifths > 0 ? 'FCGDAEB' : 'BEADGCF').slice(0, Math.abs(fifths))) result[letter] = Math.sign(fifths);
  return {signature:result,name:tonic+(minor?'m':''),fifths};
}
const fraction = text => { const m = /^(\d+)\/(\d+)$/.exec(text.trim()); return m ? Number(m[1])/Number(m[2]) : null; };
function tempoOf(text) {
  // Q:1/4=126, Q:126 (a quarter), Q:"Allegro" 1/4=126, Q:3/8=60
  const m = /(?:(\d+\/\d+(?:\s+\d+\/\d+)*)\s*=\s*)?(\d+(?:\.\d+)?)\s*$/.exec(text.replace(/"[^"]*"/g,'').trim());
  if (!m) return null;
  const beat = m[1] ? m[1].split(/\s+/).reduce((sum,part)=>sum+(fraction(part)||0),0) : 0.25;
  const perMinute = Number(m[2]);
  return beat > 0 && perMinute > 0 ? {beat, perMinute} : null;   // `beat` in whole notes
}

// Chord symbol → MIDI pitches around C3-C4 (root first), for the chord lane and the MIDI chord track.
const QUALITIES = [
  [/^(maj7|M7|Δ7?)/, [0,4,7,11]], [/^(m7b5|ø7?)/, [0,3,6,10]], [/^(dim7|°7)/, [0,3,6,9]], [/^(dim|°)/, [0,3,6]],
  [/^(aug|\+)/, [0,4,8]], [/^(m\(?maj7\)?|mM7)/, [0,3,7,11]], [/^(m9)/, [0,3,7,10,14]], [/^(m7|min7|-7)/, [0,3,7,10]],
  [/^(m6)/, [0,3,7,9]], [/^(m|min|-)/, [0,3,7]], [/^(sus2)/, [0,2,7]], [/^(7sus4|sus4|sus)/, [0,5,7]], [/^(9)/, [0,4,7,10,14]],
  [/^(7)/, [0,4,7,10]], [/^(6)/, [0,4,7,9]], [/^(add9|2)/, [0,4,7,14]], [/^(5)/, [0,7]], [/^/, [0,4,7]],
];
export function chordPitches(text) {
  const m = /^([A-G])([#b]?)(.*?)(?:\/([A-G])([#b]?))?$/.exec(String(text).trim());
  if (!m) return [];
  const root = (natural[m[1]] + (m[2]==='#'?1:m[2]==='b'?-1:0) + 12) % 12;
  const quality = QUALITIES.find(([pattern]) => pattern.test(m[3]))[1];
  const pitches = quality.map(step => 48 + root + step);
  if (m[4]) pitches.unshift(36 + (natural[m[4]] + (m[5]==='#'?1:m[5]==='b'?-1:0) + 12) % 12);
  return pitches;
}

export function parseScore(abc) {
  const text = String(abc || '').replace(/\r/g, '');
  let unit = null, meter = [4,4], key = keySignature('C'), title = '';
  const tempos = [];   // {at (units of 1/unitDen... kept in whole notes), wholeSeconds}
  let tempo = null;
  const voices = new Map(), order = [];
  const voice = id => {
    if (!voices.has(id)) { voices.set(id, {id, name:id, time:0, notes:[], bars:[0], pending:null, local:{}, lastNote:null, broken:null, tuplet:null}); order.push(id); }
    return voices.get(id);
  };
  let current = null, inBody = false, sectionName = null;
  const chords = [], sections = [];
  const wholeUnit = () => 1 / (unit ?? 8);
  const barLength = () => meter[0] / meter[1];   // whole notes
  const setTempo = q => { if (!q) return; tempo = q; tempos.push({at: current ? current.time : 0, wholeSeconds: 60 / (q.perMinute * q.beat)}); };

  const field = (name, value) => {
    value = value.trim();
    if (name === 'T' && !title) title = value;
    else if (name === 'L') { const f = fraction(value); if (f) unit = Math.round(1 / f); }
    else if (name === 'M') { const m = /^(\d+)\/(\d+)/.exec(value); if (m) meter = [Number(m[1]), Number(m[2])]; else if (/^C\|/.test(value)) meter = [2,2]; else if (/^C/.test(value)) meter = [4,4]; }
    else if (name === 'Q') setTempo(tempoOf(value));
    else if (name === 'K') { key = keySignature(value); inBody = true; if (current) current.local = {}; }
    else if (name === 'V') {
      const m = /^(\S+)(.*)$/.exec(value); if (!m) return;
      const v = voice(m[1]); const named = /(?:^|\s)name="([^"]*)"/.exec(m[2]); if (named) v.name = named[1];
      if (inBody || !current) current = v;
    }
  };

  const lines = text.split('\n');
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    if (/^%/.test(line)) { const name = line.replace(/^%+/, '').trim(); if (name && inBody && !/^%/.test(name) && name.length <= 40) sectionName = name; continue; }
    const header = /^([A-Za-z]):(.*)$/.exec(line);
    if (header && !(inBody && /^[|[\]]/.test(header[2]))) {
      if ('wWsSNHRBDFGOPrSZI+'.includes(header[1]) && header[1] !== 'V') continue;   // lyrics, notes, metadata
      field(header[1], header[2]); continue;
    }
    if (!inBody) continue;
    if (!current) current = voice('Vocal');
    if (unit === null) unit = barLength() < 0.75 ? 16 : 8;
    parseMusic(line.replace(/%.*$/, ''));
  }

  function noteOn(v, pitch, duration, written) {
    if (v.pending && v.pending.pitch === pitch && v.lastNote) { v.lastNote.end += duration; v.pending = null; return v.lastNote; }
    const note = {pitch, start:v.time, end:v.time+duration, written};
    v.notes.push(note); v.lastNote = note; v.pending = null; return note;
  }
  function parseMusic(body) {
    const v = current;
    if (sectionName) { if (!sections.some(s => s.start === v.time)) sections.push({name:sectionName, start:v.time, voice:v.id}); sectionName = null; }
    let i = 0;
    const length = () => {   // duration multiplier after a note: 4, /2, 3/2, //, /
      const m = /^(\d*)(\/*)(\d*)/.exec(body.slice(i)); i += m[0].length;
      let value = m[1] ? Number(m[1]) : 1;
      if (m[2]) value /= m[3] ? Number(m[3]) * 2 ** (m[2].length - 1) : 2 ** m[2].length;
      return value;
    };
    const pitchAt = () => {
      const m = /^(\^\^|__|\^|_|=)?([A-Ga-g])([,']*)/.exec(body.slice(i)); if (!m) return null; i += m[0].length;
      const letter = m[2].toUpperCase();
      const octave = (m[2] === letter ? 0 : 12) + 12 * ([...m[3]].filter(c => c === "'").length - [...m[3]].filter(c => c === ',').length);
      const written = 60 + natural[letter] + octave, localKey = letter + octave;
      if (m[1]) v.local[localKey] = {'=':0,'_':-1,'__':-2,'^':1,'^^':2}[m[1]];
      return {pitch: written + (v.local[localKey] ?? key.signature[letter]), written};
    };
    const scale = d => {
      let value = d * wholeUnit();
      if (v.broken) { value *= v.broken; v.broken = null; }
      if (v.tuplet) { value *= v.tuplet.ratio; if (--v.tuplet.left <= 0) v.tuplet = null; }
      return value;
    };
    const bar = () => { v.local = {}; if (v.time > (v.bars.at(-1) ?? -1) + 1e-9) v.bars.push(v.time); };
    while (i < body.length) {
      const c = body[i];
      if (c === '"') { const end = body.indexOf('"', i + 1); const content = body.slice(i + 1, end < 0 ? body.length : end); i = end < 0 ? body.length : end + 1;
        if (content && !/^[\^_<>@]/.test(content) && /^[A-G]/.test(content)) chords.push({text:content, start:v.time, voice:v.id}); continue; }
      if (c === '!' || c === '+') { const end = body.indexOf(c, i + 1); i = end < 0 ? body.length : end + 1; continue; }
      if (c === '{') { const end = body.indexOf('}', i); i = end < 0 ? body.length : end + 1; continue; }   // grace notes take no time
      if (c === '[' && /^\[[A-Za-z]:/.test(body.slice(i))) { const end = body.indexOf(']', i); const inner = body.slice(i + 1, end < 0 ? body.length : end); i = end < 0 ? body.length : end + 1;
        field(inner[0], inner.slice(2)); if (inner[0] === 'V') return parseMusic(body.slice(i)); continue; }
      if (c === '|' || c === ':' || (c === '[' && /^\[[|\]]/.test(body.slice(i)))) {
        // Repeat marks and endings (|], ||, :|, |1, |[2) belong to the bar line; a chord in brackets after it does not.
        i++; while (i < body.length && (/[|:\]0-9,]/.test(body[i]) || (body[i] === '[' && /^\[[|\]0-9]/.test(body.slice(i))))) i++;
        bar(); continue;
      }
      if (c === '(') { const m = /^\((\d)(?::(\d*))?(?::(\d*))?/.exec(body.slice(i));
        if (m) { const p = Number(m[1]), q = Number(m[2] || ({2:3,3:2,4:3,6:2,8:3}[p] ?? 2)); v.tuplet = {ratio:q / p, left:Number(m[3] || p)}; i += m[0].length; }
        else i++; continue; }
      if (c === '>' || c === '<') { const n = /^[<>]+/.exec(body.slice(i))[0].length; i += n;
        const factor = 1 - 1 / 2 ** n;   // > : previous longer, next shorter
        const last = v.lastNote; const longer = c === '>';
        if (last && Math.abs(last.end - v.time) < 1e-9) { const span = last.end - last.start, delta = span * factor * (longer ? 1 : -1); last.end += delta; v.time += delta; }
        v.broken = longer ? 1 - factor : 1 + factor; continue; }
      if (c === 'Z' || c === 'X') { i++; const m = /^\d+/.exec(body.slice(i)); const count = m ? Number(m[0]) : 1; if (m) i += m[0].length;
        for (let n = 0; n < count; n++) { v.time += barLength(); if (n < count - 1) bar(); } v.pending = null; continue; }
      if (c === 'z' || c === 'x') { i++; v.time += scale(length()); v.pending = null; continue; }
      if (c === '[') {   // notes sounding together
        i++; const started = v.time, notes = []; let longest = 0;
        while (i < body.length && body[i] !== ']') { const p = pitchAt(); if (!p) { i++; continue; } const d = length(); notes.push({...p, d}); while (body[i] === '-') { i++; } }
        i++; const outer = length(); const span = scale((notes[0]?.d ?? 1) * outer);
        for (const p of notes) { v.time = started; noteOn(v, p.pitch, span, p.written); longest = Math.max(longest, span); }
        v.time = started + longest; continue;
      }
      if (/[\^_=A-Ga-g]/.test(c)) {
        const p = pitchAt(); if (!p) { i++; continue; }
        const duration = scale(length());
        if (p.pitch >= 0 && p.pitch <= 127) noteOn(v, p.pitch, duration, p.written);
        v.time += duration;
        if (body[i] === '-') { i++; v.pending = {pitch:p.pitch}; }
        continue;
      }
      i++;   // spaces, slurs, `, \, ties without a note, anything unknown
    }
  }

  // Whole-note time → seconds through the tempo map (default ♩=120).
  const map = (tempos.length ? tempos : [{at:0, wholeSeconds:2}]).slice().sort((a,b) => a.at - b.at);
  if (map[0].at > 0) map.unshift({at:0, wholeSeconds:map[0].wholeSeconds});
  const seconds = t => { let s = 0; for (let k = 0; k < map.length; k++) { const next = map[k+1]?.at ?? Infinity; if (t <= next) return s + (t - map[k].at) * map[k].wholeSeconds; s += (next - map[k].at) * map[k].wholeSeconds; } return s; };

  const voiceList = order.map(id => voices.get(id)).filter(v => v.notes.length || v.time > 0);
  const longest = voiceList.reduce((a, v) => (!a || v.time > a.time ? v : a), null);
  const total = longest ? longest.time : 0;
  chords.sort((a,b) => a.start - b.start);
  const chordRows = chords.filter((c, k) => !chords.slice(0, k).some(o => o.start === c.start)).map((c, k, list) => ({text:c.text, start:seconds(c.start), end:seconds(Math.min(list[k+1]?.start ?? total, total)), pitches:chordPitches(c.text), whole:c.start, wholeEnd:Math.min(list[k+1]?.start ?? total, total)}));
  const quarterBpm = tempo ? tempo.perMinute * tempo.beat * 4 : 120;
  return {
    title, key:key.name, meter:`${meter[0]}/${meter[1]}`, bpm:Math.round(quarterBpm * 10) / 10,
    voices: voiceList.map(v => ({id:v.id, name:v.name, notes:v.notes.map(n => ({pitch:n.pitch, start:seconds(n.start), end:seconds(n.end), whole:n.start, wholeEnd:n.end}))})),
    chords: chordRows,
    sections: sections.sort((a,b) => a.start - b.start).map(s => ({name:s.name, start:seconds(s.start)})),
    bars: (longest?.bars || [0]).filter(t => t < total - 1e-9).map(seconds),
    duration: seconds(total),
    tempoMap: map.map(t => ({at:t.at, wholeSeconds:t.wholeSeconds})),
    // Whole-note grid the accompaniment staff is written on (bars, unit note length, meter, key).
    grid: {bars:(longest?.bars || [0]).filter(t => t < total - 1e-9), total, unit:unit ?? 8, meter:[...meter], signature:{...key.signature}, fifths:key.fifths},
  };
}

// 코드 반주: the engines plan only the vocal line, an instrumental line for the gaps and chord symbols — the band's
// part is not in the score. The window adds a piano arpeggio made from those chords, written to sit with the melody:
// the bass note (the root or the slash bass, E2–D♯3) on every chord and bar, then the chord tones rising and falling
// in eighths (quarters above ♩=150) below the melody's lowest note in that chord; on a beat where the melody moves
// quickly (two or more notes) the arpeggio plays once and lets it through; a tone a semitone off (or in unison with)
// the sung note is swapped for its neighbour. It is derived from the chord symbols, never presented as played notes,
// and the ABC text and ABC export stay the engine's own.
export const ACCOMP_ID = 'Accomp';
const pitchClass = (letter, accidental) => (natural[letter] + (accidental === '#' ? 1 : accidental === 'b' ? -1 : 0) + 12) % 12;
function chordTones(text) {
  const m = /^([A-G])([#b]?)(.*?)(?:\/([A-G])([#b]?))?$/.exec(String(text).trim());
  if (!m) return null;
  const root = pitchClass(m[1], m[2]);
  let steps = QUALITIES.find(([pattern]) => pattern.test(m[3]))[1].map(step => step % 12);
  if (steps.length > 4) steps = steps.filter(step => step !== 7);   // a ninth chord leaves out its fifth
  return {bass: m[4] ? pitchClass(m[4], m[5]) : root, tones: [...new Set(steps.map(step => (root + step) % 12))]};
}
/** Bass, then chord tones from a fourth above it upward (1-5-8-10 for a triad), under the ceiling where possible. */
function arpeggioPool({bass: bassClass, tones}, ceiling) {
  const bass = 40 + (bassClass - 4 + 12) % 12, above = limit => { const out = []; for (let p = bass + 5; p <= limit && out.length < 4; p++) if (tones.includes(p % 12)) out.push(p); return out; };
  let upper = above(Math.min(ceiling, 69));
  if (upper.length < 3) upper = above(bass + 21);
  return [bass, ...upper];
}
export function withAccompaniment(parsed) {
  if (!parsed?.chords?.length || parsed.voices.some(v => v.id === ACCOMP_ID) || !parsed.grid) return parsed;
  const {grid} = parsed, melody = parsed.voices.flatMap(v => v.notes).sort((a, b) => a.whole - b.whole);
  const map = parsed.tempoMap?.length ? parsed.tempoMap : [{at: 0, wholeSeconds: 2}];
  const seconds = t => { let s = 0; for (let k = 0; k < map.length; k++) { const next = map[k + 1]?.at ?? Infinity; if (t <= next) return s + (t - map[k].at) * map[k].wholeSeconds; s += (next - map[k].at) * map[k].wholeSeconds; } return s; };
  const [count, unitOfBeat] = grid.meter, compound = unitOfBeat === 8 && count % 3 === 0 && count > 3;
  const beat = compound ? 3 / 8 : 1 / unitOfBeat, quarterBpm = parsed.bpm || 120;
  const step = compound ? 1 / 8 : quarterBpm >= 150 ? beat : beat / 2;
  const bars = grid.bars.map((start, k) => [start, grid.bars[k + 1] ?? grid.total]);
  const chords = parsed.chords.map(c => ({...c, tones: chordTones(c.text)})).filter(c => c.tones && c.wholeEnd > c.whole);
  const sounding = (from, to) => melody.filter(n => n.whole < to - 1e-9 && n.wholeEnd > from + 1e-9);
  const accompaniment = [];
  for (const [b0, b1] of bars) {
    for (const c of chords) {
      const s = Math.max(c.whole, b0), e = Math.min(c.wholeEnd, b1); if (e - s < 1e-9) continue;
      const near = sounding(c.whole, c.wholeEnd), pool = arpeggioPool(c.tones, near.length ? Math.min(...near.map(n => n.pitch)) - 3 : 69);
      const top = pool.length - 1;
      // Grid points from the bar start; the chord's own start is always one.
      const points = [s]; for (let t = b0 + Math.ceil((s - b0) / step - 1e-9) * step; t < e - 1e-9; t += step) if (t > s + 1e-9) points.push(t);
      let index = 0, last = null;
      for (let k = 0; k < points.length; k++) {
        const at = points[k], beatStart = b0 + Math.floor((at - b0) / beat + 1e-9) * beat;
        let end = Math.min(points[k + 1] ?? e, e);
        const busy = melody.filter(n => n.whole >= beatStart - 1e-9 && n.whole < beatStart + beat - 1e-9).length >= 2;
        if (busy && at > beatStart + 1e-9 && k > 0) continue;   // the melody moves: one note on this beat
        if (busy) end = Math.min(beatStart + beat, e);
        // Up from the bass to the top and back down without the bass: 0 1 2 3 2 1 2 3 …
        const wave = top <= 1 ? (index ? 1 : 0) : index === 0 ? 0 : 1 + ((index - 1) % (2 * top - 2) < top - 1 ? (index - 1) % (2 * top - 2) : 2 * top - 2 - (index - 1) % (2 * top - 2));
        let pitch = pool[wave]; index++;
        const sung = sounding(at, end).map(n => n.pitch);
        const clashes = p => sung.some(v => p === v || [1, 11].includes(((p - v) % 12 + 12) % 12));
        if (wave > 0 && clashes(pitch)) pitch = [pool[wave - 1], pool[wave + 1]].find(p => p !== undefined && p !== pool[0] && !clashes(p)) ?? pitch;
        if (last && last.pitch === pitch && Math.abs(last.wholeEnd - at) < 1e-9 && wave > 0) pitch = pool[Math.max(1, wave - 1)] === pitch ? pool[Math.min(top, wave + 1)] : pool[Math.max(1, wave - 1)];
        last = {whole: at, wholeEnd: end, pitch, pitches: [pitch]};
        accompaniment.push(last);
      }
    }
  }
  if (!accompaniment.length) return parsed;
  accompaniment.sort((a, b) => a.whole - b.whole);
  const notes = accompaniment.map(a => ({pitch: a.pitch, start: seconds(a.whole), end: seconds(a.wholeEnd), whole: a.whole, wholeEnd: a.wholeEnd}));
  return {...parsed, voices: [...parsed.voices, {id: ACCOMP_ID, name: '코드 반주', derived: true, notes}], accompaniment, accompanimentChords: chords.length};
}

// The staff abcjs draws: one whole-bar rest per bar for a multi-bar rest (abcjs draws Z4 as one column, so the other
// voices' bars would no longer line up) and the 코드 반주 voice on a bass staff beneath, written bar for bar into each
// system the engine wrote (`V: Vocal …` / `V: Ins …` blocks).
export function staffAbc(abc, parsed) {
  const text = String(abc || '').replace(/\r/g, '');
  const header = k => new RegExp(`^${k}:\\s*(\\d+)\\/(\\d+)`, 'm').exec(text);
  const m = header('M'), l = header('L'), units = m && l ? (Number(m[1]) / Number(m[2])) / (Number(l[1]) / Number(l[2])) : 0;
  const wholeRest = Number.isInteger(units) && units > 0 ? `z${units}` : 'Z';
  let lines = text.split('\n').map(line => /^[A-Za-z]:|^%/.test(line) ? line : line.replace(/(^|\|)(\s*)Z(\d*)(?=\s*(\||$))/g, (_m, bar, space, n) => bar + space + Array.from({length: Math.max(1, Number(n || 1))}, () => wholeRest).join('|')));
  const keyAt = lines.findIndex(line => /^K:/.test(line));
  const bodyVoice = line => /^V:\s*(\S+)/.exec(line)?.[1];
  const firstVoice = lines.slice(keyAt + 1).map(bodyVoice).find(Boolean);
  const accompaniment = parsed?.accompaniment || [], grid = parsed?.grid;
  if (keyAt < 0 || !firstVoice || !accompaniment.length || !grid?.bars?.length) return {abc: lines.join('\n'), voices: declared(lines)};

  // One ABC bar per score bar.
  const unit = grid.unit, lengths = [1, 3/4, 1/2, 3/8, 1/4, 3/16, 1/8, 1/16, 1/32, 1/64].map(f => f * unit).filter(n => Number.isInteger(n) && n >= 1);
  const pieces = n => { const out = []; for (const size of lengths) while (n >= size) { out.push(size); n -= size; } return out; };
  const flats = grid.fifths < 0, spell = flats ? ['C', '_D', 'D', '_E', 'E', 'F', '_G', 'G', '_A', 'A', '_B', 'B'] : ['C', '^C', 'D', '^D', 'E', 'F', '^F', 'G', '^G', 'A', '^A', 'B'];
  const bars = grid.bars.map((start, k) => [start, grid.bars[k + 1] ?? grid.total]);
  const written = bars.map(([b0, b1]) => {
    const local = {}, tokens = [];   // [text, start]: notes inside a beat are beamed (no space), beats are spaced
    const name = pitch => {
      const spelled = spell[pitch % 12], letter = spelled.at(-1), accidental = spelled.length > 1 ? (spelled[0] === '^' ? 1 : -1) : 0;
      const octave = Math.floor((pitch - accidental) / 12) - 5, place = letter + octave;
      const mark = (local[place] ?? grid.signature[letter] ?? 0) === accidental ? '' : accidental === 1 ? '^' : accidental === -1 ? '_' : '=';
      local[place] = accidental;
      return mark + (octave >= 1 ? letter.toLowerCase() + "'".repeat(octave - 1) : letter + ','.repeat(-octave));
    };
    let at = b0;
    const rest = n => { for (const size of pieces(n)) { tokens.push(['z' + (size === 1 ? '' : size), at]); at += size / unit; } };
    for (const c of accompaniment) {
      const s = Math.max(c.whole, b0), e = Math.min(c.wholeEnd, b1); if (e - s < 1e-9) continue;
      const gap = Math.round((s - at) * unit); if (gap > 0) rest(gap);
      const names = c.pitches.map(name), chord = names.length > 1 ? '[' + names.join('') + ']' : names[0], parts = pieces(Math.round((e - s) * unit));
      let from = s; parts.forEach((size, i) => { tokens.push([chord + (size === 1 ? '' : size) + (i < parts.length - 1 || c.wholeEnd > b1 + 1e-9 ? '-' : ''), from]); from += size / unit; });
      at = e;
    }
    const tail = Math.round((b1 - at) * unit); if (tail > 0) rest(tail);
    const [count, of] = grid.meter, beat = of === 8 && count % 3 === 0 && count > 3 ? 3 / 8 : 1 / of;
    return tokens.map(([text, start], k) => (k && Math.abs((start - b0) / beat - Math.round((start - b0) / beat)) < 1e-6 ? ' ' : '') + text).join('') || wholeRest;
  });

  // Bars in each system of the first voice → the same bars of 코드 반주 after that system's last block.
  const barsIn = line => { const clean = line.replace(/"[^"]*"/g, '').replace(/![^!]*!/g, ''); const runs = (clean.match(/\|+/g) || []).length; return Math.max(0, runs - (/^\s*(\[?\|)/.test(clean) ? 1 : 0)); };
  const out = lines.slice(0, keyAt), before = [], systems = []; let currentVoice = null;
  for (const line of lines.slice(keyAt + 1)) {
    const id = bodyVoice(line);
    if (id) { currentVoice = id; if (id === firstVoice) systems.push({lines: [], bars: 0}); }
    if (!systems.length) { before.push(line); continue; }   // anything before the first block
    const system = systems.at(-1); system.lines.push(line);
    if (!id && currentVoice === firstVoice && !/^[A-Za-z]:|^%/.test(line)) system.bars += barsIn(line);
  }
  out.push(`V: ${ACCOMP_ID} clef=bass name="코드 반주" snm="반주"`, lines[keyAt], ...before);
  let next = 0;
  systems.forEach((system, k) => {
    // Right after the system's last line of music: a blank line would end the tune, a comment belongs to what follows.
    const last = system.lines.findLastIndex(line => line.trim() && !/^%/.test(line));
    out.push(...system.lines.slice(0, last + 1));
    const count = k === systems.length - 1 ? Math.max(system.bars, written.length - next) : system.bars;
    if (count) {
      const chunk = Array.from({length: count}, (_x, i) => written[next + i] ?? wholeRest); next += count;
      out.push(`V: ${ACCOMP_ID}`, chunk.join('|') + '|');
    }
    out.push(...system.lines.slice(last + 1));
  });
  return {abc: out.join('\n'), voices: declared(out)};
}
// Voices in the order abcjs numbers them (abcjs-v0, v1, …): declared in the header first, then new ones in the body.
function declared(lines) {
  const ids = [];
  for (const line of lines) { const m = /^V:\s*(\S+)(.*)$/.exec(line); if (m && !ids.some(v => v.id === m[1])) ids.push({id: m[1], name: /name="([^"]*)"/.exec(m[2])?.[1] || m[1]}); }
  return ids.map(v => v.id === ACCOMP_ID ? 'acc' : /vocal/i.test(v.id + v.name) ? 'vocal' : 'ins');
}

// Standard MIDI file (format 1, 480 ticks per quarter): a tempo track, one track per voice and a chord track (the
// 코드 반주 voice when the score has one).
export function scoreMidi(parsed) {
  const ppq = 480, ticks = whole => Math.round(whole * 4 * ppq);
  const varLen = n => { const bytes = [n & 0x7f]; while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80); return bytes; };
  const text = (type, value) => { const data = [...Buffer.from(value, 'utf8')]; return [0xff, type, ...varLen(data.length), ...data]; };
  const track = events => {
    events.sort((a, b) => a.t - b.t || a.order - b.order);
    const out = []; let last = 0;
    for (const e of events) { out.push(...varLen(Math.max(0, e.t - last)), ...e.bytes); last = Math.max(last, e.t); }
    out.push(0, 0xff, 0x2f, 0);
    return Buffer.concat([Buffer.from('MTrk'), Buffer.from([out.length >>> 24, (out.length >>> 16) & 255, (out.length >>> 8) & 255, out.length & 255]), Buffer.from(out)]);
  };
  const [num, den] = parsed.meter.split('/').map(Number);
  const tempoEvents = [{t:0, order:0, bytes:text(0x03, parsed.title || 'Boks Music')}, {t:0, order:1, bytes:[0xff, 0x58, 4, num, Math.log2(den) | 0, 24, 8]}];
  for (const t of parsed.tempoMap) { const usPerQuarter = Math.round(t.wholeSeconds / 4 * 1e6); tempoEvents.push({t:ticks(t.at), order:2, bytes:[0xff, 0x51, 3, usPerQuarter >> 16, (usPerQuarter >> 8) & 255, usPerQuarter & 255]}); }
  const noteTrack = (name, notes, channel, program) => {
    const events = [{t:0, order:0, bytes:text(0x03, name)}, {t:0, order:1, bytes:[0xc0 | channel, program]}];
    for (const n of notes) { events.push({t:ticks(n.whole), order:3, bytes:[0x90 | channel, n.pitch, 96]}, {t:ticks(n.wholeEnd), order:2, bytes:[0x80 | channel, n.pitch, 0]}); }
    return track(events);
  };
  const tracks = [track(tempoEvents), ...parsed.voices.map((v, k) => noteTrack(v.name || v.id, v.notes, k % 9, /vocal/i.test(v.id + v.name) ? 53 : 0))];
  if (parsed.chords.length && !parsed.voices.some(v => v.id === ACCOMP_ID)) {
    const chordNotes = parsed.chords.filter(c => c.wholeEnd > c.whole).flatMap(c => c.pitches.map(pitch => ({pitch, whole:c.whole, wholeEnd:c.wholeEnd})));
    tracks.push(noteTrack('Chords', chordNotes, parsed.voices.length % 9, 0));
  }
  const header = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, ppq >> 8, ppq & 255]);
  return Buffer.concat([header, ...tracks]);
}

// The score file kept next to a song's audio (score.abc), written by the engines' jobs; older YuE2 songs keep it
// only inside replay.json, from which it is extracted once.
export const scorePath = audioPath => path.join(path.dirname(audioPath), 'score.abc');
export async function extractReplayScore(audioPath) {
  try {
    const replay = JSON.parse(await readFile(path.join(path.dirname(audioPath), 'replay.json'), 'utf8'));
    if (typeof replay?.abc !== 'string' || !/^K:/m.test(replay.abc) || !parseScore(replay.abc).voices.some(v => v.notes.length)) return null;
    const file = scorePath(audioPath); await writeFile(file, replay.abc.trim() + '\n', {encoding:'utf8', flag:'wx'}).catch(error => { if (error.code !== 'EEXIST') throw error; });
    return file;
  } catch { return null; }
}

// Score seconds → audio seconds through the alignment knots ([score, audio] pairs, both rising); outside the knots
// the nearest segment's offset holds.
export function warpTime(knots, t) {
  if (!knots?.length) return t;
  if (t <= knots[0][0]) return t + knots[0][1] - knots[0][0];
  for (let k = 1; k < knots.length; k++) {
    const [s0, a0] = knots[k - 1], [s1, a1] = knots[k];
    if (t <= s1) return s1 > s0 ? a0 + (t - s0) * (a1 - a0) / (s1 - s0) : a1;
  }
  const [s, a] = knots.at(-1); return t + a - s;
}
export function warpScore(parsed, knots) {
  const w = t => Math.max(0, warpTime(knots, t));
  return {...parsed,
    voices: parsed.voices.map(v => ({...v, notes: v.notes.map(n => ({...n, start: w(n.start), end: Math.max(w(n.start) + 0.02, w(n.end)), scoreStart: n.start}))})),
    chords: parsed.chords.map(c => ({...c, start: w(c.start), end: w(c.end)})),
    sections: parsed.sections.map(s => ({...s, start: w(s.start)})),
    bars: parsed.bars.map(w), duration: w(parsed.duration)};
}
