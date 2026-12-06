/**
 * Физика струны, корпуса-резонатора и деки.
 * Внутри все расчёты в СИ; наружу размеры отдаются в мм, силы в Н.
 */

export const SPEED_OF_SOUND = 343;
export const WRAP_PACKING = 0.72;
export const DEFAULT_MAX_INHARMONICITY = 1e-4;
export const DEFAULT_TARGET_TENSION = 70;
export const DEFAULT_MAX_LOAD = 0.5;
export const MIN_TENSION = 25;
export const MAX_TENSION = 160;

export const MATERIALS = {
  steel: {
    id: 'steel',
    name: 'Сталь (фортепианная)',
    density: 7850,
    youngModulus: 200e9,
    ultimateStressMPa: 2300,
  },
  bronze: {
    id: 'bronze',
    name: 'Фосфористая бронза',
    density: 8800,
    youngModulus: 110e9,
    ultimateStressMPa: 900,
  },
  brass: {
    id: 'brass',
    name: 'Латунь',
    density: 8500,
    youngModulus: 100e9,
    ultimateStressMPa: 600,
  },
  nylon: {
    id: 'nylon',
    name: 'Нейлон (монофиламент)',
    density: 1150,
    youngModulus: 5e9,
    ultimateStressMPa: 120,
  },
  gut: {
    id: 'gut',
    name: 'Жила',
    density: 1300,
    youngModulus: 4e9,
    ultimateStressMPa: 110,
  },
};

/** Материалы деки: плотность и модуль упругости в плоскости. */
export const PLATE_MATERIALS = {
  plywood: {
    id: 'plywood',
    name: 'Фанера (берёза, 3 слоя)',
    density: 690,
    youngModulus: 7e9,
    poisson: 0.15,
  },
  spruce: {
    id: 'spruce',
    name: 'Ель (резонансная)',
    density: 430,
    youngModulus: 11e9,
    poisson: 0.3,
  },
  pine: {
    id: 'pine',
    name: 'Сосна',
    density: 500,
    youngModulus: 10e9,
    poisson: 0.3,
  },
};

export const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function midiToFrequency(midi, a4 = 440) {
  return a4 * 2 ** ((midi - 69) / 12);
}

export function frequencyToMidi(frequency, a4 = 440) {
  return 69 + 12 * Math.log2(frequency / a4);
}

export function midiToNote(midi) {
  const rounded = Math.round(midi);
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}

export function noteNameWithoutOctave(midi) {
  return NOTE_NAMES[((Math.round(midi) % 12) + 12) % 12];
}

export function noteLabel(string) {
  const cents = string.cents ?? 0;
  const base = midiToNote(string.midi);
  if (Math.abs(cents) < 0.5) return base;
  return `${base}${cents > 0 ? '+' : '−'}${Math.abs(cents).toFixed(1)}¢`;
}

export function centsBetween(a, b) {
  return 1200 * Math.log2(a / b);
}

/* ------------------------------------------------------------------ */
/* Струна                                                              */
/* ------------------------------------------------------------------ */

/**
 * Полный расчёт струны по её геометрии.
 * Для обвитой струны масса складывается из сердечника и обмотки,
 * а жёсткость на изгиб считается только по сердечнику.
 */
