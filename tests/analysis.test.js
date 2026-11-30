import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approximateRatio,
  beatRate,
  bestIntervals,
  intervalReport,
  partials,
  rankTriads,
  retuneToJust,
  roughness,
} from '../src/analysis.js';
import { calculateString, midiToNote } from '../src/physics.js';

const settings = { scaleLengthMm: 700, a4: 440, material: 'steel', wrapMaterial: 'bronze' };

function measure(midi, cents = 0, diameterMm = 0.4) {
  return calculateString({ midi, cents, kind: 'plain', coreMm: diameterMm, wrapMm: 0 }, settings);
}

function note(midi, cents = 0) {
  return { midi, cents };
}

test('отношение 3/2 распознаётся как чистая квинта', () => {
  const result = approximateRatio(1.5);
  assert.equal(result.p, 3);
  assert.equal(result.q, 2);
  assert.ok(Math.abs(result.cents) < 1e-6);
});

test('равномерная квинта отклоняется от чистой почти на 2 цента', () => {
  const tempered = 2 ** (7 / 12);
  const result = approximateRatio(tempered);
  assert.equal(result.p, 3);
  assert.equal(result.q, 2);
  assert.ok(Math.abs(result.cents + 1.955) < 0.01, `получено ${result.cents.toFixed(3)}`);
  assert.ok(result.cents < 0, 'темперированная квинта ниже чистой');
});

test('кварта и большая терция находятся среди простых дробей', () => {
  const fourth = approximateRatio(4 / 3);
  assert.equal(`${fourth.p}/${fourth.q}`, '4/3');
  const third = approximateRatio(5 / 4);
  assert.equal(`${third.p}/${third.q}`, '5/4');
});

test('секунда шероховатее унисона, квинта — посередине', () => {
  const unison = roughness(220, 0, 220, 0);
  const fifth = roughness(220, 0, 330, 0);
  const second = roughness(220, 0, 246.94, 0);
  assert.ok(unison < fifth, `унисон ${unison}, квинта ${fifth}`);
  assert.ok(fifth < second, `квинта ${fifth}, секунда ${second}`);
});

test('биения: 220 и 220.5 Гц дают 0.5 Гц на первой гармонике', () => {
  const beat = beatRate(220, 0, 220.5, 0);
  assert.ok(beat);
  assert.ok(Math.abs(beat.hz - 0.5) < 1e-6, `биения ${beat.hz}`);
  assert.deepEqual(beat.partials, [1, 1]);
});

test('отчёт по интервалу: квинта C4–G4 в чистом строе', () => {
  const calculations = [measure(60, 0), measure(67, 1.955)];
  const report = intervalReport(0, 1, calculations);
  assert.equal(report.ratio, '3/2');
  assert.equal(report.octaves, 0);
  assert.ok(Math.abs(report.deviationCents) < 0.5, `отклонение ${report.deviationCents}`);
});

test('чистый строй даёт более чистые интервалы, чем темперация', () => {
  const tempered = [measure(60), measure(64), measure(67)];
  const pure = [measure(60), measure(64, -13.686), measure(67, 1.955)];
  const temperedBest = bestIntervals(tempered, 3);
  const pureBest = bestIntervals(pure, 3);
  assert.ok(pureBest[0].roughness <= temperedBest[0].roughness + 1e-9);
  assert.ok(Math.abs(pureBest[0].deviationCents) < Math.abs(temperedBest[0].deviationCents));
});

test('рейтинг трезвучий находит мажор в чистом строе', () => {
  const strings = [note(60), note(64, -13.686), note(67, 1.955)];
  const calculations = strings.map((string) => measure(string.midi, string.cents));
  const keys = rankTriads(strings, calculations);
  const cMajor = keys.find((key) => key.root === 0 && key.type === 'мажор');
  assert.ok(cMajor, 'C мажор должен найтись');
  assert.ok(cMajor.worstDeviation < 2, `худшее отклонение ${cMajor.worstDeviation}`);
});

test('чистая подстройка сдвигает терцию на −13.7 цента, квинту на +2', () => {
  const strings = [note(60), note(64), note(67)];
  const calculations = strings.map((string) => measure(string.midi));
  const shifts = retuneToJust(strings, calculations, 0);
  const third = shifts[1].shiftCents;
  const fifth = shifts[2].shiftCents;
  assert.ok(third < -13 && third > -14.5, `терция ${third.toFixed(2)}`);
  assert.ok(fifth > 1.5 && fifth < 2.5, `квинта ${fifth.toFixed(2)}`);
  assert.equal(shifts[0].shiftCents, 0);
});

test('партиалы обвитой струны считаются с учётом жёсткости', () => {
  const plain = partials(110, 0, 6);
  const stiff = partials(110, 1e-3, 6);
  assert.ok(Math.abs(plain[5].frequency - 660) < 1e-6);
  assert.ok(stiff[5].frequency > 660 * 1.002, `шестой партиал ${stiff[5].frequency.toFixed(2)}`);
});

test('резонанс корпуса штрафует трезвучие', () => {
  const strings = [note(60), note(64, -13.686), note(67, 1.955)];
  const calculations = strings.map((string) => measure(string.midi, string.cents));
  const plain = rankTriads(strings, calculations).find((key) => key.root === 0 && key.type === 'мажор');
  const withBody = rankTriads(strings, calculations, {
    bodyModes: [{ frequency: calculations[0].frequency }],
  }).find((key) => key.root === 0 && key.type === 'мажор');

  assert.ok(plain.clash === 0);
  assert.ok(withBody.clash >= 1);
  assert.ok(withBody.score > plain.score);
});

test('имена нот для рейтинга совпадают с midiToNote', () => {
  assert.equal(midiToNote(60), 'C4');
  assert.equal(midiToNote(67), 'G4');
});
