import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeTuning,
  bodyScale,
  bodyTailSeconds,
  calculateString,
  centsBetween,
  findBodyClashes,
  getAirModes,
  getBodyReport,
  getFeasibility,
  getHelmholtz,
  getPlateModes,
  getTopLoad,
  measureString,
  midiToFrequency,
  midiToNote,
  planString,
  solveHoleDiameter,
  solveRibSpacing,
  stringBandMm,
  pegHeightMm,
  breakAngleDeg,
  breakAngleFromPeg,
  ribPositions,
  ribsCrossHole,
  sizeRibs,
} from '../src/physics.js';
import { PRESETS, distributeNotes, generateTuning, makeStrings, stringsToCsv, unisonNotes } from '../src/tuning.js';

const settings = { scaleLengthMm: 648, a4: 440, material: 'steel', wrapMaterial: 'bronze' };

const plain = (midi, diameterMm, extra = {}) => ({ midi, cents: 0, kind: 'plain', coreMm: diameterMm, wrapMm: 0, ...extra });

test('A4 и имена нот следуют MIDI-конвенции', () => {
  assert.equal(midiToFrequency(69), 440);
  assert.ok(Math.abs(midiToFrequency(60) - 261.625565) < 1e-6);
  assert.equal(midiToNote(60), 'C4');
  assert.equal(midiToNote(61), 'C♯4');
});

test('голая струна сходится с таблицей натяжений D\'Addario (25.5", .010, E4)', () => {
  // Опубликованное натяжение .010 plain steel на мензуре 25.5" — 16.22 lbs = 72.16 Н
  const result = calculateString(plain(64, 0.254), { ...settings, scaleLengthMm: 647.7 });
  assert.ok(Math.abs(result.tension - 72.16) / 72.16 < 0.03, `Натяжение ${result.tension.toFixed(2)} Н`);
});

test('натяжение растёт как диаметр² и мензура²', () => {
  const base = calculateString(plain(48, 0.3), settings);
  const thicker = calculateString(plain(48, 0.6), settings);
  const longer = calculateString(plain(48, 0.3), { ...settings, scaleLengthMm: 1296 });
  assert.ok(Math.abs(thicker.tension / base.tension - 4) < 1e-10);
  assert.ok(Math.abs(longer.tension / base.tension - 4) < 1e-10);
});

test('напряжение и доля разрыва у голой струны не зависят от диаметра', () => {
  const thin = calculateString(plain(55, 0.2), settings);
  const thick = calculateString(plain(55, 0.8), settings);
  assert.ok(Math.abs(thin.stressMPa - thick.stressMPa) < 1e-8);
  assert.ok(Math.abs(thin.loadRatio - thick.loadRatio) < 1e-10);
});

test('ингармоничность голой струны: гитара .010 и толстая басовая струна', () => {
  const guitarE4 = calculateString(plain(64, 0.254), { ...settings, scaleLengthMm: 647.7 });
  assert.ok(guitarE4.inharmonicity > 1.2e-5 && guitarE4.inharmonicity < 1.45e-5,
    `B гитарной .010 = ${guitarE4.inharmonicity.toExponential(2)}`);

  const plainBass = calculateString(plain(36, 1.0), { ...settings, scaleLengthMm: 700 });
  assert.ok(plainBass.inharmonicity > 3.4e-3 && plainBass.inharmonicity < 4.3e-3,
    `B стальной 1 мм на C2 = ${plainBass.inharmonicity.toExponential(2)}`);
});

test('ингармоничность растёт как диаметр² при фиксированной ноте', () => {
  // B = π³Ed⁴/(64TL²), а T ∝ d², поэтому B ∝ d².
  const thin = calculateString(plain(36, 0.5), { ...settings, scaleLengthMm: 700 });
  const thick = calculateString(plain(36, 1.0), { ...settings, scaleLengthMm: 700 });
  assert.ok(Math.abs(thick.inharmonicity / thin.inharmonicity - 4) < 1e-6);
});