export function measureString({
  frequency,
  lengthMm,
  materialId = 'steel',
  wrapMaterialId = 'bronze',
  kind = 'plain',
  coreMm = 0.3,
  wrapMm = 0,
}) {
  const core = MATERIALS[materialId] ?? MATERIALS.steel;
  const wrap = MATERIALS[wrapMaterialId] ?? MATERIALS.bronze;
  const length = lengthMm / 1000;
  const wound = kind === 'wound';
  const coreDiameter = Math.max(0.03e-3, coreMm / 1000);
  const wrapThickness = wound ? Math.max(0, wrapMm / 1000) : 0;
  const totalDiameter = coreDiameter + 2 * wrapThickness;

  const coreArea = Math.PI * coreDiameter ** 2 / 4;
  const wrapArea = wound
    ? Math.PI * (totalDiameter ** 2 - coreDiameter ** 2) / 4
    : 0;
  const linearDensity = core.density * coreArea + wrap.density * wrapArea * WRAP_PACKING;

  const tension = linearDensity * (2 * length * frequency) ** 2;
  const stressMPa = tension / coreArea / 1e6;
  const loadRatio = stressMPa / core.ultimateStressMPa;

  // B = π²·E·I/(T·L²), I = πd⁴/64  →  B = π³·E·d⁴/(64·T·L²)
  const inertia = Math.PI * coreDiameter ** 4 / 64;
  const inharmonicity = Math.PI ** 2 * core.youngModulus * inertia
    / Math.max(tension, 1e-9) / length ** 2;

  // Напряжение в струне прямо задаёт максимальную высоту тона при мензуре:
  // f_max = (1/2L)·√(σ_доп/ρ_eff).
  const effectiveDensity = linearDensity / coreArea;

  return {
    frequency,
    lengthMm,
    kind: wound ? 'wound' : 'plain',
    materialId: core.id,
    wrapMaterialId: wrap.id,
    coreMm: coreDiameter * 1000,
    wrapMm: wrapThickness * 1000,
    diameterMm: totalDiameter * 1000,
    linearDensity,
    effectiveDensity,
    coreArea,
    tension,
    stressMPa,
    loadRatio,
    inharmonicity,
    waveSpeed: 2 * length * frequency,
    loadLabel: loadRatio >= 0.85 ? 'critical' : loadRatio >= 0.6 ? 'high' : loadRatio >= 0.4 ? 'elevated' : 'normal',
    bLabel: inharmonicity < 3e-5 ? 'clean' : inharmonicity < 1e-4 ? 'normal' : inharmonicity < 5e-4 ? 'audible' : 'bell',
  };
}

/** Совместимый с прежним API расчёт струны из состояния проекта. */
export function calculateString(string, settings) {
  const frequency = midiToFrequency(string.midi + (string.cents ?? 0) / 100, settings.a4);
  const allowWound = settings.woundStrings !== false;
  const measured = measureString({
    frequency,
    lengthMm: settings.scaleLengthMm,
    materialId: settings.material,
    wrapMaterialId: settings.wrapMaterial ?? 'bronze',
    kind: allowWound && string.kind === 'wound' ? 'wound' : 'plain',
    coreMm: string.coreMm ?? string.diameterMm ?? 0.3,
    wrapMm: allowWound ? (string.wrapMm ?? 0) : 0,
  });
  measured.warnings = stringWarnings(measured, settings.inharmonicityTarget ?? DEFAULT_MAX_INHARMONICITY);
  return measured;
}

export function stringWarnings(result, maxInharmonicity = DEFAULT_MAX_INHARMONICITY) {
  const warnings = [];
  if (result.loadRatio >= 0.5) {
    warnings.push(`Нагрузка ${(result.loadRatio * 100).toFixed(0)} % от предела прочности — для постройки нужен запас и проверка проволоки.`);
  }
  if (result.inharmonicity > maxInharmonicity) {
    warnings.push(`Ингармоничность B = ${result.inharmonicity.toExponential(1)}: обертоны уходят от гармонического ряда, интервалы будут «плыть».`);
  }
  if (result.tension < MIN_TENSION) {
    warnings.push(`Натяжение ${result.tension.toFixed(0)} Н — струна будет вялой и глухой.`);
  }
  if (result.tension > MAX_TENSION) {
    warnings.push(`Натяжение ${result.tension.toFixed(0)} Н — велико для деревянной рамы, проверьте клёцы и бридж.`);
  }
  return warnings;
}

/* ------------------------------------------------------------------ */
/* Решатель калибров                                                   */
/* ------------------------------------------------------------------ */

/**
 * Подбирает струну под ноту, мензуру и материал:
 * 1) пробует голую струну нужного натяжения и проверяет ингармоничность;
 * 2) если жёсткости слишком много — считает обвитую: сердечник по пределу B,
 *    обмотку — по недостающей массе;
 * 3) если нота физически недостижима, говорит, какая мензура нужна.
 */
