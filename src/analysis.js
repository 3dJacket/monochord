/**
 * Анализ созвучия: отношения, отклонения в центах, биения и шероховатость.
 * Считается по реальным партиалам с учётом ингармоничности каждой струны.
 */

const PARTIAL_COUNT = 12;
const MAX_DENOMINATOR = 32;
const BEAT_WINDOW_HZ = 30;

/** Партиалы струны с учётом жёсткости: f_n = n·f0·√(1 + B·n²). */
export function partials(frequency, inharmonicity = 0, count = PARTIAL_COUNT) {
  const list = [];
  for (let n = 1; n <= count; n += 1) {
    const stiffness = Math.max(0, Math.min(0.25, inharmonicity));
    list.push({
      n,
      frequency: n * frequency * Math.sqrt(1 + stiffness * n * n),
      amplitude: 1 / n ** 1.15,
    });
  }
  return list;
}

/**
 * Ближайшая простая дробь к отношению (непрерывные дроби).
 * Возвращает p/q и отклонение в центах со знаком.
 */
export function approximateRatio(ratio, maxDenominator = MAX_DENOMINATOR) {
  let x = ratio;
  let p0 = 0;
  let q0 = 1;
  let p1 = 1;
  let q1 = 0;
  let best = { p: 1, q: 1, cents: 1200 * Math.log2(ratio) };

  for (let step = 0; step < 24; step += 1) {
    const whole = Math.floor(x);
    const p2 = whole * p1 + p0;
    const q2 = whole * q1 + q0;
    if (q2 > maxDenominator || q2 <= 0) break;
    p0 = p1;
    q0 = q1;
    p1 = p2;
    q1 = q2;
    const cents = 1200 * Math.log2(ratio / (p1 / q1));
    if (Math.abs(cents) < Math.abs(best.cents)) best = { p: p1, q: q1, cents };
    const fraction = x - whole;
    if (fraction < 1e-9) break;
    x = 1 / fraction;
  }

  return best;
}

/** Шероховатость пары по Пломпу–Левелту (модель Сетареса). */
export function roughness(frequencyA, inharmonicityA, frequencyB, inharmonicityB) {
  const first = partials(frequencyA, inharmonicityA);
  const second = partials(frequencyB, inharmonicityB);
  let sum = 0;
  let normalization = 0;

  for (const a of first) {
    for (const b of second) {
      const distance = Math.abs(a.frequency - b.frequency);
      const lowest = Math.min(a.frequency, b.frequency);
      const width = 0.24 / (0.0207 * lowest + 18.96);
      const weight = a.amplitude * b.amplitude;
      sum += weight * (Math.exp(-3.5 * width * distance) - Math.exp(-5.75 * width * distance));
      normalization += weight;
    }
  }

  return normalization > 0 ? sum / normalization : 0;
}

/** Сильнейшее совпадение партиалов: скорость биений, Гц. */
export function beatRate(frequencyA, inharmonicityA, frequencyB, inharmonicityB) {
  const first = partials(frequencyA, inharmonicityA);
  const second = partials(frequencyB, inharmonicityB);
  let best = null;

  for (const a of first) {
    for (const b of second) {
      const delta = Math.abs(a.frequency - b.frequency);
      if (delta > BEAT_WINDOW_HZ) continue;
      const weight = a.amplitude * b.amplitude;
      if (!best || weight > best.weight) {
        best = { hz: delta, weight, partials: [a.n, b.n] };
      }
    }
  }

  return best ? { hz: best.hz, partials: best.partials } : null;
}

/** Полный отчёт по паре струн. */
export function intervalReport(indexA, indexB, calculations) {
  const a = calculations[indexA];
  const b = calculations[indexB];
  const low = a.frequency <= b.frequency ? indexA : indexB;
  const high = low === indexA ? indexB : indexA;
  const fLow = calculations[low].frequency;
  const fHigh = calculations[high].frequency;
  const ratio = fHigh / fLow;
  const octaves = Math.floor(Math.log2(ratio));
  const reduced = ratio / 2 ** octaves;
  const approx = approximateRatio(reduced);

  return {
    low,
    high,
    octaves,
    ratio: `${approx.p}/${approx.q}`,
    numerator: approx.p,
    denominator: approx.q,
    deviationCents: approx.cents,
    intervalCents: 1200 * Math.log2(ratio),
    beat: beatRate(calculations[low].frequency, calculations[low].inharmonicity,
      calculations[high].frequency, calculations[high].inharmonicity),
    roughness: roughness(calculations[low].frequency, calculations[low].inharmonicity,
      calculations[high].frequency, calculations[high].inharmonicity),
  };
}

