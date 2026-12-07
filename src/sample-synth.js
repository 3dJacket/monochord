import { clamp } from './physics.js';

const MAX_PARTIALS = 28;
const DUAL_POLARIZATION_PARTIALS = 8;
export const POSITION_BUCKETS = [0.12, 0.25, 0.4, 0.55, 0.7, 0.85];
const DEFAULT_BUCKET = 0.25;
const CACHE_LIMIT = 96;
const MAX_SECONDS = 7.0;
const SYMPATHETIC_OFFSET_S = 0.025;
const BOW_IDLE_MS = 1500;
const BOW_FADE_TAU = 0.26;

/** Акустический профиль материала струны: спад обертонов, демпфирование ВЧ и сустейн. */
export const MATERIAL_PROFILES = {
  steel: { rolloff: 1.08, highDamp: 2900, brightness: 1.0, attackMix: 0.065, sustain: 5.4 },
  bronze: { rolloff: 1.16, highDamp: 2350, brightness: 0.9, attackMix: 0.06, sustain: 4.8 },
  brass: { rolloff: 1.12, highDamp: 2550, brightness: 0.95, attackMix: 0.065, sustain: 4.5 },
  nylon: { rolloff: 1.48, highDamp: 1350, brightness: 0.65, attackMix: 0.04, sustain: 3.1 },
  gut: { rolloff: 1.55, highDamp: 1200, brightness: 0.6, attackMix: 0.04, sustain: 2.8 },
};

export function bucketFor(position) {
  let best = POSITION_BUCKETS[0];
  for (const bucket of POSITION_BUCKETS) {
    if (Math.abs(bucket - position) < Math.abs(best - position)) best = bucket;
  }
  return best;
}