export function planString({
  frequency,
  lengthMm,
  materialId = 'steel',
  wrapMaterialId = 'bronze',
  targetTensionN = DEFAULT_TARGET_TENSION,
  maxLoadRatio = DEFAULT_MAX_LOAD,
  maxInharmonicity = DEFAULT_MAX_INHARMONICITY,
  minCoreMm = 0.15,
  maxCoreMm = 1.6,
  maxTotalMm = 3.2,
  minWrapMm = 0.05,
  allowWound = true,
}) {
  const core = MATERIALS[materialId] ?? MATERIALS.steel;
  const wrap = MATERIALS[wrapMaterialId] ?? MATERIALS.bronze;
  const length = lengthMm / 1000;
  const omega = (2 * length * frequency) ** 2;
  const warnings = [];
  const notes = [];

  const sigma = core.ultimateStressMPa * 1e6;
  const plainLoadRatio = omega * core.density / sigma;
  const requiredLengthMm = plainLoadRatio > maxLoadRatio
    ? lengthMm * Math.sqrt(maxLoadRatio / plainLoadRatio)
    : lengthMm;

  if (plainLoadRatio > maxLoadRatio) {
    const plan = measureString({ frequency, lengthMm, materialId, kind: 'plain', coreMm: 0.4 });
    return {
      feasible: false,
      reason: 'strength',
      requiredLengthMm,
      ...plan,
      warnings: [
        `Ни одна струна из этого материала не выдержит ${frequency.toFixed(1)} Гц на мензуре ${lengthMm} мм: ${(plainLoadRatio * 100).toFixed(0)} % от предела прочности.`,
        `Нужна мензура не длиннее ${Math.round(requiredLengthMm)} мм или ниже тон.`,
      ],
      notes,
    };
  }

  const muRequired = targetTensionN / omega;
  const plainDiameterMm = Math.sqrt(4 * muRequired / (Math.PI * core.density)) * 1000;
  const plainB = Math.PI ** 3 * core.youngModulus * (plainDiameterMm / 1000) ** 4
    / (64 * targetTensionN * length ** 2);

  if (plainDiameterMm >= minCoreMm && plainDiameterMm <= maxCoreMm && plainB <= maxInharmonicity) {
    const plan = measureString({
      frequency,
      lengthMm,
      materialId,
      wrapMaterialId,
      kind: 'plain',
      coreMm: plainDiameterMm,
    });
    return { feasible: true, reason: 'plain', requiredLengthMm, ...plan, warnings, notes };
  }

  // Намотка отключена: берём голую струну даже если она жёсткая.
  if (!allowWound) {
    const clamped = clamp(plainDiameterMm, minCoreMm, maxCoreMm);
    const plan = measureString({
      frequency,
      lengthMm,
      materialId,
      wrapMaterialId,
      kind: 'plain',
      coreMm: clamped,
    });
    const feasible = plan.loadRatio <= maxLoadRatio;
    if (plainDiameterMm > maxCoreMm) {
      warnings.push(`Для ${frequency.toFixed(1)} Гц нужна голая струна ${plainDiameterMm.toFixed(2)} мм — это выше разумного предела ${maxCoreMm} мм, натяжение будет ниже целевого.`);
    }
    if (plan.inharmonicity > maxInharmonicity) {
      warnings.push(`Намотка отключена, поэтому B = ${plan.inharmonicity.toExponential(1)}: обертоны уйдут от гармонического ряда.`);
    }
    if (plan.tension < MIN_TENSION) {
      warnings.push(`Натяжение ${plan.tension.toFixed(0)} Н — струна будет вялой.`);
    }
    return {
      feasible,
      reason: feasible ? 'plain-only' : 'geometry',
      requiredLengthMm,
      ...plan,
      warnings,
      notes,
    };
  }

  // --- обвитая струна -------------------------------------------------
  const dcMaxByB = (64 * maxInharmonicity * 0.8 * targetTensionN * length ** 2
    / (Math.PI ** 3 * core.youngModulus)) ** 0.25;
  const dcMinByStress = Math.sqrt(4 * targetTensionN / (Math.PI * sigma * maxLoadRatio));
  let coreMm = clamp(dcMaxByB * 1000, minCoreMm, maxCoreMm);
  const coreMass = core.density * Math.PI * (coreMm / 1000) ** 2 / 4;

  if (coreMass >= muRequired * 0.85) {
    coreMm = Math.sqrt(4 * muRequired * 0.7 / (Math.PI * core.density)) * 1000;
  }

  const coreMu = core.density * Math.PI * (coreMm / 1000) ** 2 / 4;
  const wrapMu = Math.max(0, muRequired - coreMu);
  const wrapArea = wrapMu / (wrap.density * WRAP_PACKING);
  const totalDiameterMm = Math.sqrt((coreMm / 1000) ** 2 + 4 * wrapArea / Math.PI) * 1000;
  const wrapMm = Math.max(0, (totalDiameterMm - coreMm) / 2);

  const plan = measureString({
    frequency,
    lengthMm,
    materialId,
    wrapMaterialId,
    kind: 'wound',
    coreMm,
    wrapMm,
  });

  let feasible = true;
  if (plan.loadRatio > maxLoadRatio) {
    feasible = false;
    const woundRequired = lengthMm * Math.sqrt(maxLoadRatio / plan.loadRatio);
    warnings.push(`Сердечник не выдержит: ${(plan.loadRatio * 100).toFixed(0)} % от предела. Нужна мензура не длиннее ${Math.round(woundRequired)} мм.`);
  }
  if (dcMinByStress * 1000 > coreMm * 1.05) {
    warnings.push(`Предел прочности требует сердечник не тоньше ${(dcMinByStress * 1000).toFixed(2)} мм, а ингармоничность допускает ${coreMm.toFixed(2)} мм.`);
  }
  if (wrapMm < minWrapMm) {
    warnings.push(`Обмотка ${wrapMm.toFixed(3)} мм — тоньше технологического минимума; берите сердечник толще.`);
  }
  if (totalDiameterMm > maxTotalMm) {
    feasible = false;
    warnings.push(`Общий диаметр ${totalDiameterMm.toFixed(2)} мм превышает разумный предел ${maxTotalMm} мм.`);
  }
  if (plan.inharmonicity > maxInharmonicity) {
    warnings.push(`B = ${plan.inharmonicity.toExponential(1)} всё ещё выше цели ${maxInharmonicity.toExponential(1)}.`);
  }
  if (wrapMu > 0) {
    notes.push(`Обмотка ${wrapMm.toFixed(2)} мм, ${wrap.name.toLowerCase()}, сердечник ${coreMm.toFixed(2)} мм.`);
  }

  return {
    feasible,
    reason: feasible ? 'wound' : 'geometry',
    requiredLengthMm,
    ...plan,
    warnings,
    notes,
  };
}

