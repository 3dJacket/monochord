import { clamp } from './physics.js';

const MAX_PARTIALS = 28;
const POSITION_BUCKETS = [0.12, 0.25, 0.4, 0.55, 0.7, 0.85];
const CACHE_LIMIT = 44;
const MAX_SECONDS = 3.2;
const BOW_IDLE_MS = 1500;
const BOW_FADE_TAU = 0.26;

function bucketFor(position) {
  let best = POSITION_BUCKETS[0];
  for (const bucket of POSITION_BUCKETS) {
    if (Math.abs(bucket - position) < Math.abs(best - position)) best = bucket;
  }
  return best;
}

/**
 * Совместимый движок на пререндеренных буферах.
 *
 * Звук каждой струны считается один раз в обычном JS: 28 партиалов с учётом
 * ингармоничности, у каждого своя огибающая (верхние затухают быстрее).
 * При игре остаётся только запустить буфер, поэтому нет ни хруста,
 * ни приближения «таблицей с фильтром».
 */
export class SampleSynth {
  constructor(context, destination) {
    this.context = context;
    this.destination = destination;
    this.strings = [];
    this.cache = new Map();
    this.order = [];
    this.voices = new Set();
    this.bowed = new Map();
    this.noiseBuffer = null;
    this.prefetchTimer = null;
  }

  setStrings(strings) {
    this.allOff();
    this.strings = strings;
    this.cache.clear();
    this.order = [];
    this.prefetch();
  }

  /** Фоновая подготовка буферов, чтобы первый щипок не тормозил. */
  prefetch() {
    clearTimeout(this.prefetchTimer);
    let index = 0;
    const step = () => {
      if (index >= this.strings.length) return;
      this.buffer(index, 0.3);
      index += 1;
      this.prefetchTimer = setTimeout(step, 12);
    };
    this.prefetchTimer = setTimeout(step, 60);
  }

