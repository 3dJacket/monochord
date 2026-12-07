import test from 'node:test';
import assert from 'node:assert/strict';
import { SampleSynth, POSITION_BUCKETS, bucketFor } from '../src/sample-synth.js';
import { softClipCurve } from '../src/audio.js';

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

  // Оценка высокочастотной энергии через среднеквадратичную разность соседних сэмплов (после 30 мс атаки).
  const hfEnergy = (buf) => {
    const d = buf.getChannelData(0);
    const start = Math.floor(buf.sampleRate * 0.03);
    const end = Math.floor(buf.sampleRate * 0.5);
    let diffSq = 0;
    let sigSq = 0;
    for (let i = start + 1; i < end; i += 1) {
      const diff = d[i] - d[i - 1];
      diffSq += diff * diff;
      sigSq += d[i] * d[i];
    }
    return diffSq / Math.max(1e-9, sigSq);
  };

  assert.ok(hfEnergy(steelBuf) > hfEnergy(nylonBuf) * 1.3, `steel=${hfEnergy(steelBuf)} vs nylon=${hfEnergy(nylonBuf)}`);
});