/** Подбирает калибры для всего набора струн. */
export function planInstrument(strings, settings, options = {}) {
  return strings.map((string) => planString({
    frequency: midiToFrequency(string.midi + (string.cents ?? 0) / 100, settings.a4),
    lengthMm: settings.scaleLengthMm,
    materialId: settings.material,
    wrapMaterialId: settings.wrapMaterial ?? 'bronze',
    ...options,
  }));
}

/** Превращает план в поля струны. */
export function applyPlan(string, plan) {
  return {
    ...string,
    kind: plan.kind,
    coreMm: Number(plan.coreMm.toFixed(3)),
    wrapMm: Number(plan.wrapMm.toFixed(3)),
    diameterMm: Number(plan.diameterMm.toFixed(3)),
  };
}

/* ------------------------------------------------------------------ */
/* Достижимый диапазон                                                 */
/* ------------------------------------------------------------------ */

export function getFeasibility({
  lengthMm,
  materialId = 'steel',
  maxLoadRatio = DEFAULT_MAX_LOAD,
  minTensionN = 35,
  maxTotalMm = 3.2,
}) {
  const core = MATERIALS[materialId] ?? MATERIALS.steel;
  const length = lengthMm / 1000;
  const fMax = Math.sqrt(maxLoadRatio * core.ultimateStressMPa * 1e6 / (4 * length ** 2 * core.density));
  const heaviestDensity = 6600; // обвитая струна: масса при том же диаметре
  const muMax = heaviestDensity * Math.PI * (maxTotalMm / 1000) ** 2 / 4;
  const fMin = Math.sqrt(minTensionN / (4 * length ** 2 * muMax));
  return { fMin, fMax, lengthMm, materialId };
}

