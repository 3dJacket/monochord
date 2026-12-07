import test from 'node:test';
import assert from 'node:assert/strict';
import { SampleSynth, POSITION_BUCKETS, bucketFor } from '../src/sample-synth.js';
import { softClipCurve, createResonatorImpulse } from '../src/audio.js';

function createParam(initial = 0) {
  return {
    value: initial,
    events: [],
    setValueAtTime(v, t) { this.value = v; this.events.push({ type: 'set', v, t }); },
    linearRampToValueAtTime(v, t) { this.value = v; this.events.push({ type: 'linear', v, t }); },
    exponentialRampToValueAtTime(v, t) { this.value = v; this.events.push({ type: 'exp', v, t }); },
    setTargetAtTime(v, t, tau) { this.value = v; this.events.push({ type: 'target', v, t, tau }); },
    cancelScheduledValues(t) { this.events.push({ type: 'cancel', t }); },
  };
}

function createMockContext(sampleRate = 48000) {
  const created = { sources: [], filters: [], gains: [], panners: [] };
  const connectNode = (node) => {
    node.disconnected = false;
    node.connect = (target) => target;
    node.disconnect = () => { node.disconnected = true; };
    return node;
  };
  return {
    sampleRate,
    currentTime: 1.0,
    created,
    createBuffer(channels, length, sr) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData(ch) { return data[ch]; },
      };
    },
    createGain() {
      const node = connectNode({ gain: createParam(1) });
      created.gains.push(node);
      return node;
    },
    createBiquadFilter() {
      const node = connectNode({ type: 'lowpass', frequency: createParam(350), Q: createParam(1) });
      created.filters.push(node);
      return node;
    },
    createStereoPanner() {
      const node = connectNode({ pan: createParam(0) });
      created.panners.push(node);
      return node;
    },
    createBufferSource() {
      const node = connectNode({
        buffer: null,
        playbackRate: createParam(1),
        startedWith: null,
        start(when = 0, offset = 0) { this.startedWith = { when, offset }; },
        stop() {},
      });
      created.sources.push(node);
      return node;
    },
  };
}

/** Оценка доли высокочастотной энергии через разность соседних сэмплов. */
function highFrequencyRatio(buffer) {
  const data = buffer.getChannelData(0);
  const start = Math.floor(buffer.sampleRate * 0.03);
  const end = Math.floor(buffer.sampleRate * 0.5);
  let diffSq = 0;
  let signalSq = 0;
  for (let index = start + 1; index < end; index += 1) {
    const diff = data[index] - data[index - 1];
    diffSq += diff * diff;
    signalSq += data[index] * data[index];
  }
  return diffSq / Math.max(1e-9, signalSq);
}

test('софт-клиппер строго линеен в рабочей зоне и мягко ограничивает пики', () => {
  const curve = softClipCurve(1025, 0.72);
  const mid = 512;
  assert.ok(Math.abs(curve[mid]) < 1e-6);
  // x = 0.5 (внутри knee = 0.72) → y == x
  const idxHalf = Math.round((0.5 + 1) / 2 * 1024);
  assert.ok(Math.abs(curve[idxHalf] - 0.5) < 1e-5, `y(0.5) = ${curve[idxHalf]}`);
  // Край x = 1.0 → ограничен ниже 1.0, но выше 0.72
  assert.ok(curve[1024] > 0.9 && curve[1024] < 1.0, `y(1) = ${curve[1024]}`);
  assert.ok(Math.abs(curve[0] + curve[1024]) < 1e-6);
});

test('SampleSynth: длинный сустейн для басов и попадание prefetch в POSITION_BUCKETS', () => {
  const ctx = createMockContext(48000);
  const synth = new SampleSynth(ctx, {});
  const bass = { frequency: 65.41, inharmonicity: 8e-5, diameterMm: 1.2, tension: 70, material: 'steel', kind: 'wound', sustain: 5.4 };
  const treble = { frequency: 392, inharmonicity: 3e-5, diameterMm: 0.3, tension: 70, material: 'steel', kind: 'plain', sustain: 5.4 };
  synth.strings = [bass, treble];

  const bassBuf = synth.buffer(0, bucketFor(0.32));
  const trebleBuf = synth.buffer(1, bucketFor(0.32));
  assert.ok(bassBuf.duration > 5.5, `bass duration = ${bassBuf.duration}`);
  assert.ok(bassBuf.duration > trebleBuf.duration, 'бас звучит дольше верхних струн');
  assert.ok(POSITION_BUCKETS.includes(bucketFor(0.32)));
});

test('SampleSynth: динамика меняет срез фильтра, слабое натяжение даёт питч-дрифт', () => {
  const ctx = createMockContext(48000);
  const synth = new SampleSynth(ctx, {});
  synth.strings = [
    { frequency: 110, inharmonicity: 5e-5, diameterMm: 0.5, tension: 20, material: 'steel', kind: 'plain', sustain: 4.5 },
    { frequency: 110, inharmonicity: 5e-5, diameterMm: 0.5, tension: 90, material: 'steel', kind: 'plain', sustain: 4.5 },
  ];

  synth.pluck(0, 0.2, 0.32);
  const softFilter = ctx.created.filters[0].frequency.events[0].v;
  synth.pluck(0, 0.95, 0.32);
  const loudFilter = ctx.created.filters[1].frequency.events[0].v;
  const loosePitchStart = ctx.created.sources[1].playbackRate.events[0].v;

  synth.pluck(1, 0.95, 0.32);
  const tightPitchStart = ctx.created.sources[2].playbackRate.events[0].v;

  assert.ok(loudFilter > softFilter * 2, `loud=${loudFilter} vs soft=${softFilter}`);
  assert.ok(loosePitchStart > tightPitchStart, `loose=${loosePitchStart} vs tight=${tightPitchStart}`);
  assert.ok(loosePitchStart > 1.002, 'слабая струна имеет заметный питч-дрифт вверх на атаке');
});

