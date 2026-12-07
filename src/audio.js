import { bodyScale, bodyTailSeconds, clamp, getAirModes, getHelmholtz, getPlateModes } from './physics.js';
import { SampleSynth } from './sample-synth.js';

/** Детерминированный генератор шума для воспроизводимого импульса корпуса. */
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

/**
 * Прозрачный защитный софт-клиппер: строго линеен на рабочих уровнях (|x| <= knee),
 * чтобы чистые интервалы не получали интермодуляционных искажений,
 * и мягко ограничивает только настоящие пики при взмахе по всем струнам.
 */
export function softClipCurve(length = 1024, knee = 0.72) {
  const curve = new Float32Array(length);
  const headroom = 1 - knee;
  for (let index = 0; index < length; index += 1) {
    const x = (index / (length - 1)) * 2 - 1;
    const abs = Math.abs(x);
    if (abs <= knee) {
      curve[index] = x;
    } else {
      const excess = (abs - knee) / headroom;
      curve[index] = Math.sign(x) * (knee + headroom * Math.tanh(excess));
    }
  }
  return curve;
}

/**
 * Импульс корпуса: резонанс полости (Гельмгольц), первые моды деки,
 * короткое диффузное «деревянное тело» и деликатные ранние отражения комнаты.
 */
export function createResonatorImpulse(context, resonator) {
  const sampleRate = context.sampleRate;
  const size = bodyScale(resonator);
  const tail = bodyTailSeconds(resonator);
  const duration = clamp(0.9 + tail * 0.6, 1.0, 1.35);
  const length = Math.floor(sampleRate * duration);
  const impulse = context.createBuffer(2, length, sampleRate);

  const helmholtz = getHelmholtz(resonator);
  const plate = getPlateModes(resonator, {
    material: resonator.plateMaterial ?? 'plywood',
    thicknessMm: resonator.plateThicknessMm ?? 3,
  }, 5).modes;
  const airModes = getAirModes(resonator, 2200).slice(0, 8);

  const resonances = [
    { frequency: helmholtz.frequency, weight: 1, decay: tail * 0.88, spread: 0.6 },
    ...plate.map((mode, index) => ({
      frequency: mode.frequency,
      weight: 0.86 / (1 + index * 0.55),
      decay: (0.38 / (1 + index * 0.55)) * (0.8 + 0.2 * size),
      spread: 1.25,
    })),
    ...airModes.map((mode, index) => ({
      frequency: mode.frequency,
      weight: 0.1 / (1 + index * 0.65),
      decay: 0.08 + 0.04 * size,
      spread: 1.6,
    })),
  ].filter((resonance) => resonance.frequency > 25 && resonance.frequency < 5200);

  const peak = { left: 0, right: 0 };
  const woodLen = Math.min(length, Math.floor(sampleRate * 0.11));
  const woodTau = sampleRate * (0.024 * size);
  const roomLen = Math.min(length, Math.floor(sampleRate * 0.24));
  const roomDelay = Math.floor(sampleRate * 0.014);
  const roomTau = sampleRate * (0.065 + 0.025 * size);
  const lateStart = Math.floor(sampleRate * 0.07);
  const lateTau = sampleRate * (0.22 + 0.16 * size);
  const knockLen = Math.min(length, Math.floor(sampleRate * 0.012));

  // Коэффициенты простого однополюсного ФНЧ для деревянного тела (~1150 Гц),
  // комнаты (~2200 Гц) и позднего диффузного хвоста (~950 Гц).
  const woodAlpha = Math.exp(-2 * Math.PI * 1150 / sampleRate);
  const roomAlpha = Math.exp(-2 * Math.PI * 2200 / sampleRate);
  const lateAlpha = Math.exp(-2 * Math.PI * 950 / sampleRate);

  for (let channel = 0; channel < 2; channel += 1) {
    const samples = impulse.getChannelData(channel);
    const rng = makeRng(0x51a7c3 ^ (channel * 0x9e3779b9));

    resonances.forEach((resonance, index) => {
      const decayStep = 1 / (resonance.decay * sampleRate);
      // spread разводит моды между левым и правым каналами для живого стерео-объёма.
      const channelDetune = 1 + (channel ? 1 : -1) * 0.0012 * resonance.spread;
      const phaseStep = 2 * Math.PI * resonance.frequency * channelDetune / sampleRate;
      const phase = channel * (0.35 + 0.25 * resonance.spread) + index * 0.21;
      const weight = resonance.weight * (0.86 + 0.14 * Math.sin((index + 1) * (channel + 1.7) * resonance.spread));

      for (let sample = 0; sample < length; sample += 1) {
        const envelope = Math.exp(-sample * decayStep);
        if (envelope < 1e-4) break;
        samples[sample] += Math.sin(sample * phaseStep + phase) * envelope * weight * 0.028;
      }
    });

    // Короткое деревянное тело (плотный диффузный слой вместо «голых синусов»).
    let woodLp1 = 0;
    let woodLp2 = 0;
    for (let sample = 0; sample < woodLen; sample += 1) {
      woodLp1 = woodLp1 * woodAlpha + rng() * (1 - woodAlpha);
      woodLp2 = woodLp2 * woodAlpha + woodLp1 * (1 - woodAlpha);
      const envelope = Math.exp(-sample / woodTau);
      samples[sample] += woodLp2 * envelope * 0.095;
    }

    // Деликатные ранние отражения комнаты: убирают «прилипание» звука в наушниках.
    let roomLp = 0;
    for (let sample = roomDelay; sample < roomLen; sample += 1) {
      roomLp = roomLp * roomAlpha + rng() * (1 - roomAlpha);
      const local = sample - roomDelay;
      const fadeIn = Math.min(1, local / (sampleRate * 0.012));
      const envelope = Math.exp(-local / roomTau) * fadeIn;
      samples[sample] += roomLp * envelope * 0.026;
    }

    // Поздний диффузный хвост: плотное «дыхание» дерева и воздуха после щипка.
    let lateLp1 = 0;
    let lateLp2 = 0;
    for (let sample = lateStart; sample < length; sample += 1) {
      lateLp1 = lateLp1 * lateAlpha + rng() * (1 - lateAlpha);
      lateLp2 = lateLp2 * lateAlpha + lateLp1 * (1 - lateAlpha);
      const local = sample - lateStart;
      const fadeIn = 1 - Math.exp(-local / (sampleRate * 0.05));
      const envelope = Math.exp(-local / lateTau) * fadeIn;
      samples[sample] += lateLp2 * envelope * 0.012;
    }

    // Деревянный «стук» деки в самом начале (с мягким спадом ВЧ).
    let knockLp = 0;
    for (let sample = 0; sample < knockLen; sample += 1) {
      knockLp = knockLp * 0.6 + rng() * 0.4;
      samples[sample] += knockLp * Math.exp(-sample / (sampleRate * 0.0024)) * 0.075;
    }

    let channelPeak = 0;
    for (let sample = 0; sample < length; sample += 1) {
      channelPeak = Math.max(channelPeak, Math.abs(samples[sample]));
    }
    peak[channel ? 'right' : 'left'] = channelPeak;
  }

  const normalizer = 0.55 / Math.max(0.001, Math.max(peak.left, peak.right));
  for (let channel = 0; channel < 2; channel += 1) {
    const samples = impulse.getChannelData(channel);
    for (let sample = 0; sample < length; sample += 1) samples[sample] *= normalizer;
  }

  return impulse;
}