/** Классификация точки на карте: чем можно взять эту ноту при этой мензуре. */
export function classifyPitch(frequency, lengthMm, materialId, options = {}) {
  const plan = planString({ frequency, lengthMm, materialId, ...options });
  if (!plan.feasible) return 'impossible';
  if (plan.loadRatio >= (options.maxLoadRatio ?? DEFAULT_MAX_LOAD) * 0.9) return 'tight';
  return plan.kind;
}

/* ------------------------------------------------------------------ */
/* Корпус: воздух, дека, рёбра                                         */
/* ------------------------------------------------------------------ */

/** Угол перегиба по высоте колка: atan((высота струны − высота колка) / расстояние). */
export function breakAngleFromPeg(stringHeightMm, tailPinMm, pegHeightMm) {
  const drop = stringHeightMm - pegHeightMm;
  return Math.atan2(drop, Math.max(1, tailPinMm)) * 180 / Math.PI;
}

/** Угол перегиба: atan(высота струны / расстояние до колков) — колок на уровне деки. */
export function breakAngleDeg(stringHeightMm, tailPinMm) {
  const height = Math.max(0.5, stringHeightMm);
  const distance = Math.max(1, tailPinMm);
  return Math.atan2(height, distance) * 180 / Math.PI;
}

/** Высота точки крепления на колке над декой: h − d·tan(угол). Минус — ниже деки. */
export function pegHeightMm(stringHeightMm, tailPinMm, breakAngleDegrees) {
  const drop = Math.max(0, tailPinMm) * Math.tan(Math.max(0.1, breakAngleDegrees) * Math.PI / 180);
  return stringHeightMm - drop;
}

/**
 * Сечение ребра под нагрузку: изгиб между стенками не должен давать
 * напряжение выше targetStress, а высота — не меньше span/40.
 * Ширина берётся как 2h; результат округляется до миллиметра.
 */
export function sizeRibs({
  spanMm,
  loadPerMeter,
  spacingMm,
  targetStressMPa = 8,
  aspect = 2,
}) {
  const span = Math.max(0.05, spanMm / 1000);
  const pitch = Math.max(0.02, spacingMm / 1000);
  const q = Math.max(1, loadPerMeter * pitch);
  const moment = q * span ** 2 / 8;
  // W = b·h²/6 при b = 2h → W = h³/3
  const requiredInertia = moment / (targetStressMPa * 1e6);
  const heightByStress = Math.cbrt(3 * requiredInertia) * 1000;
  const heightBySpan = spanMm / 40;
  const height = clamp(Math.max(heightByStress, heightBySpan, 6), 6, 30);
  const width = clamp(height * aspect, 10, 60);
  return {
    heightMm: Math.round(height),
    widthMm: Math.round(width),
    stressMPa: moment / ((width / 1000) * (height / 1000) ** 2 / 6) / 1e6,
  };
}

/** Позиции продольных рёбер поперёк деки (мм от центра). */
export function ribPositions(widthMm, wallMm, spacingMm) {
  const inner = Math.max(0, widthMm - 2 * wallMm);
  const pitch = Math.max(10, spacingMm);
  let count = Math.max(1, Math.round(inner / pitch));
  while (count > 1 && (count - 1) * pitch > inner) count -= 1;
  const span = (count - 1) * pitch;
  return {
    count,
    pitch,
    span,
    offsets: Array.from({ length: count }, (_, index) => -span / 2 + index * pitch),
  };
}

/** Сколько рёбер попадает под отверстие. */
export function ribsCrossHole(box) {
  const layout = ribPositions(box.widthMm, box.wallMm ?? 0, box.ribSpacingMm ?? 120);
  const holes = Math.max(0, Math.round(box.holeCount ?? 1));
  if (!holes) return 0;
  const holeRadius = (box.holeDiameterMm ?? 70) / 2;
  const ribHalf = (box.ribWidthMm ?? 20) / 2;
  return layout.offsets.filter((offset) => Math.abs(offset) < holeRadius + ribHalf).length;
}

/** Ширина полосы струн: шаг между соседними × (n − 1). */
export function stringBandMm(count, spacingMm) {
  return Math.max(0, Math.round(count) - 1) * Math.max(0, spacingMm);
}

