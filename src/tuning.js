export const SCALES = {
  unison: {
    name: 'Унисон (одна нота)',
    cents: [0],
    includeTop: false,
  },
  just15: {
    name: 'Чистая, 15 ступеней (5- и 7-предел)',
    cents: [0, 111.73, 203.91, 231.17, 315.64, 386.31, 435.08, 498.04, 551.32, 590.22, 701.96, 813.69, 840.53, 884.36, 1088.27],
    includeTop: false,
  },
  just12: {
    name: 'Чистая, 12 ступеней (5-предел)',
    cents: [0, 111.73, 203.91, 315.64, 386.31, 498.04, 590.22, 701.96, 813.69, 884.36, 1017.6, 1088.27],
  },
  majorPentatonic: {
    name: 'Мажорная пентатоника',
    cents: [0, 200, 400, 700, 900],
  },
  minorPentatonic: {
    name: 'Минорная пентатоника',
    cents: [0, 300, 500, 700, 1000],
  },
  major: {
    name: 'Натуральный мажор',
    cents: [0, 200, 400, 500, 700, 900, 1100],
  },
  minor: {
    name: 'Натуральный минор',
    cents: [0, 200, 300, 500, 700, 800, 1000],
  },
  dorian: {
    name: 'Дорийский лад',
    cents: [0, 200, 300, 500, 700, 900, 1000],
  },
  lydian: {
    name: 'Лидийский лад',
    cents: [0, 200, 400, 600, 700, 900, 1100],
  },
  mixolydian: {
    name: 'Миксолидийский лад',
    cents: [0, 200, 400, 500, 700, 900, 1000],
  },
  hirajoshi: {
    name: 'Хирадзёси',
    cents: [0, 200, 300, 700, 800],
  },
};

/** Курс из нескольких струн одной ноты. */
function course(midi, cents, count) {
  return Array.from({ length: count }, () => ({ midi, cents }));
}

export const PRESETS = {
  dronePure: {
    name: 'Дрон + чистые интервалы (C)',
    customNotes: [
      ...course(36, 0, 4),        // C2 — тоника-бурдон
      ...course(41, -1.96, 2),    // F2 — кварта 4:3
      ...course(43, 1.96, 2),     // G2 — квинта 3:2
      ...course(48, 0, 4),        // C3 — октава
      ...course(50, 3.91, 2),     // D3 — тон 9:8
      ...course(52, -13.69, 3),   // E3 — б. терция 5:4
      ...course(53, -1.96, 3),    // F3 — кварта
      ...course(55, 1.96, 3),     // G3 — квинта
      ...course(56, 15.64, 2),    // A♭3 — м. терция 6:5
      ...course(57, -15.64, 2),   // A3 — б. секста 5:3
      ...course(58, -31.17, 2),   // B♭3 — гармоническая септима 7:4
      ...course(60, 0, 1),        // C4 — верхняя октава
    ],
  },
  unison: {
    name: 'Унисон C3 · все струны в одной ноте',
    root: 48,
    scale: 'unison',
    octaves: 1,
  },
  just15: {
    name: 'Чистый строй C · 15 ступеней × 2 октавы',
    root: 36,
    scale: 'just15',
    octaves: 2,
  },
  just12: {
    name: 'Чистый строй C · 12 ступеней',
    root: 36,
    scale: 'just12',
    octaves: 2,
  },
  pentatonic: {
    name: 'Пентатоника C · мягкая',
    root: 36,
    scale: 'majorPentatonic',
    octaves: 3,
  },
  dorian: {
    name: 'Дорийский D · открытый',
    root: 38,
    scale: 'dorian',
    octaves: 2,
  },
  lydian: {
    name: 'Лидийский C · светлый',
    root: 36,
    scale: 'lydian',
    octaves: 2,
  },
  hirajoshi: {
    name: 'Хирадзёси D · созерцательный',
    root: 38,
    scale: 'hirajoshi',
    octaves: 4,
  },
  drone: {
    name: 'Бурдон C–G · три тона',
    customNotes: [36, 43, 48],
  },
};

/** Абсолютные центы → { midi, cents }. */
function splitCents(totalCents) {
  const midi = Math.floor(totalCents / 100);
  return { midi, cents: Number((totalCents - midi * 100).toFixed(4)) };
}

export function noteFromCents(totalCents) {
  return splitCents(totalCents);
}

export function generateTuning({ root, scale, octaves = 2, count = 30, customNotes }) {
  if (customNotes?.length) {
    const notes = customNotes.map((note) => (typeof note === 'number'
      ? { midi: note, cents: 0 }
      : { midi: Math.round(note.midi), cents: note.cents ?? 0 }));
    notes.sort((first, second) => (first.midi + first.cents / 100) - (second.midi + second.cents / 100));
    return distributeNotes(notes, count);
  }

  const definition = SCALES[scale] ?? SCALES.just15;
  const base = root * 100;
  const notes = [];

  for (let octave = 0; octave < Math.max(1, octaves); octave += 1) {
    definition.cents.forEach((cents) => notes.push(base + cents + octave * 1200));
  }
  if (definition.includeTop !== false) notes.push(base + octaves * 1200);

  const unique = [...new Set(notes.map((value) => Math.round(value * 100) / 100))]
    .sort((a, b) => a - b)
    .map(splitCents);

  return distributeNotes(unique, count);
}