/**
 * Совместимый движок на пререндеренных буферах.
 *
 * Звук каждой струны считается один раз в обычном JS: до 28 партиалов с учётом
 * ингармоничности, материала, обмотки и двойной поляризации (двухступенчатый спад).
 * При игре динамика и питч-дрифт формируются на уровне голоса, без пересчёта буфера.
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
      this.buffer(index, DEFAULT_BUCKET);
      index += 1;
      this.prefetchTimer = setTimeout(step, 16);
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
    const frequency = string.frequency;
    const profile = MATERIAL_PROFILES[string.material] ?? MATERIAL_PROFILES.steel;
    const wound = string.kind === 'wound';
    const tension = clamp(string.tension ?? 70, 10, 160);
    // Слабо натянутая струна гаснет быстрее и теряет верх; тугая — ярче и длиннее.
    const tensionSustain = clamp(Math.sqrt(tension / 70), 0.85, 1.10);
    const tensionDamp = clamp(Math.sqrt(tension / 70), 0.75, 1.15);
    // Басы звучат заметно дольше верхов; длительность буфера подстраивается под регистр.
    const registerScale = Number.isFinite(frequency) && frequency > 0
      ? clamp((130 / Math.max(40, frequency)) ** 0.25, 0.72, 1.35)
      : 1;
    const baseSustain = clamp((string.sustain || profile.sustain) * registerScale * tensionSustain, 1.0, MAX_SECONDS - 0.3);
    const seconds = Math.min(MAX_SECONDS, baseSustain + 0.35);
    const length = Math.floor(sampleRate * seconds);
    const buffer = this.context.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    if (!Number.isFinite(frequency) || frequency <= 0) return buffer;

    const stiffness = Math.min(0.25, Math.max(0, string.inharmonicity || 0));
    const rolloff = profile.rolloff + (wound ? 0.12 : 0);
    const highDamp = profile.highDamp * (wound ? 0.82 : 1) * tensionDamp;
    const nyquist = sampleRate * 0.45;
    const partials = [];
    let norm = 0;

    for (let harmonic = 1; harmonic <= MAX_PARTIALS; harmonic += 1) {
      const partialFrequency = harmonic * frequency * Math.sqrt(1 + stiffness * harmonic ** 2);
      if (partialFrequency >= nyquist) break;
      const baseAmplitude = Math.sin(Math.PI * harmonic * position) / harmonic ** rolloff;
      if (Math.abs(baseAmplitude) < 1e-4) continue;

      const decaySeconds = baseSustain / (0.58 + 0.085 * harmonic + partialFrequency / highDamp);
      const phaseOffset = harmonic > 2 ? (harmonic * 0.73) % (Math.PI * 2) : 0;

      if (harmonic <= DUAL_POLARIZATION_PARTIALS) {
        // Две поляризации: вертикальная отдаёт энергию быстрее (prompt sound),
        // горизонтальная чуть расстроена и тянется дольше (aftersound).
        const promptAmp = baseAmplitude * 0.72;
        const afterAmp = baseAmplitude * 0.28;
        const detuneCents = 0.28 + ((harmonic * 17) % 10) * 0.036;
        const afterFreq = partialFrequency * (2 ** (detuneCents / 1200));
        const pStep = 2 * Math.PI * partialFrequency / sampleRate;
        const aStep = 2 * Math.PI * afterFreq / sampleRate;

        partials.push({
          sin: Math.sin(phaseOffset),
          cos: Math.cos(phaseOffset),
          stepSin: Math.sin(pStep),
          stepCos: Math.cos(pStep),
          amplitude: promptAmp,
          decay: Math.exp(-6.907755 / (Math.max(0.08, decaySeconds * 0.82) * sampleRate)),
        });
        partials.push({
          sin: Math.sin(phaseOffset + 0.9),
          cos: Math.cos(phaseOffset + 0.9),
          stepSin: Math.sin(aStep),
          stepCos: Math.cos(aStep),
          amplitude: afterAmp,
          decay: Math.exp(-6.907755 / (Math.max(0.12, decaySeconds * 1.42) * sampleRate)),
        });
      } else {
        const step = 2 * Math.PI * partialFrequency / sampleRate;
        partials.push({
          sin: Math.sin(phaseOffset),
          cos: Math.cos(phaseOffset),
          stepSin: Math.sin(step),
          stepCos: Math.cos(step),
          amplitude: baseAmplitude,
          decay: Math.exp(-6.907755 / (Math.max(0.06, decaySeconds) * sampleRate)),
        });
      }
      norm += baseAmplitude * baseAmplitude;
    }

    const scale = 1 / Math.max(1, Math.sqrt(norm));
    partials.forEach((partial) => { partial.amplitude *= scale; });

    // Считаем блоками по 64 сэмпла и отбрасываем затухшие гармоники: ускоряет рендер длинных хвостов.
    let activeCount = partials.length;
    const blockSize = 64;
    for (let blockStart = 0; blockStart < length && activeCount > 0; blockStart += blockSize) {
      for (let i = activeCount - 1; i >= 0; i -= 1) {
        if (Math.abs(partials[i].amplitude) < 1.5e-5) {
          activeCount -= 1;
          partials[i] = partials[activeCount];
        }
      }
      const blockEnd = Math.min(length, blockStart + blockSize);
      for (let sample = blockStart; sample < blockEnd; sample += 1) {
        let value = 0;
        for (let i = 0; i < activeCount; i += 1) {
          const partial = partials[i];
          value += partial.sin * partial.amplitude;
          const nextSin = partial.sin * partial.stepCos + partial.cos * partial.stepSin;
          partial.cos = partial.cos * partial.stepCos - partial.sin * partial.stepSin;
          partial.sin = nextSin;
          partial.amplitude *= partial.decay;
        }
        data[sample] = value;
      }
    }

    let peak = 0;
    for (let sample = 0; sample < length; sample += 1) {
      const magnitude = Math.abs(data[sample]);
      if (magnitude > peak) peak = magnitude;
    }
    if (peak > 0) {
      const gain = 0.9 / peak;
      const fadeIn = Math.min(length, Math.floor(sampleRate * 0.0018));
      const fadeOut = Math.min(length, Math.floor(sampleRate * 0.08));
      for (let sample = 0; sample < length; sample += 1) {
        const head = sample < fadeIn ? sample / fadeIn : 1;
        const tail = sample > length - fadeOut ? (length - sample) / fadeOut : 1;
        data[sample] *= gain * head * tail;
      }
    }

    // Атака запечена в начало буфера (первые 20 мс): короткий смягчённый шум щипка.
    // Симпатические струны стартуют с offset 25 мс и пропускают эту атаку.
    const attackLength = Math.min(length, Math.floor(sampleRate * 0.02));
    let lowpass = 0;
    const smoothing = 0.5 + position * 0.35;
    for (let sample = 0; sample < attackLength; sample += 1) {
      lowpass = lowpass * smoothing + (Math.random() * 2 - 1) * (1 - smoothing);
      const envelope = Math.exp(-sample / (sampleRate * 0.0055));
      data[sample] += lowpass * envelope * profile.attackMix;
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

  makeChain(index, panJitter = 0) {
    const panner = this.context.createStereoPanner();
    const basePan = this.strings.length > 1
      ? (index / (this.strings.length - 1) - 0.5) * 0.52
      : 0;
    panner.pan.value = clamp(basePan + panJitter, -0.75, 0.75);
    panner.connect(this.destination);
    return panner;
  }

  pluck(index, velocity = 0.7, position = 0.32, options = {}) {
    const buffer = this.buffer(index, bucketFor(position));
    if (!buffer) return;

    const sympathetic = Boolean(options?.sympathetic);
    const string = this.strings[index] ?? {};
    const profile = MATERIAL_PROFILES[string.material] ?? MATERIAL_PROFILES.steel;

    this.voices.forEach((voice) => {
      if (voice.index === index) this.release(voice);
    });

    const now = this.context.currentTime;
    const safeVelocity = clamp(velocity, 0.05, 1);
    const polyphony = Math.min(1, 2.2 / Math.sqrt(this.voices.size + 1));
    const tension = clamp(string.tension ?? 70, 10, 160);
    const tensionBright = clamp(Math.sqrt(tension / 70), 0.8, 1.12);
    // Небольшой человеческий разброс: атака и тайминг не должны быть близнецами.
    const startDelay = sympathetic ? 0 : Math.random() * 0.0012;
    const startAt = now + startDelay;
    const gainJitter = sympathetic ? 1 : 0.96 + Math.random() * 0.08;
    const level = 0.36 * safeVelocity * polyphony * gainJitter;

    const panJitter = sympathetic ? 0 : (Math.random() - 0.5) * 0.05;
    const panner = this.makeChain(index, panJitter);

    // Тембровый фильтр: тихий щипок теплее, сильный — ярче; со временем верх мягко гаснет.
    const filter = this.context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.65;
    const maxFreq = this.context.sampleRate * 0.44;
    const edgeBoost = 0.85 + 0.35 * Math.abs(position - 0.5) * 2;

    if (sympathetic) {
      filter.frequency.setValueAtTime(clamp(2800 * profile.brightness, 900, maxFreq), startAt);
    } else {
      const microVar = 0.94 + Math.random() * 0.12;
      const startCutoff = clamp(
        (1300 + 8800 * (safeVelocity ** 1.35)) * profile.brightness * edgeBoost * tensionBright * microVar,
        800,
        maxFreq,
      );
      const sustainCutoff = clamp(startCutoff * (0.45 + 0.25 * safeVelocity), 650, maxFreq);
      filter.frequency.setValueAtTime(startCutoff, startAt);
      filter.frequency.exponentialRampToValueAtTime(sustainCutoff, startAt + 0.9 + 0.5 * safeVelocity);
    }

    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0.0001, startAt);
    // Симпатическая струна всплывает плавно, без щелчка медиатора.
    const attackTime = sympathetic ? 0.075 : 0.003;
    gain.gain.linearRampToValueAtTime(level, startAt + attackTime);

    const source = this.context.createBufferSource();
    source.buffer = buffer;

    // Лёгкий питч-дрифт на сильной атаке (особенно слышен на слабо натянутых струнах).
    if (!sympathetic) {
      const tensionFactor = Math.sqrt(70 / tension);
      const driftCents = clamp(safeVelocity * safeVelocity * 3.2 * tensionFactor, 0, 14);
      if (driftCents > 0.3) {
        source.playbackRate.setValueAtTime(2 ** (driftCents / 1200), startAt);
        source.playbackRate.exponentialRampToValueAtTime(1, startAt + 0.032 + 0.028 * safeVelocity);
      }
    }

    source.connect(filter).connect(gain).connect(panner);
    // Симпатическая струна стартует после шумовой атаки; обычный щипок получает
    // микро-сдвиг по буферу, чтобы повторные удары не были фонографически одинаковыми.
    const startOffset = sympathetic
      ? Math.min(SYMPATHETIC_OFFSET_S, buffer.duration * 0.05)
      : Math.random() * 0.0014;
    source.start(startAt, startOffset);

    const voice = { index, source, filter, gain, panner, releasing: false };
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
    if (voice.filter) {
      try { voice.filter.disconnect(); } catch { /* noop */ }
    }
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