test('SampleSynth: симпатический отклик стартует плавно и пропускает шум щипка', () => {
  const ctx = createMockContext(48000);
  const synth = new SampleSynth(ctx, {});
  synth.strings = [
    { frequency: 130.81, inharmonicity: 5e-5, diameterMm: 0.45, tension: 70, material: 'steel', kind: 'plain', sustain: 5.0 },
  ];

  synth.pluck(0, 0.2, 0.34, { sympathetic: true });
  const source = ctx.created.sources[0];
  const gainEvents = ctx.created.gains[0].gain.events;
  const ramp = gainEvents.find((e) => e.type === 'linear');

  assert.ok(source.startedWith.offset >= 0.02, `offset=${source.startedWith.offset}`);
  assert.ok(ramp && (ramp.t - ctx.currentTime) >= 0.05, 'плавный вход >= 50 мс');
  assert.equal(source.playbackRate.events.length, 0, 'симпатическая струна не имеет питч-дрифта');

  // cleanup отключает все узлы, включая фильтр
  const voice = [...synth.voices][0];
  synth.cleanup(voice);
  assert.equal(voice.filter.disconnected, true);
  assert.equal(voice.gain.disconnected, true);
  assert.equal(voice.panner.disconnected, true);
});

test('SampleSynth: нейлон звучит темнее стали (меньше высокочастотной энергии)', () => {
  const ctx = createMockContext(48000);
  const synth = new SampleSynth(ctx, {});
  const steelBuf = synth.render({ frequency: 196, inharmonicity: 4e-5, material: 'steel', kind: 'plain', sustain: 3.5 }, 0.25);
  const nylonBuf = synth.render({ frequency: 196, inharmonicity: 4e-5, material: 'nylon', kind: 'plain', sustain: 3.5 }, 0.25);

  assert.ok(
    highFrequencyRatio(steelBuf) > highFrequencyRatio(nylonBuf) * 1.3,
    `steel=${highFrequencyRatio(steelBuf)} vs nylon=${highFrequencyRatio(nylonBuf)}`,
  );
});

test('SampleSynth: слабое натяжение делает верх темнее и сустейн короче', () => {
  const ctx = createMockContext(48000);
  const synth = new SampleSynth(ctx, {});
  const base = { frequency: 110, inharmonicity: 5e-5, material: 'steel', kind: 'plain', sustain: 4.0 };
  const loose = synth.render({ ...base, tension: 20 }, 0.25);
  const tight = synth.render({ ...base, tension: 95 }, 0.25);

  assert.ok(
    highFrequencyRatio(tight) > highFrequencyRatio(loose) * 1.15,
    `tight=${highFrequencyRatio(tight)} vs loose=${highFrequencyRatio(loose)}`,
  );
  assert.ok(tight.duration > loose.duration, `tight=${tight.duration} vs loose=${loose.duration}`);
});

test('SampleSynth: атака человека — микро-сдвиг по буферу и таймингу', () => {
  const ctx = createMockContext(48000);
  const synth = new SampleSynth(ctx, {});
  synth.strings = [
    { frequency: 110, inharmonicity: 5e-5, diameterMm: 0.5, tension: 70, material: 'steel', kind: 'plain', sustain: 4.5 },
  ];

  for (let index = 0; index < 16; index += 1) synth.pluck(0, 0.75, 0.32);
  const offsets = ctx.created.sources.map((source) => source.startedWith.offset);
  const delays = ctx.created.sources.map((source) => source.startedWith.when - ctx.currentTime);

  assert.ok(offsets.every((offset) => offset >= 0 && offset <= 0.0015), 'смещение по буферу в микро-диапазоне');
  assert.ok(offsets.some((offset) => offset > 0.00005), 'атака не всегда начинается с нулевого сэмпла');
  assert.ok(delays.every((delay) => delay >= 0 && delay <= 0.002), 'микро-тайминг в пределах 2 мс');
});

test('импульс корпуса длиннее и стереоразличим', () => {
  const ctx = createMockContext(48000);
  const box = {
    lengthMm: 740, widthMm: 420, heightMm: 90,
    holeDiameterMm: 70, holeCount: 1, wallMm: 15,
    ribSpacingMm: 120, ribWidthMm: 20, ribHeightMm: 8,
    edgeFactor: 1.55, plateMaterial: 'plywood', plateThicknessMm: 3,
  };
  const impulse = createResonatorImpulse(ctx, box);
  assert.equal(impulse.numberOfChannels, 2);
  assert.ok(impulse.duration >= 1.0, `duration=${impulse.duration}`);

  const left = impulse.getChannelData(0);
  const right = impulse.getChannelData(1);
  let energy = 0;
  let difference = 0;
  for (let index = 0; index < impulse.length; index += 19) {
    energy += Math.abs(left[index]);
    difference += Math.abs(left[index] - right[index]);
  }
  assert.ok(energy > 0);
  assert.ok(difference > energy * 0.05, `difference=${difference} energy=${energy}`);
});
