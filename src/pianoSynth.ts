// 피아노로 듣기: plays the score (vocal melody, instrument melody, 코드 반주) on one sampled grand piano — VCSL Keys
// grand "K" by Versilian Studios, CC0 (src/assets/piano/SOURCE.txt): sustains every two or three semitones in three
// velocity layers with their natural decay, and the damper sound of each key. pianoPerformance decides every note's
// velocity and key release; the velocity picks the layer (the tone) and the loudness, as the SFZ map does. Notes are
// scheduled a little ahead on the AudioContext clock; the song time it reports is what the score window draws, so
// the roll, the staff and the keys follow it.
import { perform, velocityGain, velocityLayer, type PianoNote, type Stroke } from './pianoPerformance';

export type { PianoNote } from './pianoPerformance';
const files = import.meta.glob('./assets/piano/*.ogg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
type Sample = { pitch: number; layer: number; cents: number; release: boolean; url: string; buffer?: AudioBuffer };
const SAMPLES: Sample[] = Object.entries(files).flatMap(([path, url]) => {
  const m = /\/(p|r)(\d+)(?:_v(\d+))?_t(-?\d+)\.ogg$/.exec(path);
  return m ? [{ pitch: Number(m[2]), layer: Number(m[3] ?? 0), cents: Number(m[4]), release: m[1] === 'r', url }] : [];
}).sort((a, b) => a.pitch - b.pitch || a.layer - b.layer);
const LAYERS = [...new Set(SAMPLES.filter(s => !s.release).map(s => s.layer))].sort((a, b) => a - b);

type Playing = { source: AudioBufferSourceNode; gain: GainNode; end: number };

/** The melody leads; 코드 반주 sits under it through its lower velocities. */
const PART_GAIN = { vocal: 1, ins: 0.92, acc: 0.95 } as const;
/** SFZ: ampeg_release 0.4 s; the damper sound fades 4 dB for every second the key was held (rt_decay). */
const LOOKAHEAD = 0.25, TICK = 50, RELEASE = 0.4, RT_DECAY = 4, DAMPER = 0.7;

export class PianoPlayer {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private notes: Stroke[] = [];
  private loaded: Promise<void> | null = null;
  private startedAt = 0; private songAt = 0; private next = 0;
  private timer = 0;
  private live: Playing[] = [];
  private muted = new Set<string>();
  playing = false;
  private pausedAt = 0;
  constructor(private onChange: () => void) {}

  static available() { return SAMPLES.length > 0; }
  /** The score's notes, with the bar starts, the meter and the sections for the accents and dynamics. */
  setNotes(notes: PianoNote[], bars: number[] = [], meter = '4/4', sections: { name: string; start: number }[] = []) { this.notes = perform(notes, bars, meter, sections); }
  /** Parts left out from the next note on (notes already sounding finish). */
  setMuted(parts: string[]) { this.muted = new Set(parts); }

  /** Decodes the samples once (about 1 s); later calls reuse them. */
  load() {
    if (this.loaded) return this.loaded;
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    const ctx = this.ctx, comp = ctx.createDynamicsCompressor(); comp.threshold.value = -10; comp.ratio.value = 2.5; comp.attack.value = 0.004; comp.release.value = 0.2;
    this.out = ctx.createGain(); this.out.gain.value = 0.85;
    // A short, soft room so dry samples do not sound boxed in.
    const room = ctx.createConvolver(), length = Math.round(ctx.sampleRate * 2.2), impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = impulse.getChannelData(ch); for (let i = 0; i < length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3.6); }
    room.buffer = impulse; const wet = ctx.createGain(); wet.gain.value = 0.16;
    this.out.connect(comp); this.out.connect(room); room.connect(wet); wet.connect(comp); comp.connect(ctx.destination);
    this.loaded = Promise.all(SAMPLES.map(async s => { const data = await (await fetch(s.url)).arrayBuffer(); s.buffer = await ctx.decodeAudioData(data); })).then(() => undefined);
    return this.loaded;
  }

  /** Song seconds now. */
  time() { return this.playing && this.ctx ? this.songAt + (this.ctx.currentTime - this.startedAt) : this.pausedAt; }

  async play(from = this.pausedAt) {
    await this.load(); const ctx = this.ctx!;
    if (ctx.state === 'suspended') await ctx.resume();
    this.stopVoices(0.03);
    this.songAt = Math.max(0, from); this.startedAt = ctx.currentTime + 0.05; this.playing = true;
    this.next = this.notes.findIndex(n => n.off > this.songAt); if (this.next < 0) this.next = this.notes.length;
    clearInterval(this.timer); this.timer = window.setInterval(() => this.schedule(), TICK); this.schedule();
    this.onChange();
  }
  pause() {
    if (!this.playing) return;
    this.pausedAt = this.time(); this.playing = false; clearInterval(this.timer); this.stopVoices(0.12); this.onChange();
  }
  seek(t: number) { if (this.playing) void this.play(t); else { this.pausedAt = Math.max(0, t); this.onChange(); } }
  toggle() { if (this.playing) this.pause(); else void this.play(); }
  dispose() { clearInterval(this.timer); this.playing = false; this.stopVoices(0.02); const ctx = this.ctx; this.ctx = null; if (ctx) setTimeout(() => void ctx.close(), 80); }

  private schedule() {
    const ctx = this.ctx; if (!ctx || !this.playing) return;
    const horizon = this.time() + LOOKAHEAD;
    while (this.next < this.notes.length && this.notes[this.next].at < horizon) {
      const n = this.notes[this.next++]; if (this.muted.has(n.part) || n.off <= this.songAt) continue;
      const startSong = Math.max(n.at, this.songAt), when = this.startedAt + (startSong - this.songAt);
      this.strike(n, when, when + Math.max(0.08, n.off - startSong), startSong > n.at + 0.01);
    }
    const now = ctx.currentTime; this.live = this.live.filter(v => v.end > now);
    if (this.next >= this.notes.length && !this.live.length && this.time() > (this.notes.at(-1)?.off ?? 0) + 0.5) { this.pausedAt = 0; this.playing = false; clearInterval(this.timer); this.onChange(); }
  }

  private nearest(pitch: number, test: (s: Sample) => boolean) {
    let best: Sample | null = null;
    for (const s of SAMPLES) if (s.buffer && test(s) && (!best || Math.abs(s.pitch - pitch) < Math.abs(best.pitch - pitch))) best = s;
    return best;
  }
  private voice(sample: Sample, pitch: number, when: number) {
    const ctx = this.ctx!, source = ctx.createBufferSource(), gain = ctx.createGain();
    source.buffer = sample.buffer!; source.playbackRate.value = 2 ** ((pitch - sample.pitch) / 12 + sample.cents / 1200);
    source.connect(gain); gain.connect(this.out!); source.start(when);
    return { source, gain, length: sample.buffer!.duration / source.playbackRate.value };
  }

  /** One key: the sustain of the velocity's layer, released at off, then the damper. A note joined in the middle
   *  (play from a seek) comes in softly instead of striking again. */
  private strike(n: Stroke, when: number, off: number, joined: boolean) {
    const wanted = velocityLayer(n.vel), layer = LAYERS.reduce((a, b) => (Math.abs(b - wanted) < Math.abs(a - wanted) ? b : a), LAYERS[0]);
    const sample = this.nearest(n.pitch, s => !s.release && s.layer === layer); if (!sample) return;
    const level = velocityGain(n.vel) * PART_GAIN[n.part] * (joined ? 0.5 : 1);
    const { source, gain, length } = this.voice(sample, n.pitch, when), sampleEnd = when + length;
    gain.gain.setValueAtTime(0, when); gain.gain.linearRampToValueAtTime(level, when + (joined ? 0.08 : 0.004));
    const release = Math.max(when + 0.01, Math.min(off, sampleEnd - RELEASE));
    gain.gain.setValueAtTime(level, release); gain.gain.exponentialRampToValueAtTime(0.0008, release + RELEASE);
    source.stop(release + RELEASE + 0.02);
    this.live.push({ source, gain, end: release + RELEASE + 0.05 });
    // The damper falling back on the strings, quieter the longer the key was held.
    const damper = off < sampleEnd ? this.nearest(n.pitch, s => s.release) : null;
    if (damper) {
      const d = this.voice(damper, n.pitch, off);
      d.gain.gain.value = level * DAMPER * 10 ** (-RT_DECAY * Math.max(0, off - when) / 20);
      this.live.push({ source: d.source, gain: d.gain, end: off + d.length + 0.05 });
    }
  }
  private stopVoices(fade: number) {
    const ctx = this.ctx; if (!ctx) return; const now = ctx.currentTime;
    for (const v of this.live) { try { v.gain.gain.cancelScheduledValues(now); v.gain.gain.setValueAtTime(v.gain.gain.value, now); v.gain.gain.linearRampToValueAtTime(0, now + fade); v.source.stop(now + fade + 0.01); } catch { /* already stopped */ } }
    this.live = [];
  }
}
