import { bodyScale, bodyTailSeconds, clamp, getAirModes, getHelmholtz, getPlateModes } from './physics.js';
import { SampleSynth } from './sample-synth.js';

/**
 * Импульс корпуса: резонанс полости (Гельмгольц), первые моды деки
 * и слабые моды воздуха. Из этого складывается «дерево» инструмента.
 */
function createResonatorImpulse(context, resonator) {
  const duration = 0.85;
  const length = Math.floor(context.sampleRate * duration);
  const impulse = context.createBuffer(2, length, context.sampleRate);

  const size = bodyScale(resonator);
  const tail = bodyTailSeconds(resonator);
  const helmholtz = getHelmholtz(resonator);
  const plate = getPlateModes(resonator, {
    material: resonator.plateMaterial ?? 'plywood',
    thicknessMm: resonator.plateThicknessMm ?? 3,
  }, 5).modes;
  const airModes = getAirModes(resonator, 2200).slice(0, 10);

  const resonances = [
    { frequency: helmholtz.frequency, weight: 1, decay: tail, spread: 1 },
    ...plate.map((mode, index) => ({
      frequency: mode.frequency,
      weight: 0.9 / (1 + index * 0.5),
      decay: (0.5 / (1 + index * 0.45)) * (0.8 + 0.2 * size),
      spread: 1.3,
    })),
    ...airModes.map((mode, index) => ({
      frequency: mode.frequency,
      weight: 0.14 / (1 + index * 0.55),
      decay: 0.12 + 0.06 * size,
      spread: 1.6,
    })),
  ].filter((resonance) => resonance.frequency > 25 && resonance.frequency < 5200);

  const peak = { left: 0, right: 0 };

  for (let channel = 0; channel < 2; channel += 1) {
    const samples = impulse.getChannelData(channel);
    resonances.forEach((resonance, index) => {
      const decayStep = 1 / (resonance.decay * context.sampleRate);
      const phaseStep = 2 * Math.PI * resonance.frequency / context.sampleRate;
      const phase = channel * 0.37 + index * 0.21;
      const weight = resonance.weight * (0.85 + 0.15 * Math.sin((index + 1) * (channel + 1.7)));

      for (let sample = 0; sample < length; sample += 1) {
        const envelope = Math.exp(-sample * decayStep);
        if (envelope < 1e-4) break;
        samples[sample] += Math.sin(sample * phaseStep + phase) * envelope * weight * 0.03;
      }
    });

    // Деревянный «стук» в самом начале.
    for (let sample = 0; sample < Math.floor(context.sampleRate * 0.012); sample += 1) {
      samples[sample] += (Math.random() * 2 - 1) * Math.exp(-sample / (context.sampleRate * 0.0022)) * 0.08;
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

      // Мастер-цепочка: запас по громкости, срез низа, мягкий лимитер и клип.
      const makeup = this.context.createGain();
      makeup.gain.value = 2.6;
      const highpass = this.context.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 32;
      highpass.Q.value = 0.7;

      const compressor = this.context.createDynamicsCompressor();
      compressor.threshold.value = -4;
      compressor.knee.value = 10;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.3;

      const shaper = this.context.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let index = 0; index < curve.length; index += 1) {
        const x = index / (curve.length - 1) * 2 - 1;
        curve[index] = Math.tanh(x * 1.4) / Math.tanh(1.4);
      }
      shaper.curve = curve;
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
      .map((string) => `${string.frequency.toFixed(3)}|${string.inharmonicity.toExponential(3)}|${string.diameterMm.toFixed(2)}`)
      .join(';');
    if (signature === this.stringsSignature) return;
    if (!this.sampler) return;
    this.sampler.setStrings(strings);
    this.stringsSignature = signature;
  }

  pluck(index, velocity = 0.7, position = 0.32) {
    if (!this.ready) return false;
    if (this.context?.state === 'suspended') this.context.resume().catch(() => {});
    const safeVelocity = clamp(velocity, 0.05, 1);
    const safePosition = clamp(position, 0.05, 0.95);
    this.stats.pluck += 1;
    this.stats.lastVelocity = safeVelocity;
    this.stats.lastIndex = index;
    this.sampler?.pluck(index, safeVelocity, safePosition);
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
    // Крупная коробка даёт больше корпусного звука и длиннее хвост, мелкая — суше.
    const sizeGain = clamp(size ** 0.8, 0.8, 1.2);
    this.wetGain.gain.setTargetAtTime(mix * 0.7 * sizeGain, this.context.currentTime, 0.04);
    this.dryGain.gain.setTargetAtTime(0.86 - mix * 0.18, this.context.currentTime, 0.04);
  }

  /** Демпферная планка: быстро гасит все струны. */
  damper() {
    this.allOff();
  }

  allOff() {
    this.sampler?.allOff();
  }
}