/** Относительный размер коробки: кубический корень объёма к эталонным 28 л. */
export function bodyScale(box) {
  const volumeLiters = (box.lengthMm * box.widthMm * box.heightMm) / 1e6;
  return clamp((Math.max(1, volumeLiters) / 28) ** (1 / 3), 0.72, 1.45);
}

/** Время затухания корпусного резонанса: T60 ∝ Q/f, f ∝ V^-0.5 → ∝ V^0.5. */
export function bodyTailSeconds(box) {
  return clamp(0.4 * bodyScale(box) ** 1.5, 0.24, 0.7);
}

/** Собственная частота полости с отверстием (Гельмгольц). */
export function getHelmholtz(box) {
  const length = Math.max(0.01, box.lengthMm / 1000);
  const width = Math.max(0.01, box.widthMm / 1000);
  const height = Math.max(0.01, box.heightMm / 1000);
  const volume = length * width * height;
  const holeCount = Math.max(0, Math.round(box.holeCount ?? 1));
  const holeDiameter = Math.max(0.005, (box.holeDiameterMm ?? 70) / 1000);
  const area = holeCount * Math.PI * holeDiameter ** 2 / 4;
  const equivalentRadius = Math.sqrt(area / Math.PI);
  const wall = Math.max(0.001, (box.wallMm ?? 15) / 1000);
  const effectiveLength = wall + 1.7 * equivalentRadius;
  const frequency = area > 0 && volume > 0
    ? SPEED_OF_SOUND / (2 * Math.PI) * Math.sqrt(area / (volume * effectiveLength))
    : 0;
  return {
    frequency,
    hasHole: area > 0,
    volumeLiters: volume * 1000,
    area,
    effectiveLength,
    holeCount,
    holeDiameterMm: holeDiameter * 1000,
  };
}

const HOLE_MIN_MM = 10;
const HOLE_MAX_MM = 200;

/**
 * Обратная задача Гельмгольца: диаметр отверстия под целевую частоту.
 * Количество отверстий фиксировано; частота монотонно растёт с диаметром,
 * поэтому корень ищется бисекцией в паспортных пределах 10–200 мм.
 */
export function solveHoleDiameter({ box, targetHz }) {
  const count = Math.round(box.holeCount ?? 1);
  const frequencyAt = (diameterMm) => getHelmholtz({
    ...box,
    holeCount: count,
    holeDiameterMm: diameterMm,
  }).frequency;
  const minFrequency = frequencyAt(HOLE_MIN_MM);
  const maxFrequency = frequencyAt(HOLE_MAX_MM);
  const target = Number(targetHz);
  const result = {
    count,
    targetHz: target,
    minDiameterMm: HOLE_MIN_MM,
    maxDiameterMm: HOLE_MAX_MM,
    minFrequency,
    maxFrequency,
  };
  if (count <= 0) return { ...result, feasible: false, reason: 'no-hole' };
  if (!(target > 0)) return { ...result, feasible: false, reason: 'invalid' };
  if (target < minFrequency) return { ...result, feasible: false, reason: 'low' };
  if (target > maxFrequency) return { ...result, feasible: false, reason: 'high' };

  let lo = HOLE_MIN_MM;
  let hi = HOLE_MAX_MM;
  for (let i = 0; i < 64; i += 1) {
    const mid = (lo + hi) / 2;
    if (frequencyAt(mid) < target) lo = mid;
    else hi = mid;
  }
  const diameterMm = (lo + hi) / 2;
  return { ...result, feasible: true, diameterMm, frequency: frequencyAt(diameterMm) };
}

/** Изгибная жёсткость пластины. */
export function plateRigidity(material, thicknessMm) {
  const plate = PLATE_MATERIALS[material] ?? PLATE_MATERIALS.plywood;
  const h = thicknessMm / 1000;
  const rigidity = plate.youngModulus * h ** 3 / (12 * (1 - plate.poisson ** 2));
  return { rigidity, surfaceDensity: plate.density * h, material: plate, thickness: h };
}

/**
 * Моды деки как ортотропной пластины: рёбра добавляют жёсткость
 * поперёк волокон (смазанная жёсткость E·I ребра на шаг).
 */