export function distributeNotes(notes, count = 30) {
  if (!notes.length) return [];
  if (notes.length >= count) return notes.slice(0, count);

  // Недостающие струны дублируют ноты равномерно по набору (курс/унисон),
  // сохраняя порядок по высоте.
  const extra = count - notes.length;
  const result = [];
  let accumulator = 0;

  notes.forEach((note) => {
    accumulator += extra;
    const add = Math.floor(accumulator / notes.length);
    accumulator -= add * notes.length;
    for (let copy = 0; copy <= add && result.length < count; copy += 1) {
      result.push(note);
    }
  });
  return result;
}

/**
 * Унисон: все струны на одной ноте с линейной расстройкой от −spread до +spread.
 * Нулевая расстройка даёт абсолютный унисон, ненулевая — медленные биения.
 */
export function unisonNotes(rootMidi, count = 30, spreadCents = 0) {
  return Array.from({ length: count }, (_, index) => {
    const position = count === 1 ? 0 : index / (count - 1) - 0.5;
    return {
      midi: rootMidi,
      cents: Number((position * 2 * spreadCents).toFixed(2)),
    };
  });
}

export function makeStrings(notes, coreMm = 0.3, previousStrings = []) {
  return notes.map((note, index) => {
    const previous = previousStrings[index];
    const midi = typeof note === 'number' ? note : note.midi;
    const cents = typeof note === 'number' ? 0 : (note.cents ?? 0);
    return {
      midi,
      cents,
      kind: previous?.kind ?? 'plain',
      coreMm: previous?.coreMm ?? previous?.diameterMm ?? coreMm,
      wrapMm: previous?.wrapMm ?? 0,
      diameterMm: previous?.diameterMm ?? coreMm,
    };
  });
}

export function stringsToCsv(strings, calculations, settings, body = null) {
  const header = [
    'Струна', 'Нота', 'Центы', 'Тип', 'Сердечник мм', 'Обмотка мм', 'Общий Ø мм',
    'f Гц', 'μ кг/м', 'T Н', 'кгс', 'σ МПа', '% разрыва', 'B', 'Материал', 'Обмотка',
    'Мензура мм',
  ].join(';');

  const rows = strings.map((string, index) => {
    const calculated = calculations[index];
    return [
      index + 1,
      string.noteName ?? `${string.midi}`,
      (string.cents ?? 0).toFixed(1),
      calculated.kind === 'wound' ? 'обвитая' : 'голая',
      calculated.coreMm.toFixed(3),
      calculated.wrapMm.toFixed(3),
      calculated.diameterMm.toFixed(3),
      calculated.frequency.toFixed(3),
      calculated.linearDensity.toExponential(3),
      calculated.tension.toFixed(2),
      (calculated.tension / 9.80665).toFixed(3),
      calculated.stressMPa.toFixed(0),
      (calculated.loadRatio * 100).toFixed(1),
      calculated.inharmonicity.toExponential(2),
      settings.material,
      settings.wrapMaterial ?? 'bronze',
      settings.scaleLengthMm,
    ].join(';');
  }).join('\n');

  let extra = '';
  if (body) {
    extra = `\n\nКорпус\n`;
    extra += `Габариты;${body.box.lengthMm}×${body.box.widthMm}×${body.box.heightMm} мм\n`;
    extra += `Объём;${body.helmholtz.volumeLiters.toFixed(1)} л\n`;
    extra += `Отверстие;${body.helmholtz.hasHole ? `${body.helmholtz.holeDiameterMm} мм × ${body.helmholtz.holeCount}` : 'нет (закрытый корпус)'}\n`;
    extra += `Гельмгольц;${body.helmholtz.hasHole ? `${body.helmholtz.frequency.toFixed(1)} Гц` : '—'}\n`;
    extra += `Моды деки;${body.plate.modes.slice(0, 4).map((mode) => mode.frequency.toFixed(0)).join(' · ')} Гц\n`;
    extra += `Дека;${body.plate.material} ${body.thicknessMm} мм, шаг рёбер ${body.box.ribSpacingMm} мм\n`;
    extra += `Сечение рёбер;${body.box.ribWidthMm} × ${body.box.ribHeightMm} мм\n`;
    extra += `Калибровка деки;коэффициент краёв ${body.edgeFactor ? body.edgeFactor.toFixed(2) : '—'}\n`;
    extra += `Шаг струн;${body.box.stringSpacingMm} мм\n`;
    extra += `Высота струн;${body.box.stringHeightMm} мм над декой\n`;
    extra += `Колки;${body.box.tailPinMm} мм от бриджа, перегиб ${body.breakAngleDeg.toFixed(1)}°\n`;
    extra += `Высота колка;${(body.box.pegHeightMm ?? 0).toFixed(1)} мм над декой\n`;
    extra += `Суммарное натяжение;${body.totalTension.toFixed(0)} Н (${(body.totalTension / 9.80665).toFixed(1)} кгс)\n`;
    extra += `Давление на деку;${body.load.downforce.toFixed(0)} Н при угле ${body.breakAngleDeg}°\n`;
    extra += `Прогиб деки;${body.load.deflectionMm.toFixed(2)} мм, напряжение ${body.load.stressMPa.toFixed(1)} МПа\n`;
  }

  return `\uFEFF${header}\n${rows}${extra}`;
}
