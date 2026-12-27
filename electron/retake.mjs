// 구간 다시 만들기 (ACE Music Retake): the score helpers that pick where ACE may start a new score and merge a new
// passage back into the original score, and the audio helpers that join the new take to the original song at a bar.
// Everything here is pure (no files, no engine) so it is tested on its own (tests/retake.test.mjs).
import {writeFile} from 'node:fs/promises';

// ---- Score ---------------------------------------------------------------------------------------------------------
const FIELD = /^([A-Za-z]):/;
const voiceOf = line => (line.match(/^\[?V:\s*([^\]\s]+)/) || [])[1] || '';
/** Bars of a content line: split at top-level bar lines (outside "chords" and !decorations!), multi-bar rests expanded. */
export function splitBars(line) {
  const bars = []; let cur = '', quote = false, deco = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' && !deco) quote = !quote;
    else if (c === '!' && !quote) deco = !deco;
    if (c === '|' && !quote && !deco) {
      while (line[i + 1] === '|' || line[i + 1] === ']' || line[i + 1] === ':') { cur += c; i++; }
      cur += '|'; bars.push(cur); cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim()) bars.push(cur);
  // Z3| is three bars of rest.
  return bars.flatMap(bar => { const m = bar.replace(/"[^"]*"/g, '').match(/^\s*Z(\d*)\s*(\|+)$/); const n = m ? Number(m[1] || 1) : 1; return n > 1 ? Array.from({length: n}, () => 'Z|') : [bar]; });
}
/**
 * The score as written by the engines: header (through K:), then systems — each the block of every voice for the same
 * bars, with the comment lines (sections) before it. `end` is the text offset where the system's last line ends.
 */
export function scoreSystems(abc) {
  const text = String(abc).replace(/\r\n?/g, '\n'), lines = text.split('\n');
  const keyAt = lines.findIndex(line => /^K:/.test(line));
  if (keyAt < 0) throw new Error('악보에 조표(K:)가 없습니다.');
  const header = lines.slice(0, keyAt + 1), systems = [];
  let first = '', pending = [], current = null, voice = null, offset = header.join('\n').length + 1, bar = 0;
  for (let i = keyAt + 1; i < lines.length; i++) {
    const line = lines[i], id = voiceOf(line), end = offset + line.length;
    offset = end + 1;
    if (id) {
      if (!first) first = id;
      if (id === first) { if (current) bar += current.bars; current = {pre: pending, voices: [], start: bar, bars: 0, end}; systems.push(current); pending = []; }
      if (!current) { pending.push(line); continue; }
      voice = {id, head: line, fields: [], bars: []}; current.voices.push(voice); current.end = end; continue;
    }
    if (!line.trim() || /^%/.test(line)) { if (current && !line.trim()) continue; pending.push(line); continue; }
    if (!voice) { pending.push(line); continue; }
    if (FIELD.test(line) && !/\|/.test(line)) voice.fields.push(line); else voice.bars.push(...splitBars(line));
    current.end = end;
    if (voice.id === first) current.bars = voice.bars.length;
  }
  return {header, systems, first, trailing: pending, text};
}
/** Where a new score may start (ACE keeps a literal prefix of its score that ends on a bar line: system starts). */
export function systemStarts(abc) { return scoreSystems(abc).systems.map(s => s.start); }
/** The literal score prefix ACE keeps for a retake from `bar` (a system start); the header alone for bar 0. */
export function abcPrefixAt(abc, bar) {
  const {header, systems, text} = scoreSystems(abc);
  const index = systems.findIndex(s => s.start === bar);
  if (index < 0) throw new Error('멜로디를 다시 쓰는 구간은 악보 줄의 시작 마디에서만 시작할 수 있습니다.');
  const prefix = index === 0 ? header.join('\n') + '\n' : text.slice(0, systems[index - 1].end);
  if (!text.startsWith(prefix) || (index > 0 && !/[|\]:]$/.test(prefix.trimEnd()))) throw new Error('악보 앞부분을 만들지 못했습니다.');
  return prefix;
}
/** Section names in order with the bar they start at (from the % comment lines before each system). */
export function scoreSections(abc) {
  const out = [];
  for (const s of scoreSystems(abc).systems) for (const line of s.pre) { const name = line.replace(/^%\s*/, '').trim(); if (name) out.push({name, bar: s.start}); }
  return out;
}
/** A bar of the original mapped into a new score: the same section start (by order and name) when it is one. */
export function mapBar(origAbc, newAbc, bar) {
  const a = scoreSections(origAbc), b = scoreSections(newAbc), k = a.findIndex(s => s.bar === bar);
  if (k >= 0 && b[k] && b[k].name.toLowerCase() === a[k].name.toLowerCase()) return b[k].bar;
  return bar;
}
function fieldsAt(header, systems, bar, voiceId) {
  const state = {};
  for (const line of header) { const m = line.match(FIELD); if (m && 'MLQK'.includes(m[1])) state[m[1]] = line; }
  for (const s of systems) { if (s.start >= bar) break; for (const v of s.voices) if (v.id === voiceId) for (const f of v.fields) { const m = f.match(FIELD); if (m) state[m[1]] = f; } }
  return state;
}
const lineOf = (voice, bars) => [voice.head, ...voice.fields, ...(bars.length ? [bars.join('')] : [])];
/**
 * Pieces of scores joined into one: each piece gives the bars [start, end) of every voice of its score (end omitted:
 * to the end). Section comments come with the systems a piece starts at; meter, key, unit length and tempo in force
 * at each joint are restated where the two sides differ, so every part of the result keeps its own notes and settings.
 */
export function spliceScores(pieces) {
  const parts = pieces.map(p => ({...p, S: scoreSystems(p.abc)}));
  const out = [...parts[0].S.header]; let prev = null;
  for (const p of parts) {
    const {S} = p, last = S.systems[S.systems.length - 1], total = last ? last.start + last.bars : 0, end = Math.min(p.end ?? total, total);
    if (end <= p.start) continue;
    let first = true;
    for (const s of S.systems) {
      if (s.start + s.bars <= p.start) continue;
      if (s.start >= end) break;
      const skip = Math.max(0, p.start - s.start), take = Math.min(s.bars, end - s.start);
      if (!skip) out.push(...s.pre);
      for (const v of s.voices) {
        let fields = v.fields;
        if (first && prev) {
          const want = fieldsAt(S.header, S.systems, p.start, v.id), have = fieldsAt(prev.S.header, prev.S.systems, prev.end, v.id);
          const restate = Object.keys(want).filter(k => want[k] !== have[k] && !v.fields.some(f => f.startsWith(k + ':'))).map(k => want[k]);
          fields = [...restate, ...v.fields];
        }
        out.push(...lineOf({...v, fields}, v.bars.slice(skip, take)));
      }
      first = false;
    }
    prev = {S, end};
  }
  out.push(...parts[parts.length - 1].S.trailing.filter(line => line.trim()));
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
/**
 * The new score up to `newEnd` bars, then the original from `origEnd` (이 구간만 with a new melody): the outside of the
 * chosen passage keeps the original notes, so the score still matches the joined audio.
 */
export function mergeScores(newAbc, origAbc, newEnd, origEnd) {
  return spliceScores([{abc: newAbc, start: 0, end: newEnd}, {abc: origAbc, start: origEnd}]);
}
/** Total bars of a score. */
export function scoreBars(abc) { const {systems} = scoreSystems(abc), last = systems[systems.length - 1]; return last ? last.start + last.bars : 0; }
/** A section name without its number: "verse 2" and "Verse" are one kind of section (the same melody). */
export const sectionKind = name => String(name).toLowerCase().replace(/[\s_-]*\d+$/, '').trim();
/** Every section of the score with its bars [start, end), in order. */
export function sectionRanges(abc) {
  const total = scoreBars(abc), list = scoreSections(abc).filter((s, i, all) => all.findIndex(x => x.bar === s.bar) === i);
  return list.map((s, i) => ({name: s.name, kind: sectionKind(s.name), start: s.bar, end: list[i + 1]?.bar ?? total})).filter(r => r.end > r.start);
}
/** The other sections of the same kind as the whole section [start, end) (none when the bars are not one section). */
export function sameSections(abc, start, end) {
  const all = sectionRanges(abc), own = all.find(r => r.start === start && r.end === end);
  return own ? all.filter(r => r !== own && r.kind === own.kind) : [];
}
/**
 * 같은 이름 구간 함께 바꾸기: the score with every target section replaced by the bars of `passage` (all bars of this
 * score). Returns the score and its layout — the pieces in order, each either kept bars of this score (`kept`) or a
 * copy of the passage (`copy`), with where they sit in the new score.
 */
export function copyPassage(abc, passage, targets) {
  const sorted = [...targets].sort((a, b) => a.start - b.start), length = passage.end - passage.start, total = scoreBars(abc);
  const pieces = [], layout = []; let at = 0, pos = 0;
  for (const t of sorted) {
    if (t.start < at || t.end > total || (t.start < passage.end && t.end > passage.start)) throw new Error('함께 바꿀 구간이 서로 겹칩니다.');
    if (t.start > at) { pieces.push({abc, start: at, end: t.start}); layout.push({kind: 'kept', from: at, to: t.start, start: pos}); pos += t.start - at; }
    pieces.push({abc, start: passage.start, end: passage.end}); layout.push({kind: 'copy', from: t.start, to: t.end, start: pos, length}); pos += length; at = t.end;
  }
  if (at < total) { pieces.push({abc, start: at}); layout.push({kind: 'kept', from: at, to: total, start: pos}); pos += total - at; }
  return {abc: spliceScores(pieces), layout, bars: pos};
}
/** A bar of the score before copyPassage in the score after it (bars outside the replaced sections). */
export function keptBar(layout, bar) {
  for (const part of layout) if (part.kind === 'kept' && bar >= part.from && bar <= part.to) return part.start + bar - part.from;
  return bar;
}

// ---- Audio ---------------------------------------------------------------------------------------------------------
/** Onset strength of interleaved stereo audio (positive log-energy flux) at `hop` samples. */
function onsets(x, channels, from, to, hop) {
  const frames = Math.max(0, Math.floor((to - from) / hop)), env = new Float32Array(frames); let prev = 0;
  for (let f = 0; f < frames; f++) {
    let e = 1e-9; const a = (from + f * hop) * channels, b = a + hop * channels;
    for (let i = Math.max(0, a); i < Math.min(x.length, b); i++) e += x[i] * x[i];
    const l = Math.log(e); env[f] = f ? Math.max(0, l - prev) : 0; prev = l;
  }
  return env;
}
/**
 * The joint between two takes moved so their beats line up: the onset envelopes around `a` (in x) and `b` (in y) are
 * cross-correlated within ±maxLag seconds and `a` is shifted by the best lag (samples per channel).
 */
export function alignJoint(x, a, y, b, {rate = 48000, channels = 2, span = 4, maxLag = 0.25} = {}) {
  const hop = 256, half = Math.round(span * rate), lagFrames = Math.round(maxLag * rate / hop);
  const ex = onsets(x, channels, a - half - lagFrames * hop, a + half + lagFrames * hop, hop), ey = onsets(y, channels, b - half, b + half, hop);
  let best = 0, score = -Infinity;
  for (let lag = -lagFrames; lag <= lagFrames; lag++) {
    let s = 0; for (let i = 0; i < ey.length; i++) { const j = i + lag + lagFrames; if (j >= 0 && j < ex.length) s += ex[j] * ey[i]; }
    if (s > score) { score = s; best = lag; }
  }
  return a + best * hop;
}
/** x[0:a) then y[b:), joined with an equal-power crossfade of `fade` samples that ends at the joint. */
export function join(x, a, y, b, {channels = 2, fade = 1200} = {}) {
  a = Math.max(fade, Math.min(a, x.length / channels)); b = Math.max(fade, Math.min(b, y.length / channels));
  const head = a - fade, out = new Float32Array((head + (y.length / channels - (b - fade))) * channels);
  out.set(x.subarray(0, head * channels), 0);
  for (let i = 0; i < fade; i++) {
    const t = (i + 0.5) / fade, gx = Math.cos(t * Math.PI / 2), gy = Math.sin(t * Math.PI / 2);
    for (let c = 0; c < channels; c++) out[(head + i) * channels + c] = (x[(head + i) * channels + c] || 0) * gx + (y[(b - fade + i) * channels + c] || 0) * gy;
  }
  out.set(y.subarray(b * channels), (head + fade) * channels);
  return out;
}
/**
 * Audio pieces joined in order: each {src, from, to} in samples per channel (the first starts at 0; `to` omitted on the
 * last: to its end). A joint lines the beats up (alignJoint): a piece of new material (`shiftIn`) moves its own start,
 * otherwise the end of what came before moves, so the original keeps its bar positions on both sides of a new passage.
 * An `exact` piece joins without moving (the same samples on both sides, as a sound retake before its cut). Equal-power
 * fades. Returns the audio and each joint: where it sits in the result (`at`) and where in its piece the audio after it
 * begins (`from`), in seconds, with the piece's `label`.
 */
export function spliceAudio(pieces, {rate = 48000, channels = 2, fade = 1200} = {}) {
  let out = pieces[0].src, pos = pieces[0].to; const joints = [];
  for (let k = 1; k < pieces.length; k++) {
    const p = pieces[k], f = p.fade ?? fade;
    let a = pos, b = p.from;
    if (!p.exact) { if (p.shiftIn) b = alignJoint(p.src, p.from, out, pos, {rate, channels}); else a = alignJoint(out, pos, p.src, p.from, {rate, channels}); }
    a = Math.max(f, Math.min(a, out.length / channels)); b = Math.max(f, b);
    out = join(out, a, p.src, b, {channels, fade: f});
    joints.push({at: a / rate, from: b / rate, ...(p.label ? {into: p.label} : {})});
    if (p.to !== undefined && p.to !== null) pos = a + (p.to - b);
  }
  return {samples: out, joints};
}
/** Lookahead peak limiter (5 ms attack, 80 ms release) that keeps every sample within `ceiling`. */
export function limit(x, {channels = 2, rate = 48000, ceiling = 0.89} = {}) {
  let peak = 0; for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  if (peak <= ceiling) return x;
  const n = x.length / channels, need = new Float32Array(n), look = Math.round(0.005 * rate), rel = Math.exp(-1 / (0.08 * rate));
  for (let i = 0; i < n; i++) { let p = 0; for (let c = 0; c < channels; c++) p = Math.max(p, Math.abs(x[i * channels + c])); need[i] = p > ceiling ? ceiling / p : 1; }
  // The gain falls ahead of a peak (minimum over the lookahead) and recovers with the release.
  const gain = new Float32Array(n); let g = 1;
  const queue = []; // monotonic deque of indices for the window minimum
  for (let i = 0; i < n + look; i++) {
    if (i < n) { while (queue.length && need[queue[queue.length - 1]] >= need[i]) queue.pop(); queue.push(i); }
    const at = i - look; if (at < 0) continue;
    while (queue[0] < at) queue.shift();
    const target = need[queue[0]];
    g = target < g ? target : 1 - (1 - g) * rel; if (g > 1) g = 1;
    gain[at] = Math.min(g, need[at]);
  }
  const out = new Float32Array(x.length);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) out[i * channels + c] = x[i * channels + c] * gain[i];
  return out;
}
/** 24-bit PCM WAV. */
export async function writeWav24(file, samples, {rate = 48000, channels = 2} = {}) {
  const data = Buffer.alloc(samples.length * 3), header = Buffer.alloc(44);
  for (let i = 0; i < samples.length; i++) data.writeIntLE(Math.max(-8388608, Math.min(8388607, Math.round(samples[i] * 8388607))), i * 3, 3);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(channels, 22); header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * 3, 28); header.writeUInt16LE(channels * 3, 32); header.writeUInt16LE(24, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
  await writeFile(file, Buffer.concat([header, data]), {flag: 'wx'});
}