test('обвитая струна даёт ту же массу при в разы меньшей ингармоничности', () => {
  const plainBass = calculateString(plain(36, 1.0), { ...settings, scaleLengthMm: 700 });
  const plan = planString({ frequency: midiToFrequency(36), lengthMm: 700 });
  const woundBass = calculateString(
    { midi: 36, cents: 0, kind: 'wound', coreMm: plan.coreMm, wrapMm: plan.wrapMm },
    { ...settings, scaleLengthMm: 700 },
  );
  assert.ok(woundBass.inharmonicity < 1.05e-4);
  assert.ok(plainBass.inharmonicity / woundBass.inharmonicity > 30,
    `B голой ${plainBass.inharmonicity.toExponential(1)}, обвитой ${woundBass.inharmonicity.toExponential(1)}`);
  assert.ok(woundBass.linearDensity > 3e-3);
});

test('решатель подбирает обвитую струну для C2 на мензуре 700 мм', () => {
  const plan = planString({ frequency: midiToFrequency(36), lengthMm: 700 });
  assert.equal(plan.feasible, true);
  assert.equal(plan.kind, 'wound');
  assert.ok(plan.inharmonicity <= 1.05e-4, `B = ${plan.inharmonicity.toExponential(2)}`);
  assert.ok(plan.loadRatio <= 0.5, `нагрузка ${(plan.loadRatio * 100).toFixed(1)} %`);
  assert.ok(plan.tension > 55 && plan.tension < 85, `натяжение ${plan.tension.toFixed(1)} Н`);
  assert.ok(plan.coreMm > 0.3 && plan.coreMm < 0.6, `сердечник ${plan.coreMm.toFixed(2)} мм`);
  assert.ok(plan.wrapMm > 0.2 && plan.wrapMm < 0.7, `обмотка ${plan.wrapMm.toFixed(2)} мм`);
});

test('решатель честно отказывает ноте выше предела прочности', () => {
  const plan = planString({ frequency: 400, lengthMm: 700 });
  assert.equal(plan.feasible, false);
  assert.equal(plan.reason, 'strength');
  const required = plan.requiredLengthMm;
  assert.ok(required > 460 && required < 495, `нужная мензура ${required.toFixed(0)} мм`);
  assert.ok(required < 700);
});

test('карта достижимости: предел для стали на 700 мм около 273 Гц', () => {
  const feasibility = getFeasibility({ lengthMm: 700, materialId: 'steel' });
  assert.ok(Math.abs(feasibility.fMax - 273) < 2, `fmax = ${feasibility.fMax.toFixed(1)}`);
  assert.ok(feasibility.fMin > 10 && feasibility.fMin < 45, `fmin = ${feasibility.fMin.toFixed(1)}`);
});

test('первая мода закрытого объёма — c/2L', () => {
  const modes = getAirModes({ lengthMm: 1000, widthMm: 260, heightMm: 85 });
  assert.ok(Math.abs(modes[0].frequency - 171.5) < 1e-10);
  const longer = getAirModes({ lengthMm: 2000, widthMm: 260, heightMm: 85 });
  assert.ok(Math.abs(longer[0].frequency - 85.75) < 1e-10);
});

test('Гельмгольц коробки 740×420×90 с отверстием 70 мм', () => {
  const helmholtz = getHelmholtz({
    lengthMm: 740, widthMm: 420, heightMm: 90,
    holeDiameterMm: 70, holeCount: 1, wallMm: 15,
  });
  assert.ok(Math.abs(helmholtz.volumeLiters - 27.97) < 0.05);
  assert.ok(helmholtz.frequency > 70 && helmholtz.frequency < 79, `f = ${helmholtz.frequency.toFixed(1)}`);
});

test('подбор отверстия решает обратную задачу Гельмгольца', () => {
  const box = { lengthMm: 740, widthMm: 420, heightMm: 90, holeCount: 1, wallMm: 15 };
  const target = getHelmholtz({ ...box, holeDiameterMm: 70 }).frequency;
  const solved = solveHoleDiameter({ box, targetHz: target });
  assert.equal(solved.feasible, true);
  assert.ok(Math.abs(solved.diameterMm - 70) < 0.05, `d = ${solved.diameterMm.toFixed(2)}`);
  assert.ok(Math.abs(solved.frequency - target) < 1e-6);
});