export class MonochordAudio {
  constructor() {
    this.context = null;
    this.node = null;
    this.sampler = null;
    this.mode = 'idle';
    this.ready = false;
    this.starting = null;
    this.master = null;
    this.dryGain = null;
    this.wetGain = null;
    this.convolver = null;
    this.resonator = null;
    this.strings = null;
    this.volume = 0.7;
    this.stats = { pluck: 0, excite: 0 };
  }

  async createSourceNode() {
    // Один движок во всех браузерах: пререндеренные буферы дают одинаковый звук
    // и не зависят от поддержки AudioWorklet.
    this.mode = 'samples';
    const input = this.context.createGain();
    this.sampler = new SampleSynth(this.context, input);
    return input;
  }

  async start() {
    if (this.ready) {
      if (this.context.state === 'suspended') this.context.resume().catch(() => {});
      return;
    }
    if (this.starting) return this.starting;

    this.starting = (async () => {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) throw new Error('Web Audio API не поддерживается этим браузером.');

      this.context = new AudioContextClass({ latencyHint: 'interactive' });
      // Запрашиваем воспроизведение, пока клик ещё несёт пользовательскую активацию.
      this.context.resume().catch(() => {});
      this.node = await this.createSourceNode();

      this.dryGain = this.context.createGain();
      this.dryGain.gain.value = 0.82;
      this.convolver = this.context.createConvolver();
      this.convolver.normalize = true;
      this.wetGain = this.context.createGain();
      this.master = this.context.createGain();
      this.master.gain.value = this.volume;

      // Мастер-цепочка: прозрачный уровень, срез инфраниза, бережный лимитер и защитный клиппер.
      const makeup = this.context.createGain();
      makeup.gain.value = 1.75;
      const highpass = this.context.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 28;
      highpass.Q.value = 0.7;

      const compressor = this.context.createDynamicsCompressor();
      compressor.threshold.value = -8;
      compressor.knee.value = 14;
      compressor.ratio.value = 3;
      compressor.attack.value = 0.012;
      compressor.release.value = 0.25;

      const shaper = this.context.createWaveShaper();
      shaper.curve = softClipCurve(1024, 0.72);
      shaper.oversample = '2x';

      this.node.connect(this.dryGain).connect(this.master);
      this.node.connect(this.convolver).connect(this.wetGain).connect(this.master);
      this.master.connect(makeup).connect(highpass).connect(compressor).connect(shaper)
        .connect(this.context.destination);

      if (this.resonator) this.updateResonator(this.resonator);
      if (this.strings) this.setStrings(this.strings);
      this.ready = true;
      if (this.context.state === 'suspended') this.context.resume().catch(() => {});
    })();

    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  setStrings(strings) {
    this.strings = strings;
    const signature = strings
      .map((string) => [
        string.frequency.toFixed(3),
        string.inharmonicity.toExponential(3),
        string.diameterMm.toFixed(2),
        string.material ?? 'steel',
        string.kind ?? 'plain',
        Math.round((string.tension ?? 70) / 5),
      ].join('|'))
      .join(';');
    if (signature === this.stringsSignature) return;
    if (!this.sampler) return;
    this.sampler.setStrings(strings);
    this.stringsSignature = signature;
  }