export function getPlateModes(box, plate, limit = 8) {
  const geometry = plateRigidity(plate.material, plate.thicknessMm);
  const edgeFactor = plate.edgeFactor ?? box.edgeFactor ?? 1.55;
  const a = Math.max(0.05, box.lengthMm / 1000);
  const b = Math.max(0.05, box.widthMm / 1000);
  const spacing = Math.max(0.04, (box.ribSpacingMm ?? 120) / 1000);
  const ribWidth = (box.ribWidthMm ?? 20) / 1000;
  const ribHeight = (box.ribHeightMm ?? 8) / 1000;
  const ribModulus = 10e9;
  const layout = ribPositions(box.widthMm, box.wallMm ?? 0, box.ribSpacingMm ?? 120);
  const crossing = ribsCrossHole(box);
  const innerLengthMm = Math.max(1, (box.lengthMm ?? 700) - 2 * (box.wallMm ?? 0));
  const lostFraction = crossing > 0
    ? Math.min(0.6, (box.holeDiameterMm ?? 70) / innerLengthMm) * crossing / Math.max(1, layout.count)
    : 0;
  const ribRigidity = ribModulus * (ribWidth * ribHeight ** 3 / 12) / spacing * (1 - lostFraction);

  const Dx = geometry.rigidity;
  const Dy = geometry.rigidity + ribRigidity;
  const H = Math.sqrt(Dx * Dy);

  const modes = [];
  for (let m = 1; m <= 4; m += 1) {
    for (let n = 1; n <= 4; n += 1) {
      const kx = m * Math.PI / a;
      const ky = n * Math.PI / b;
      const omegaSquared = (Dx * kx ** 4 + 2 * H * kx * kx * ky * ky + Dy * ky ** 4)
        / geometry.surfaceDensity;
      const frequency = edgeFactor * Math.sqrt(Math.max(0, omegaSquared)) / (2 * Math.PI);
      modes.push({ m, n, frequency, order: m + n - 1 });
    }
  }
  modes.sort((first, second) => first.frequency - second.frequency);
  return { modes: modes.slice(0, limit), rigidity: geometry.rigidity, ribRigidity, surfaceDensity: geometry.surfaceDensity };
}

/** Полный отчёт по корпусу: воздух, дека, предупреждения. */
export function getBodyReport(box, plate) {
  const helmholtz = getHelmholtz(box);
  const plateResult = getPlateModes(box, plate);
  const airModes = getAirModes(box, 900);
  const warnings = [];
  const lowest = plateResult.modes[0];
  if (lowest && lowest.frequency < 70) {
    warnings.push('Первая мода деки ниже 70 Гц: дека слишком податлива — добавьте рёбра или толщину.');
  }
  if (!helmholtz.hasHole) {
    warnings.push('Отверстия нет: корпус закрыт, резонанса Гельмгольца не будет — низ соберётся только декой.');
  } else if (lowest && Math.abs(helmholtz.frequency - lowest.frequency) < 8) {
    warnings.push('Воздух и дека настроены в унисон — узкая полоса усиления, часть нот «раздуется».');
  }
  return { helmholtz, plate: plateResult, airModes, warnings };
}

/** Нагрузка на деку и бридж. */
export function getTopLoad({
  totalTensionN,
  bridgeLengthMm,
  breakAngleDeg = 12,
  plate,
  box,
}) {
  const length = bridgeLengthMm / 1000;
  const angle = breakAngleDeg * Math.PI / 180;
  const downforce = 2 * totalTensionN * Math.sin(angle / 2);
  const perMeter = downforce / Math.max(0.02, length);
  const geometry = plateRigidity(plate.material, plate.thicknessMm);
  const spacing = Math.max(0.04, (box.ribSpacingMm ?? 120) / 1000);
  const h = plate.thicknessMm / 1000;
  const stressMPa = perMeter * spacing ** 2 / (2 * h ** 2) / 1e6;
  const deflectionMm = perMeter * spacing ** 4 / (384 * geometry.rigidity) * 1000;
  return {
    downforce,
    inPlane: totalTensionN,
    perMeter,
    stressMPa,
    deflectionMm,
    bridgeShearKPa: totalTensionN / Math.max(0.001, length * 0.03) / 1000,
  };
}