test('подбор отверстия учитывает количество и границы 10–200 мм', () => {
  const box = { lengthMm: 740, widthMm: 420, heightMm: 90, holeCount: 2, wallMm: 15 };
  const target = getHelmholtz({ ...box, holeDiameterMm: 50 }).frequency;
  const solved = solveHoleDiameter({ box, targetHz: target });
  assert.equal(solved.feasible, true);
  assert.ok(Math.abs(solved.diameterMm - 50) < 0.05, `d = ${solved.diameterMm.toFixed(2)}`);

  const low = solveHoleDiameter({ box, targetHz: 1 });
  assert.equal(low.feasible, false);
  assert.equal(low.reason, 'low');
  const high = solveHoleDiameter({ box, targetHz: 1000 });
  assert.equal(high.feasible, false);
  assert.equal(high.reason, 'high');
  const none = solveHoleDiameter({ box: { ...box, holeCount: 0 }, targetHz: 80 });
  assert.equal(none.feasible, false);
  assert.equal(none.reason, 'no-hole');
});

test('первая мода деки 3 мм фанера с рёбрами через 120 мм — 85…120 Гц', () => {
  const box = { lengthMm: 740, widthMm: 420, ribSpacingMm: 120, ribWidthMm: 20, ribHeightMm: 8 };
  const { modes } = getPlateModes(box, { material: 'plywood', thicknessMm: 3 }, 4);
  assert.ok(modes[0].frequency > 85 && modes[0].frequency < 120, `f1 = ${modes[0].frequency.toFixed(1)}`);
  assert.ok(modes[1].frequency > modes[0].frequency);
});

test('частые рёбра поднимают моду деки', () => {
  const plate = { material: 'plywood', thicknessMm: 3 };
  const sparse = getPlateModes({ lengthMm: 740, widthMm: 420, ribSpacingMm: 240, ribWidthMm: 20, ribHeightMm: 8 }, plate, 1);
  const dense = getPlateModes({ lengthMm: 740, widthMm: 420, ribSpacingMm: 80, ribWidthMm: 20, ribHeightMm: 8 }, plate, 1);
  assert.ok(dense.modes[0].frequency > sparse.modes[0].frequency * 1.15);
  assert.ok(dense.modes[0].frequency < 250);
});

test('решатель рёбер приближается к целевой моде', () => {
  const best = solveRibSpacing({
    box: { lengthMm: 740, widthMm: 420, ribWidthMm: 20, ribHeightMm: 8 },
    plate: { material: 'plywood', thicknessMm: 3 },
    targetHz: 118,
  });
  assert.ok(best.spacingMm >= 60 && best.spacingMm <= 320);
  assert.ok(Math.abs(best.frequency - 118) < 20, `получено ${best.frequency.toFixed(1)} Гц при шаге ${best.spacingMm}`);
});

test('нагрузка на деку: перегиб 12° даёт около 418 Н при 2 кН', () => {
  const load = getTopLoad({
    totalTensionN: 2000,
    bridgeLengthMm: 360,
    breakAngleDeg: 12,
    plate: { material: 'plywood', thicknessMm: 3 },
    box: { ribSpacingMm: 120 },
  });
  assert.ok(Math.abs(load.downforce - 418) < 2, `давление ${load.downforce.toFixed(0)} Н`);
  assert.ok(load.deflectionMm > 0.02 && load.deflectionMm < 0.1, `прогиб ${load.deflectionMm.toFixed(3)} мм`);
  assert.ok(load.stressMPa < 5);
});

test('каждый пресет даёт ровно 30 струн по возрастанию высоты', () => {
  Object.values(PRESETS).forEach((preset) => {
    const notes = generateTuning(preset);
    assert.equal(notes.length, 30, preset.name);
    for (let index = 1; index < notes.length; index += 1) {
      const previous = notes[index - 1].midi + notes[index - 1].cents / 100;
      const current = notes[index].midi + notes[index].cents / 100;
      assert.ok(current >= previous, `${preset.name}: ${previous} → ${current}`);
    }
  });
});