  pluck(index, velocity = 0.7, position = 0.32, options = {}) {
    if (!this.ready) return false;
    if (this.context?.state === 'suspended') this.context.resume().catch(() => {});
    const safeVelocity = clamp(velocity, 0.05, 1);
    const safePosition = clamp(position, 0.05, 0.95);
    this.stats.pluck += 1;
    this.stats.lastVelocity = safeVelocity;
    this.stats.lastIndex = index;
    this.sampler?.pluck(index, safeVelocity, safePosition, options);
    return true;
  }

  /** Непрерывное возбуждение при наведении: энергия добавляется без перезапуска. */
  excite(index, velocity = 0.45, position = 0.3) {
    if (!this.ready) return false;
    if (this.context?.state === 'suspended') this.context.resume().catch(() => {});
    const safeVelocity = clamp(velocity, 0.08, 1);
    const safePosition = clamp(position, 0.05, 0.95);
    this.stats.excite += 1;
    this.sampler?.excite(index, safeVelocity, safePosition);
    return true;
  }

  /** Курсор ушёл со струны — плавно отпускаем её «смычковый» голос. */
  releaseHover(index) {
    this.sampler?.releaseHover(index);
  }

  setVolume(value) {
    this.volume = clamp(value, 0, 1);
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(this.volume, this.context.currentTime, 0.02);
    }
  }

  updateResonator(resonator) {
    this.resonator = { ...resonator };
    if (!this.context || !this.convolver) return;
    this.convolver.buffer = createResonatorImpulse(this.context, resonator);
    const size = bodyScale(resonator);
    const mix = resonator.enabled ? clamp(resonator.mix, 0, 1) : 0;
    // Крупная коробка и больший угол перегиба усиливают передачу энергии в корпус.
    const sizeGain = clamp(size ** 0.8, 0.8, 1.2);
    const angleGain = clamp(Math.sqrt(Math.max(3, resonator.breakAngleDeg ?? 12) / 12), 0.8, 1.18);
    this.wetGain.gain.setTargetAtTime(mix * 0.68 * sizeGain * angleGain, this.context.currentTime, 0.04);
    this.dryGain.gain.setTargetAtTime(0.88 - mix * 0.16, this.context.currentTime, 0.04);
  }

  /** Демпферная планка: быстро гасит все струны. */
  damper() {
    this.allOff();
  }

  allOff() {
    this.sampler?.allOff();
  }
}