/** Шаг рёбер, при котором первая мода деки попадает в цель. */
export function solveRibSpacing({ box, plate, targetHz, loadPerMeter = 0 }) {
  let best = null;
  for (let spacing = 60; spacing <= 320; spacing += 5) {
    const candidateBox = { ...box, ribSpacingMm: spacing };
    if (loadPerMeter > 0) {
      const section = sizeRibs({
        spanMm: box.widthMm - 2 * (box.wallMm ?? 0),
        loadPerMeter,
        spacingMm: spacing,
      });
      candidateBox.ribWidthMm = section.widthMm;
      candidateBox.ribHeightMm = section.heightMm;
    }
    const { modes } = getPlateModes(candidateBox, plate, 1);
    const frequency = modes[0]?.frequency ?? 0;
    const error = Math.abs(frequency - targetHz);
    if (!best || error < best.error) {
      best = { spacingMm: spacing, frequency, error };
    }
  }
  return best;
}

/** Струны, чьи обертоны попадают в моды корпуса. */
export function findBodyClashes(calculations, bodyFrequencies, toleranceCents = 60) {
  const clashes = [];
  calculations.forEach((calculated, index) => {
    bodyFrequencies.forEach((mode) => {
      for (let harmonic = 1; harmonic <= 3; harmonic += 1) {
        const partial = calculated.frequency * harmonic * Math.sqrt(1 + calculated.inharmonicity * harmonic ** 2);
        const distance = Math.abs(centsBetween(partial, mode.frequency));
        if (distance <= toleranceCents) {
          clashes.push({ index, harmonic, mode: mode.label ?? 'мода', modeFrequency: mode.frequency, distanceCents: distance });
          return;
        }
      }
    });
  });
  return clashes;
}

/* ------------------------------------------------------------------ */
/* Прочее                                                              */
/* ------------------------------------------------------------------ */

/** Моды закрытого объёма — используются для импульса корпуса в аудио. */
export function getAirModes(resonator, maxFrequency = 4200) {
  const dimensions = [resonator.lengthMm, resonator.widthMm, resonator.heightMm]
    .map((value) => Math.max(1, value) / 1000);
  const modes = [];

  for (let nx = 0; nx <= 5; nx += 1) {
    for (let ny = 0; ny <= 5; ny += 1) {
      for (let nz = 0; nz <= 5; nz += 1) {
        if (nx === 0 && ny === 0 && nz === 0) continue;
        const frequency = SPEED_OF_SOUND / 2 * Math.hypot(
          nx / dimensions[0],
          ny / dimensions[1],
          nz / dimensions[2],
        );
        if (frequency <= maxFrequency) {
          modes.push({ nx, ny, nz, frequency, order: nx + ny + nz });
        }
      }
    }
  }

  return modes.sort((a, b) => a.frequency - b.frequency);
}

export function analyzeTuning(strings) {
  const analysis = {
    unisons: 0,
    octaves: 0,
    fifths: 0,
    semitones: 0,
    pitchClasses: new Set(),
  };

  const pitchOf = (string) => string.midi + (string.cents ?? 0) / 100;

  strings.forEach((string) => {
    analysis.pitchClasses.add(((Math.round((pitchOf(string) % 12) * 100) / 100) + 12) % 12);
  });

  const near = (interval, target, tolerance = 0.6) => {
    const distance = Math.abs(interval - target);
    return Math.min(distance, Math.abs(distance - 12)) < tolerance;
  };

  for (let i = 0; i < strings.length; i += 1) {
    for (let j = i + 1; j < strings.length; j += 1) {
      const difference = Math.abs(pitchOf(strings[i]) - pitchOf(strings[j]));
      if (difference < 0.05) {
        analysis.unisons += 1;
        continue;
      }
      const interval = ((difference % 12) + 12) % 12;
      if (near(interval, 0)) analysis.octaves += 1;
      if (near(interval, 7)) analysis.fifths += 1;
      if (near(interval, 1)) analysis.semitones += 1;
    }
  }

  return analysis;
}

export function formatTension(newtons) {
  return `${newtons.toFixed(1)} Н · ${(newtons / 9.80665).toFixed(2)} кгс`;
}

export function formatInharmonicity(value) {
  if (!Number.isFinite(value)) return '—';
  return value < 1e-4 ? value.toExponential(1) : value.toFixed(4);
}