test('чистый строй: 15 ступеней × 2 октавы без повторов', () => {
  const notes = generateTuning(PRESETS.just15);
  const unique = new Set(notes.map((note) => `${note.midi}:${note.cents}`));
  assert.equal(unique.size, 30);
  assert.equal(notes[1].cents, 11.73);
});

test('анализ унисона: 435 пар и один класс высоты', () => {
  const notes = Array.from({ length: 30 }, () => ({ midi: 36, cents: 0 }));
  const analysis = analyzeTuning(notes);
  assert.equal(analysis.unisons, 435);
  assert.equal(analysis.pitchClasses.size, 1);
});

test('распределение дублирует ноты, сохраняя порядок', () => {
  const source = [36, 40, 43, 48].map((midi) => ({ midi, cents: 0 }));
  const result = distributeNotes(source, 30);
  assert.equal(result.length, 30);
  assert.deepEqual([...new Set(result.map((note) => note.midi))].sort(), [36, 40, 43, 48]);
  assert.ok(result.every((note, index) => index === 0 || note.midi >= result[index - 1].midi));
});

test('унисон: 30 струн на одной ноте с линейной расстройкой', () => {
  const notes = unisonNotes(48, 30, 3);
  assert.equal(notes.length, 30);
  assert.ok(notes.every((note) => note.midi === 48));
  assert.ok(Math.abs(notes[0].cents + 3) < 0.01);
  assert.ok(Math.abs(notes[29].cents - 3) < 0.01);
  assert.ok(Math.abs(notes[15].cents) < 0.2);

  const flat = unisonNotes(48, 30, 0);
  assert.ok(flat.every((note) => note.cents === 0));
});

test('пресет «дрон + чистые интервалы» держит чистые отношения', () => {
  const notes = generateTuning(PRESETS.dronePure);
  assert.equal(notes.length, 30);
  for (let index = 1; index < notes.length; index += 1) {
    const previous = notes[index - 1].midi + notes[index - 1].cents / 100;
    const current = notes[index].midi + notes[index].cents / 100;
    assert.ok(current >= previous, `${previous} → ${current}`);
  }
  const septimal = notes.find((note) => note.midi === 58);
  assert.ok(septimal && Math.abs(septimal.cents + 31.17) < 0.01, `септима ${septimal?.cents}`);
  const third = notes.find((note) => note.midi === 52);
  assert.ok(third && Math.abs(third.cents + 13.69) < 0.01);
  const fifth = notes.find((note) => note.midi === 43);
  assert.ok(fifth && Math.abs(fifth.cents - 1.96) < 0.01);
});

test('пресет унисона даёт 30 струн одной высоты', () => {
  const notes = generateTuning(PRESETS.unison);
  assert.equal(notes.length, 30);
  assert.equal(new Set(notes.map((note) => note.midi)).size, 1);
});

test('струны, попавшие в моду корпуса, находятся', () => {
  const strings = makeStrings(generateTuning(PRESETS.just15), 0.35);
  const calculations = strings.map((string) => calculateString(string, { ...settings, scaleLengthMm: 700 }));
  const clash = findBodyClashes(calculations, [{ frequency: calculations[0].frequency, label: 'дека' }]);
  assert.ok(clash.length >= 1);
  assert.ok(Math.abs(clash[0].distanceCents) < 1);
});

test('сечение рёбер считается под нагрузку и пролёт', () => {
  const base = sizeRibs({ spanMm: 390, loadPerMeter: 1228, spacingMm: 120 });
  assert.ok(base.heightMm >= 6 && base.widthMm >= 10);
  assert.ok(Math.abs(base.widthMm - base.heightMm * 2) <= 1, `b ${base.widthMm}, h ${base.heightMm}`);
  assert.ok(base.stressMPa < 12, `σ ${base.stressMPa.toFixed(1)}`);

  const sparse = sizeRibs({ spanMm: 390, loadPerMeter: 1228, spacingMm: 200 });
  assert.ok(sparse.heightMm >= base.heightMm, `чаще ${base.heightMm}, реже ${sparse.heightMm}`);

  const heavy = sizeRibs({ spanMm: 390, loadPerMeter: 2600, spacingMm: 120 });
  assert.ok(heavy.heightMm > base.heightMm);
});