  buffer(index, bucket) {
    const key = `${index}|${bucket}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const string = this.strings[index];
    if (!string) return null;

    const buffer = this.render(string, bucket);
    this.cache.set(key, buffer);
    this.order.push(key);
    if (this.order.length > CACHE_LIMIT) {
      this.cache.delete(this.order.shift());
    }
    return buffer;
  }

  render(string, position) {
    const sampleRate = this.context.sampleRate;
    const sustain = clamp(string.sustain || 3.8, 0.8, 4.5);
    const seconds = Math.min(MAX_SECONDS, sustain + 0.3);
    const length = Math.floor(sampleRate * seconds);
    const buffer = this.context.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    const frequency = string.frequency;
    if (!Number.isFinite(frequency) || frequency <= 0) return buffer;

    const stiffness = Math.min(0.25, Math.max(0, string.inharmonicity || 0));
    const nyquist = sampleRate * 0.45;
    const partials = [];
    let norm = 0;

    for (let harmonic = 1; harmonic <= MAX_PARTIALS; harmonic += 1) {
      const partialFrequency = harmonic * frequency * Math.sqrt(1 + stiffness * harmonic ** 2);
      if (partialFrequency >= nyquist) break;
      const amplitude = Math.sin(Math.PI * harmonic * position) / harmonic ** 1.15;
      const decaySeconds = sustain / (0.55 + 0.1 * harmonic + partialFrequency / 2600);
      const phase = 2 * Math.PI * partialFrequency / sampleRate;
      partials.push({
        sin: 0,
        cos: 1,
        stepSin: Math.sin(phase),
        stepCos: Math.cos(phase),
        amplitude,
        decay: Math.exp(-6.907755 / (Math.max(0.08, decaySeconds) * sampleRate)),
      });
      norm += amplitude * amplitude;
    }

    const scale = 1 / Math.max(1, Math.sqrt(norm));
    partials.forEach((partial) => { partial.amplitude *= scale; });

    for (let sample = 0; sample < length; sample += 1) {
      let value = 0;
      for (const partial of partials) {
        value += partial.sin * partial.amplitude;
        const nextSin = partial.sin * partial.stepCos + partial.cos * partial.stepSin;
        partial.cos = partial.cos * partial.stepCos - partial.sin * partial.stepSin;
        partial.sin = nextSin;
        partial.amplitude *= partial.decay;
      }
      data[sample] = value;
    }

    let peak = 0;
    for (let sample = 0; sample < length; sample += 1) {
      const magnitude = Math.abs(data[sample]);
      if (magnitude > peak) peak = magnitude;
    }
    if (peak > 0) {
      const gain = 0.9 / peak;
      const fade = Math.floor(sampleRate * 0.06);
      for (let sample = 0; sample < length; sample += 1) {
        const tail = sample > length - fade ? (length - sample) / fade : 1;
        data[sample] *= gain * tail;
      }
    }

    // Атака запечена в буфер: короткий смягчённый шум на 5–20 мс.
    // Отдельного «тика» при игре больше нет — щипок звучит одним событием.
    const attackLength = Math.min(length, Math.floor(sampleRate * 0.02));
    let lowpass = 0;
    const smoothing = 0.5 + position * 0.35;
    for (let sample = 0; sample < attackLength; sample += 1) {
      lowpass = lowpass * smoothing + (Math.random() * 2 - 1) * (1 - smoothing);
      const envelope = Math.exp(-sample / (sampleRate * 0.006));
      data[sample] += lowpass * envelope * 0.07;
    }

    return buffer;
  }

  ensureNoise() {
    if (this.noiseBuffer) return this.noiseBuffer;
    const length = Math.floor(this.context.sampleRate * 0.3);
    const buffer = this.context.createBuffer(1, length, this.context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let index = 0; index < length; index += 1) data[index] = Math.random() * 2 - 1;
    this.noiseBuffer = buffer;
    return buffer;
  }

  makeChain(index) {
    const panner = this.context.createStereoPanner();
    panner.pan.value = this.strings.length > 1
      ? (index / (this.strings.length - 1) - 0.5) * 0.36
      : 0;
    panner.connect(this.destination);
    return panner;
  }

  pluck(index, velocity = 0.7, position = 0.32) {
    const buffer = this.buffer(index, bucketFor(position));
    if (!buffer) return;

    this.voices.forEach((voice) => {
      if (voice.index === index) this.release(voice);
    });

    const now = this.context.currentTime;
    const polyphony = Math.min(1, 2.2 / Math.sqrt(this.voices.size + 1));
    const level = 0.3 * clamp(velocity, 0.05, 1) * polyphony;

    const panner = this.makeChain(index);
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.003);

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain).connect(panner);
    source.start(now);

    const voice = { index, source, gain, panner, releasing: false };
    this.voices.add(voice);
    source.onended = () => this.cleanup(voice);

    if (this.voices.size > 64) {
      const oldest = this.voices.values().next().value;
      if (oldest && oldest !== voice) this.release(oldest);
    }
  }

  excite(index, velocity = 0.45, position = 0.3) {
    const now = this.context.currentTime;
    const level = 0.18 * clamp(velocity, 0.08, 1);
    const existing = this.bowed.get(index);

    if (existing && !existing.releasing && now - existing.startedAt < existing.duration - 0.5) {
      existing.gain.gain.cancelScheduledValues(now);
      existing.gain.gain.setTargetAtTime(level, now, 0.05);
      clearTimeout(existing.fadeTimer);
      existing.fadeTimer = setTimeout(() => this.fadeBow(index), BOW_IDLE_MS);
      return;
    }

    const buffer = this.buffer(index, bucketFor(position));
    if (!buffer) return;

    const panner = this.makeChain(index);
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.035);

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain).connect(panner);
    source.start(now);
    source.onended = () => this.cleanupBow(index);

    const previous = this.bowed.get(index);
    if (previous && !previous.releasing) {
      previous.releasing = true;
      previous.gain.gain.cancelScheduledValues(now);
      previous.gain.gain.setTargetAtTime(0.0001, now, 0.05);
      try { previous.source.stop(now + 0.25); } catch { /* уже остановлен */ }
    }

    const voice = {
      index,
      source,
      gain,
      panner,
      startedAt: now,
      duration: buffer.duration,
      releasing: false,
      fadeTimer: null,
    };
    voice.fadeTimer = setTimeout(() => this.fadeBow(index), BOW_IDLE_MS);
    this.bowed.set(index, voice);

    // Держим только несколько «смычковых» струн, иначе пронос превращается в кашу.
    const active = [...this.bowed.values()].filter((item) => !item.releasing);
    if (active.length > 6) {
      this.releaseHover(active[0].index);
    }
  }

  /** Курсор ушёл со струны — короткий, но плавный спад. */
  releaseHover(index) {
    const voice = this.bowed.get(index);
    if (!voice || voice.releasing) return;
    const now = this.context.currentTime;
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setTargetAtTime(0.0001, now, 0.16);
    voice.releasing = true;
    try { voice.source.stop(now + 0.6); } catch { /* уже остановлен */ }
  }

  fadeBow(index) {
    const voice = this.bowed.get(index);
    if (!voice || voice.releasing) return;
    const now = this.context.currentTime;
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setTargetAtTime(0.0001, now, BOW_FADE_TAU);
    voice.releasing = true;
    try { voice.source.stop(now + 1.2); } catch { /* уже остановлен */ }
  }

  cleanupBow(index) {
    const voice = this.bowed.get(index);
    if (!voice) return;
    this.bowed.delete(index);
    clearTimeout(voice.fadeTimer);
    try { voice.source.disconnect(); } catch { /* noop */ }
    voice.gain.disconnect();
    voice.panner.disconnect();
  }

  release(voice) {
    if (voice.releasing) return;
    voice.releasing = true;
    const now = this.context.currentTime;
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setTargetAtTime(0.0001, now, 0.03);
    try { voice.source.stop(now + 0.12); } catch { /* уже остановлен */ }
    this.voices.delete(voice);
  }

  cleanup(voice) {
    this.voices.delete(voice);
    try { voice.source.disconnect(); } catch { /* noop */ }
    voice.gain.disconnect();
    voice.panner.disconnect();
  }

  allOff() {
    [...this.voices].forEach((voice) => this.release(voice));
    [...this.bowed.keys()].forEach((index) => {
      const voice = this.bowed.get(index);
      if (!voice) return;
      const now = this.context.currentTime;
      voice.gain.gain.cancelScheduledValues(now);
      voice.gain.gain.setTargetAtTime(0.0001, now, 0.02);
      voice.releasing = true;
      try { voice.source.stop(now + 0.15); } catch { /* уже остановлен */ }
      this.cleanupBow(index);
    });
  }
}