/** Самые чистые интервалы набора: без тривиальных октав, по одному на отношение. */
export function bestIntervals(calculations, limit = 6) {
  const reports = [];
  for (let i = 0; i < calculations.length; i += 1) {
    for (let j = i + 1; j < calculations.length; j += 1) {
      const report = intervalReport(i, j, calculations);
      // Простые отношения важнее экзотики: 40/27 не должен обгонять 3/2.
      const complexity = 2.2 * Math.log2(report.numerator * report.denominator);
      reports.push({
        ...report,
        score: report.roughness * 1000 + Math.abs(report.deviationCents) * 0.6 + complexity,
      });
    }
  }
  reports.sort((first, second) => first.score - second.score);

  const unique = [];
  const seen = new Set();
  for (const report of reports) {
    if (report.ratio === '1/1' || report.ratio === '2/1') continue;
    if (Math.max(report.numerator, report.denominator) > 16) continue;
    if (seen.has(report.ratio)) continue;
    seen.add(report.ratio);
    unique.push(report);
    if (unique.length >= limit) break;
  }
  return unique;
}

const TRIADS = [
  { name: 'мажор', intervals: [0, 4, 7] },
  { name: 'минор', intervals: [0, 3, 7] },
];

/** Рейтинг мажорных и минорных трезвучий, которые можно собрать из струн. */
export function rankTriads(strings, calculations, options = {}) {
  const { toleranceCents = 30, bodyModes = [], bodyPenalty = 12 } = options;
  const classes = calculations.map((calculation) => {
    const midi = 69 + 12 * Math.log2(calculation.frequency / 440);
    return ((midi % 12) + 12) % 12;
  });

  const results = [];

  for (let root = 0; root < 12; root += 1) {
    TRIADS.forEach((triad) => {
      const members = triad.intervals.map((interval) => {
        const target = (root + interval) % 12;
        let best = null;
        classes.forEach((value, index) => {
          let distance = Math.abs(value - target);
          distance = Math.min(distance, 12 - distance);
          const cents = distance * 100;
          if (cents <= toleranceCents && (!best || cents < best.cents)) {
            best = { index, cents };
          }
        });
        return best;
      });

      if (members.some((member) => !member)) return;
      const indices = members.map((member) => member.index);

      let worstDeviation = 0;
      let totalDeviation = 0;
      let totalRoughness = 0;
      let pairs = 0;
      for (let a = 0; a < indices.length; a += 1) {
        for (let b = a + 1; b < indices.length; b += 1) {
          const report = intervalReport(indices[a], indices[b], calculations);
          totalDeviation += Math.abs(report.deviationCents);
          worstDeviation = Math.max(worstDeviation, Math.abs(report.deviationCents));
          totalRoughness += report.roughness;
          pairs += 1;
        }
      }

      const roughnessMean = totalRoughness / Math.max(1, pairs);

      // Штраф за попадание струн в резонансы корпуса: такая нота «раздувается».
      const clash = indices.filter((index) => bodyModes.some(
        (mode) => Math.abs(1200 * Math.log2(calculations[index].frequency / mode.frequency)) < 45,
      )).length;

      results.push({
        root,
        type: triad.name,
        indices,
        roughness: roughnessMean,
        meanDeviation: totalDeviation / Math.max(1, pairs),
        worstDeviation,
        clash,
        score: roughnessMean * 1000 + worstDeviation * 0.7 + clash * bodyPenalty,
      });
    });
  }

  results.sort((first, second) => first.score - second.score);
  return results;
}

const JUST_RATIOS = [
  [1, 1], [16, 15], [9, 8], [6, 5], [5, 4], [4, 3], [45, 32], [3, 2],
  [8, 5], [5, 3], [9, 5], [15, 8], [2, 1], [9, 4], [5, 2], [3, 1], [4, 1],
];

/**
 * Сдвиги в центах, приводящие набор к чистым отношениям от выбранной тоники.
 * Возвращает изменения, не превышающие maxShift.
 */
export function retuneToJust(strings, calculations, rootIndex, maxShift = 22) {
  const rootFrequency = calculations[rootIndex].frequency;
  return strings.map((string, index) => {
    if (index === rootIndex) return { index, shiftCents: 0, ratio: '1/1' };
    const ratio = calculations[index].frequency / rootFrequency;
    const octaves = Math.floor(Math.log2(ratio));
    const reduced = ratio / 2 ** octaves;

    let best = null;
    JUST_RATIOS.forEach(([p, q]) => {
      const target = p / q;
      const cents = 1200 * Math.log2(reduced / target);
      if (!best || Math.abs(cents) < Math.abs(best.cents)) {
        best = { cents, label: `${p}/${q}` };
      }
    });

    const shift = Math.max(-maxShift, Math.min(maxShift, -best.cents));
    return { index, shiftCents: shift, ratio: best.label };
  });
}