test('угол считается от высоты колка', () => {
  assert.ok(Math.abs(breakAngleFromPeg(12, 56, 0) - 12.1) < 0.2);
  assert.ok(Math.abs(breakAngleFromPeg(12, 56, 6) - 6.1) < 0.2);
  assert.ok(Math.abs(breakAngleFromPeg(12, 56, 12)) < 0.05);
  assert.ok(breakAngleFromPeg(12, 56, -6) > 17);
});

test('угол перегиба считается из высоты и расстояния до колков', () => {
  assert.ok(Math.abs(breakAngleDeg(12, 56) - 12.1) < 0.2);
  assert.ok(Math.abs(breakAngleDeg(12, 112) - 6.1) < 0.2);
  assert.ok(breakAngleDeg(12, 28) > 20);
  const angle = breakAngleDeg(12, 56);
  assert.ok(Math.abs(pegHeightMm(12, 56, angle)) < 1e-9, 'при расчётном угле колок на уровне деки');
});

test('высота колка считается от угла перегиба', () => {
  // h = 10, d = 50, угол 12° → колок чуть ниже деки
  const shallow = pegHeightMm(10, 50, 12);
  assert.ok(Math.abs(shallow + 0.63) < 0.1, `высота ${shallow.toFixed(2)}`);
  // тот же угол 0° — колок на высоте струны
  assert.ok(Math.abs(pegHeightMm(10, 50, 0.2) - 9.83) < 0.2);
  // больше угол — ниже колок
  assert.ok(pegHeightMm(10, 50, 20) < pegHeightMm(10, 50, 8));
});

test('рёбра: позиции и пересечение с отверстием', () => {
  const layout = ribPositions(420, 15, 120);
  assert.equal(layout.count, 3);
  assert.deepEqual(layout.offsets.map((value) => Math.round(value)), [-120, 0, 120]);

  const box = {
    lengthMm: 740, widthMm: 420, wallMm: 15, ribSpacingMm: 120,
    ribWidthMm: 20, holeDiameterMm: 70, holeCount: 1,
  };
  assert.equal(ribsCrossHole(box), 1);
  assert.equal(ribsCrossHole({ ...box, ribSpacingMm: 160 }), 0);
  assert.equal(ribsCrossHole({ ...box, holeCount: 0 }), 0);

  const plate = { material: 'plywood', thicknessMm: 3 };
  const crossed = getPlateModes({ ...box }, plate, 1).modes[0].frequency;
  const closed = getPlateModes({ ...box, holeCount: 0 }, plate, 1).modes[0].frequency;
  assert.ok(crossed < closed, `с отверстием ${crossed}, без ${closed}`);
});

test('полоса струн: шаг × (n − 1)', () => {
  assert.equal(stringBandMm(30, 12), 348);
  assert.equal(stringBandMm(1, 12), 0);
  assert.equal(stringBandMm(12, 10), 110);
});

test('масштаб и хвост корпуса растут с объёмом', () => {
  const small = { lengthMm: 740, widthMm: 420, heightMm: 55 };
  const base = { ...small, heightMm: 90 };
  const big = { ...small, heightMm: 140 };
  assert.ok(Math.abs(bodyScale(base) - 1) < 0.01, `эталон 28 л даёт ${bodyScale(base)}`);
  assert.ok(bodyScale(small) < 0.9 && bodyScale(big) > 1.1);
  assert.ok(bodyTailSeconds(big) > bodyTailSeconds(base));
  assert.ok(bodyTailSeconds(base) > 0.3 && bodyTailSeconds(base) < 0.5);
});

test('без отверстия резонанса Гельмгольца нет', () => {
  const box = { lengthMm: 740, widthMm: 420, heightMm: 90, holeDiameterMm: 70, holeCount: 0, wallMm: 15 };
  const helmholtz = getHelmholtz(box);
  assert.equal(helmholtz.frequency, 0);
  assert.equal(helmholtz.hasHole, false);
  const report = getBodyReport(box, { material: 'plywood', thicknessMm: 3 });
  assert.ok(report.warnings.some((warning) => warning.includes('Отверстия нет')));
  assert.equal(report.plate.modes.length > 0, true);
});

test('без намотки решатель делает голую струну и предупреждает', () => {
  const plan = planString({ frequency: midiToFrequency(36), lengthMm: 700, allowWound: false });
  assert.equal(plan.kind, 'plain');
  assert.equal(plan.wrapMm, 0);
  assert.ok(plan.feasible);
  assert.ok(plan.warnings.some((warning) => warning.includes('Намотка отключена')));
  assert.ok(plan.inharmonicity > 1e-4);
});

test('настройка «без намотки» переводит обвитую струну в голую', () => {
  const string = { midi: 36, cents: 0, kind: 'wound', coreMm: 0.4, wrapMm: 0.3 };
  const plain = calculateString(string, { ...settings, scaleLengthMm: 700, woundStrings: false });
  assert.equal(plain.kind, 'plain');
  assert.equal(plain.wrapMm, 0);
  assert.equal(plain.diameterMm, plain.coreMm);
});

test('количество струн задаётся при генерации строя', () => {
  const notes = generateTuning({ ...PRESETS.just15, count: 12 });
  assert.equal(notes.length, 12);
  assert.equal(makeStrings(notes).length, 12);
  assert.equal(unisonNotes(48, 7, 2).length, 7);
  assert.equal(makeStrings(generateTuning({ ...PRESETS.just15, count: 1 })).length, 1);
  const forty = generateTuning({ ...PRESETS.just15, count: 40 });
  assert.equal(forty.length, 40);
  for (let index = 1; index < forty.length; index += 1) {
    assert.ok(forty[index].midi + forty[index].cents / 100 >= forty[index - 1].midi + forty[index - 1].cents / 100);
  }
});

test('CSV содержит спецификацию струн и раздел корпуса', () => {
  const strings = makeStrings(generateTuning(PRESETS.drone), 0.35);
  const calculations = strings.map((string) => calculateString(string, settings));
  const body = {
    box: { lengthMm: 740, widthMm: 420, heightMm: 90, ribSpacingMm: 120 },
    helmholtz: getHelmholtz({ lengthMm: 740, widthMm: 420, heightMm: 90, holeDiameterMm: 70 }),
    plate: { ...getBodyReport({ lengthMm: 740, widthMm: 420, heightMm: 90, holeDiameterMm: 70 }, { material: 'plywood', thicknessMm: 3 }).plate, material: 'Фанера' },
    modes: [],
    thicknessMm: 3,
    totalTension: 2100,
    breakAngleDeg: 12,
    load: { downforce: 418, deflectionMm: 0.04, stressMPa: 0.9 },
  };
  const csv = stringsToCsv(strings, calculations, settings, body);
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 48);
  assert.ok(csv.includes('Ингармоничность') === false);
  assert.ok(csv.includes('% разрыва'));
  assert.ok(csv.includes('Гельмгольц'));
  assert.ok(csv.startsWith('\uFEFF'));
});

test('центовое расстояние симметрично', () => {
  assert.ok(Math.abs(centsBetween(440, 220) - 1200) < 1e-9);
  assert.ok(Math.abs(centsBetween(220, 440) + 1200) < 1e-9);
});

test('measureString считает массу обмотки с коэффициентом укладки', () => {
  const measured = measureString({
    frequency: 65.406, lengthMm: 700, kind: 'wound', coreMm: 0.3, wrapMm: 0.2,
  });
  assert.ok(measured.diameterMm > 0.69 && measured.diameterMm < 0.71);
  assert.ok(measured.linearDensity > 2e-3 && measured.linearDensity < 1.2e-2);
});
