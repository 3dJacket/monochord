import './styles.css';
import { MonochordAudio } from './audio.js';
import {
  MATERIALS,
  NOTE_NAMES,
  PLATE_MATERIALS,
  analyzeTuning,
  applyPlan,
  bodyTailSeconds,
  breakAngleFromPeg,
  calculateString,
  clamp,
  findBodyClashes,
  formatInharmonicity,
  formatTension,
  getBodyReport,
  getFeasibility,
  getPlateModes,
  getTopLoad,
  midiToNote,
  noteLabel,
  noteNameWithoutOctave,
  planInstrument,
  planString,
  ribPositions,
  ribsCrossHole,
  solveHoleDiameter,
  solveRibSpacing,
  sizeRibs,
  stringBandMm,
} from './physics.js';
import { PRESETS, SCALES, generateTuning, makeStrings, stringsToCsv, unisonNotes } from './tuning.js';
import { bestIntervals, intervalReport, rankTriads, retuneToJust } from './analysis.js';
import { StringField } from './string-field.js';
import { FeasibilityMap } from './feasibility-map.js';
import { BodyView, bodyViewNaturalHeight } from './body-view.js';

const STORAGE_KEY = 'monochord-lab-v2';
const $ = (id) => document.getElementById(id);
const audio = new MonochordAudio();
let selectedString = 0;
let calculations = [];
let bodyReport = null;
let bodyModeLines = [];
let toastTimer;
let resonatorTimer;
let glissandoTimers = [];

function defaultState() {
  const preset = PRESETS.just15;
  const count = 40;
  const strings = makeStrings(generateTuning({ ...preset, count }), 0.35);
  const state = {
    strings,
    scaleLengthMm: 700,
    a4: 440,
    material: 'steel',
    wrapMaterial: 'bronze',
    volume: 0.7,
    hoverPlay: true,
    tensionColors: false,
    collapsedSections: [],
    inharmonicityTarget: 1e-4,
    unisonSpread: 2.5,
    woundStrings: true,
    sympathy: 0.3,
    stringCount: count,
    tuningName: preset.name,
    builder: { root: preset.root, scale: preset.scale, octaves: preset.octaves },
    resonator: {
      lengthMm: 740,
      widthMm: 420,
      heightMm: 90,
      holeDiameterMm: 70,
      holeCount: 1,
      wallMm: 15,
      plateMaterial: 'plywood',
      plateThicknessMm: 3,
      ribSpacingMm: 120,
      ribWidthMm: 20,
      ribHeightMm: 8,
      edgeFactor: 1.55,
      bridgeLengthMm: 380,
      breakAngleDeg: 12,
      tailPinMm: 56,
      stringSpacingMm: 9.5,
      stringHeightMm: 12,
      pegHeightMm: 0,
      mix: 0.35,
      enabled: true,
    },
  };
  const plans = planInstrument(strings, state);
  state.strings = strings.map((string, index) => applyPlan(string, plans[index]));
  return state;
}

function finiteNumber(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? clamp(number, min, max) : fallback;
}

/** Согласование слова «струна» с числом. */
function pluralStrings(count, oneForm = 'струна') {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return oneForm;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'струны';
  return 'струн';
}

function normalizeState(candidate) {
  const fallback = defaultState();
  if (!candidate || typeof candidate !== 'object') return fallback;
  const sourceStrings = Array.isArray(candidate.strings) ? candidate.strings : [];
  const sourceBody = candidate.resonator ?? {};
  const sourceBuilder = candidate.builder ?? {};
  const count = Math.round(finiteNumber(candidate.stringCount, 40, 1, 40));

  return {
    stringCount: count,
    strings: Array.from({ length: count }, (_, index) => {
      const source = sourceStrings[index]
        ?? fallback.strings[Math.min(index, fallback.strings.length - 1)];
      const legacyDiameter = source.diameterMm ?? source.coreMm ?? 0.3;
      const kind = source.kind === 'wound' ? 'wound' : 'plain';
      const coreMm = finiteNumber(source.coreMm ?? legacyDiameter, 0.3, 0.05, 2);
      const wrapMm = kind === 'wound' ? finiteNumber(source.wrapMm ?? 0.1, 0.1, 0, 1.5) : 0;
      return {
        midi: Math.round(finiteNumber(source.midi, 36, 12, 108)),
        cents: finiteNumber(source.cents, 0, -100, 100),
        kind,
        coreMm,
        wrapMm,
        diameterMm: kind === 'wound' ? coreMm + 2 * wrapMm : coreMm,
      };
    }),
    scaleLengthMm: finiteNumber(candidate.scaleLengthMm, 700, 200, 2000),
    a4: finiteNumber(candidate.a4, 440, 415, 466),
    material: MATERIALS[candidate.material] ? candidate.material : 'steel',
    wrapMaterial: MATERIALS[candidate.wrapMaterial] ? candidate.wrapMaterial : 'bronze',
    volume: finiteNumber(candidate.volume, 0.7, 0, 1),
    hoverPlay: candidate.hoverPlay !== false,
    tensionColors: candidate.tensionColors === true,
    collapsedSections: Array.isArray(candidate.collapsedSections)
      ? [...new Set(candidate.collapsedSections.filter((id) => id === 'tuning' || id === 'selected'))]
      : [],
    inharmonicityTarget: [5e-5, 1e-4, 2e-4, 5e-4].includes(candidate.inharmonicityTarget)
      ? candidate.inharmonicityTarget
      : 1e-4,
    unisonSpread: finiteNumber(candidate.unisonSpread, 2.5, 0, 20),
    woundStrings: candidate.woundStrings !== false,
    sympathy: finiteNumber(candidate.sympathy, 0.3, 0, 1),
    tuningName: typeof candidate.tuningName === 'string' ? candidate.tuningName.slice(0, 80) : 'Собственный строй',
    builder: {
      root: Math.round(finiteNumber(sourceBuilder.root, 36, 24, 59)),
      scale: SCALES[sourceBuilder.scale] ? sourceBuilder.scale : 'just15',
      octaves: Math.round(finiteNumber(sourceBuilder.octaves, 2, 1, 4)),
    },
    resonator: {
      lengthMm: finiteNumber(sourceBody.lengthMm, 740, 100, 2500),
      widthMm: finiteNumber(sourceBody.widthMm, 420, 80, 1200),
      heightMm: finiteNumber(sourceBody.heightMm, 90, 30, 600),
      holeDiameterMm: finiteNumber(sourceBody.holeDiameterMm, 70, 10, 200),
      holeCount: Math.round(finiteNumber(sourceBody.holeCount, 1, 0, 6)),
      wallMm: finiteNumber(sourceBody.wallMm, 15, 4, 40),
      plateMaterial: PLATE_MATERIALS[sourceBody.plateMaterial] ? sourceBody.plateMaterial : 'plywood',
      plateThicknessMm: finiteNumber(sourceBody.plateThicknessMm, 3, 1, 12),
      ribSpacingMm: finiteNumber(sourceBody.ribSpacingMm, 120, 40, 400),
      ribWidthMm: finiteNumber(sourceBody.ribWidthMm, 20, 6, 60),
      ribHeightMm: finiteNumber(sourceBody.ribHeightMm, 8, 3, 40),
      edgeFactor: finiteNumber(sourceBody.edgeFactor, 1.55, 0.6, 4),
      bridgeLengthMm: finiteNumber(sourceBody.bridgeLengthMm, 360, 60, 900),
      breakAngleDeg: finiteNumber(sourceBody.breakAngleDeg, 12, 2, 45),
      tailPinMm: finiteNumber(sourceBody.tailPinMm, 56, 5, 200),
      stringSpacingMm: finiteNumber(sourceBody.stringSpacingMm, 12, 4, 40),
      stringHeightMm: finiteNumber(sourceBody.stringHeightMm, 12, 2, 60),
      pegHeightMm: finiteNumber(sourceBody.pegHeightMm, 0, -20, 30),
      mix: finiteNumber(sourceBody.mix, 0.35, 0, 1),
      enabled: sourceBody.enabled !== false,
    },
  };
}

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? normalizeState(JSON.parse(saved)) : defaultState();
  } catch {
    return defaultState();
  }
}

let state = loadState();

const field = new StringField($('stringCanvas'), {
  onSelect(index) {
    selectString(index);
  },
  onPluck(index, velocity, position) {
    playString(index, velocity, position);
  },
  onExcite(index, velocity, position) {
    audio.excite(index, velocity, position);
    markRinging(index);
  },
  onHoverLeave(index) {
    audio.releaseHover(index);
  },
});

const map = new FeasibilityMap($('feasibilityCanvas'), {
  onPickMensura(lengthMm) {
    state.scaleLengthMm = lengthMm;
    stopAll();
    refreshAll();
    showToast(`Мензура ${lengthMm} мм`);
  },
});

const bodyView = new BodyView($('bodyCanvas'), {
  onChange(patch) {
    Object.assign(state.resonator, patch);
    if (patch.lengthMm !== undefined) $('bodyLength').value = patch.lengthMm;
    if (patch.widthMm !== undefined) $('bodyWidth').value = patch.widthMm;
    if (patch.heightMm !== undefined) $('bodyHeight').value = patch.heightMm;
    if (patch.holeDiameterMm !== undefined) $('holeDiameter').value = patch.holeDiameterMm;
    if (patch.pegHeightMm !== undefined) $('pegHeight').value = patch.pegHeightMm;
    queueResonator();
  },
});

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // The instrument remains usable when storage is disabled.
  }
}

function showToast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 2800);
}

/** Внутренний буфер для копирования настроек струны. */
let stringClipboard = null;

function copyStringSettings() {
  const string = state.strings[selectedString];
  if (!string) return;
  stringClipboard = {
    midi: string.midi,
    cents: string.cents ?? 0,
    kind: string.kind,
    coreMm: string.coreMm,
    wrapMm: string.wrapMm,
  };
  const type = string.kind === 'wound' ? 'обвитая' : 'голая';
  showToast(`Скопировано: ${noteLabel(string)} · ${type} ${string.coreMm.toFixed(2)} мм.`);
}

function pasteStringSettings(gaugeOnly = false) {
  if (!stringClipboard) {
    showToast('Буфер пуст: сначала Ctrl+C на струне.');
    return;
  }
  const target = state.strings[selectedString];
  if (!target) return;

  const noteChanged = !gaugeOnly
    && (target.midi !== stringClipboard.midi || (target.cents ?? 0) !== stringClipboard.cents);

  target.kind = stringClipboard.kind;
  target.coreMm = stringClipboard.coreMm;
  target.wrapMm = stringClipboard.wrapMm;
  if (!gaugeOnly) {
    target.midi = stringClipboard.midi;
    target.cents = stringClipboard.cents;
  }
  target.diameterMm = target.kind === 'wound'
    ? target.coreMm + 2 * target.wrapMm
    : target.coreMm;

  if (noteChanged) commitStrings();
  else refreshAll();
  showToast(`Вставлено в струну ${selectedString + 1}${gaugeOnly ? ' (только калибр)' : ''}.`);
}

function audioSpecs() {
  return state.strings.map((string, index) => ({
    frequency: calculations[index].frequency,
    inharmonicity: calculations[index].inharmonicity,
    diameterMm: calculations[index].diameterMm,
    tension: calculations[index].tension,
    material: state.material,
    kind: string.kind,
    sustain: ({ steel: 5.4, bronze: 4.8, brass: 4.5, nylon: 3.1, gut: 2.8 })[state.material] ?? 5.4,
  }));
}

function syncStrings() {
  calculations = state.strings.map((string) => {
    const calculated = calculateString(string, state);
    string.diameterMm = calculated.diameterMm;
    return calculated;
  });
  audio.setStrings(audioSpecs());
}

function noteOptions(min = 24, max = 84) {
  return Array.from({ length: max - min + 1 }, (_, index) => {
    const midi = min + index;
    return `<option value="${midi}">${midiToNote(midi)}</option>`;
  }).join('');
}

function populateControls() {
  $('presetSelect').innerHTML = '<option value="custom">Свой строй</option>'
    + Object.entries(PRESETS).map(([id, preset]) => `<option value="${id}">${preset.name}</option>`).join('');
  $('rootSelect').innerHTML = noteOptions(24, 59);
  $('selectedNote').innerHTML = noteOptions(24, 96);
  $('scaleSelect').innerHTML = Object.entries(SCALES)
    .map(([id, scale]) => `<option value="${id}">${scale.name}</option>`).join('');
  $('materialSelect').innerHTML = Object.values(MATERIALS)
    .map((material) => `<option value="${material.id}">${material.name}</option>`).join('');
  $('wrapMaterialSelect').innerHTML = Object.values(MATERIALS)
    .filter((material) => ['bronze', 'brass', 'steel', 'nylon'].includes(material.id))
    .map((material) => `<option value="${material.id}">${material.name}</option>`).join('');
  $('plateMaterial').innerHTML = Object.values(PLATE_MATERIALS)
    .map((material) => `<option value="${material.id}">${material.name}</option>`).join('');
}

function refreshControls() {
  assign('stringCount', state.strings.length);
  $('applyTuningButton').textContent = `Разложить на ${state.strings.length} ${pluralStrings(state.strings.length, 'струну')}`;
  $('brandStrings').textContent = `${state.strings.length} ${pluralStrings(state.strings.length)}`;
  $('tableTitle').textContent = `${state.strings.length} ${pluralStrings(state.strings.length)} · расчёт для постройки`;
  assign('scaleLength', state.scaleLengthMm);
  assign('a4Frequency', state.a4);
  $('materialSelect').value = state.material;
  $('wrapMaterialSelect').value = state.wrapMaterial;
  const wound = state.woundStrings !== false;
  $('woundToggle').checked = wound;
  $('wrapMaterialSelect').disabled = !wound;
  $('stringKind').disabled = !wound;
  $('bTarget').value = String(state.inharmonicityTarget);
  $('masterVolume').value = state.volume;
  $('hoverPlay').checked = state.hoverPlay;
  $('tensionColors').checked = state.tensionColors;
  $('tensionLegend').hidden = !state.tensionColors;
  if (field) field.setColorMode(state.tensionColors);
  $('rootSelect').value = state.builder.root;
  $('scaleSelect').value = state.builder.scale;
  $('octavesSelect').value = state.builder.octaves;
  $('resonatorEnabled').checked = state.resonator.enabled;
  assign('bodyLength', state.resonator.lengthMm);
  assign('bodyWidth', state.resonator.widthMm);
  assign('bodyHeight', state.resonator.heightMm);
  assign('holeDiameter', state.resonator.holeDiameterMm);
  assign('holeCount', state.resonator.holeCount);
  const noHole = state.resonator.holeCount === 0;
  $('noHole').checked = noHole;
  $('holeDiameter').disabled = noHole;
  $('holeCount').disabled = noHole;
  $('holeTargetHz').disabled = noHole;
  $('solveHoleButton').disabled = noHole;
  assign('wallThickness', state.resonator.wallMm);
  $('plateMaterial').value = state.resonator.plateMaterial;
  assign('plateThickness', state.resonator.plateThicknessMm);
  assign('ribSpacing', state.resonator.ribSpacingMm);
  assign('bridgeLength', state.resonator.bridgeLengthMm);
  assign('tailPin', state.resonator.tailPinMm);
  assign('stringSpacing', state.resonator.stringSpacingMm);
  assign('stringHeight', state.resonator.stringHeightMm);
  assign('pegHeight', state.resonator.pegHeightMm);
  $('bodyMix').value = state.resonator.mix;
  $('bodyMixValue').value = `${Math.round(state.resonator.mix * 100)}%`;
  $('sympathy').value = state.sympathy;
  $('sympathyValue').value = `${Math.round(state.sympathy * 100)}%`;
  assign('unisonSpread', state.unisonSpread);
  assign('globalGauge', state.strings[selectedString]?.coreMm.toFixed(2) ?? '0.35');
}

function renderWarnings(container, messages, empty = null) {
  const items = messages.length
    ? messages.map((message) => `<p>${message}</p>`).join('')
    : (empty ? `<p class="ok">${empty}</p>` : '');
  container.innerHTML = items;
}

const B_TEXT = {
  clean: 'чисто',
  normal: 'норма',
  audible: 'слышно',
  bell: 'колокол',
};

/** Выбор струны во всех представлениях: панель, поле и таблица. */
function selectString(index) {
  const last = Math.max(0, state.strings.length - 1);
  const next = clamp(Math.round(index), 0, last);
  selectedString = next;
  refreshSelected();
  field.setSelected(next);
  if ($('tableDialog').open) renderTable();
}

function refreshSelected() {
  const string = state.strings[selectedString];
  const calculated = calculations[selectedString];
  if (!string || !calculated) return;
  $('selectedStringNumber').textContent = String(selectedString + 1).padStart(2, '0');
  $('prevStringButton').disabled = selectedString <= 0;
  $('nextStringButton').disabled = selectedString >= state.strings.length - 1;
  $('selectedNote').value = string.midi;
  assign('selectedCents', (string.cents ?? 0).toFixed(1));
  $('stringKind').value = string.kind;
  assign('selectedCore', string.coreMm.toFixed(2));
  assign('selectedWrap', string.wrapMm.toFixed(2));
  $('selectedWrap').disabled = state.woundStrings === false || string.kind !== 'wound';
  $('selectedFrequency').textContent = `${calculated.frequency.toFixed(2)} Гц`;
  $('selectedTension').textContent = formatTension(calculated.tension);
  $('selectedInharmonicity').textContent = `${formatInharmonicity(calculated.inharmonicity)} · ${B_TEXT[calculated.bLabel]}`;
  $('selectedTotal').textContent = `${calculated.diameterMm.toFixed(2)} мм`;
  $('loadPercent').textContent = `${Math.round(calculated.loadRatio * 100)}%`;
  $('loadBar').style.width = `${Math.min(100, calculated.loadRatio * 100)}%`;
  const colors = { normal: '#728c65', elevated: '#b18a42', high: '#bd7547', critical: '#b44e3d' };
  $('loadBar').style.background = colors[calculated.loadLabel];

  const advice = {
    normal: 'Умеренная нагрузка: менее 40 % ориентира прочности материала.',
    elevated: 'Повышенная нагрузка. Проверьте проволоку и запас прочности креплений.',
    high: 'Высокая нагрузка: увеличьте мензуру/понизьте тон или смените материал.',
    critical: 'Близко к пределу прочности. Для постройки этот вариант без проверки не использовать.',
  };
  $('loadAdvice').textContent = advice[calculated.loadLabel];
  $('loadAdvice').classList.toggle('warning', calculated.loadRatio >= 0.6);

  const warnings = [...calculated.warnings];
  if (string.kind === 'wound' && string.wrapMm > 0) {
    warnings.push(`Обвитая: сердечник ${string.coreMm.toFixed(2)} мм + ${string.wrapMm.toFixed(2)} мм обмотки с каждой стороны.`);
  }
  renderWarnings($('selectedWarnings'), warnings, 'Геометрия струны в допустимых пределах.');
  field.setSelected(selectedString);
}

function refreshBody() {
  const body = state.resonator;
  // Угол считаем из высоты струны, высоты колка и расстояния до него.
  body.breakAngleDeg = breakAngleFromPeg(body.stringHeightMm, body.tailPinMm, body.pegHeightMm);
  const plate = { material: body.plateMaterial, thicknessMm: body.plateThicknessMm };

  // Сечение рёбер считаем под нагрузку от струн, а не задаём вручную.
  const totalTension = calculations.reduce((sum, item) => sum + item.tension, 0);
  const angleRad = body.breakAngleDeg * Math.PI / 180;
  const downforce = 2 * totalTension * Math.sin(angleRad / 2);
  const perMeter = downforce / Math.max(0.02, body.bridgeLengthMm / 1000);
  const section = sizeRibs({
    spanMm: body.widthMm - 2 * body.wallMm,
    loadPerMeter: perMeter,
    spacingMm: body.ribSpacingMm,
  });
  body.ribWidthMm = section.widthMm;
  body.ribHeightMm = section.heightMm;
  if ($('ribSection')) {
    $('ribSection').textContent = `${section.widthMm} × ${section.heightMm}`;
    $('ribSectionHint').textContent = `b × h, мм · σ ${section.stressMPa.toFixed(1)} МПа`;
  }

  bodyReport = getBodyReport(body, plate);
  if ($('holeTargetHz')) {
    $('holeTargetHz').placeholder = bodyReport.helmholtz.hasHole
      ? `сейчас ${bodyReport.helmholtz.frequency.toFixed(0)} Гц`
      : 'Гц';
  }
  const load = getTopLoad({
    totalTensionN: totalTension,
    bridgeLengthMm: body.bridgeLengthMm,
    breakAngleDeg: body.breakAngleDeg,
    plate,
    box: body,
  });
  bodyModeLines = [];
  if (bodyReport.helmholtz.hasHole) {
    bodyModeLines.push({ frequency: bodyReport.helmholtz.frequency, label: 'Гельмгольц' });
  }
  bodyReport.plate.modes.slice(0, 2).forEach((mode, index) => {
    bodyModeLines.push({ frequency: mode.frequency, label: `дека ${index + 1}` });
  });

  const clashes = findBodyClashes(calculations, bodyModeLines);
  const clashStrings = [...new Set(clashes.map((clash) => clash.index + 1))];

  $('bodyVolume').textContent = `${bodyReport.helmholtz.volumeLiters.toFixed(1)} л`;
  $('bodyHelmholtz').textContent = bodyReport.helmholtz.hasHole
    ? `${bodyReport.helmholtz.frequency.toFixed(0)} Гц`
    : 'нет отверстия';
  $('bodyModes').textContent = bodyReport.plate.modes.slice(0, 3)
    .map((mode) => `${mode.frequency.toFixed(0)}`).join(' · ') + ' Гц';
  $('figVolume').textContent = `${bodyReport.helmholtz.volumeLiters.toFixed(1)} л`;
  $('figHelm').textContent = bodyReport.helmholtz.hasHole
    ? `${bodyReport.helmholtz.frequency.toFixed(0)} Гц`
    : 'нет';
  $('figPlate').textContent = `${bodyReport.plate.modes.slice(0, 2).map((mode) => mode.frequency.toFixed(0)).join(' / ')} Гц`;
  $('figTail').textContent = `${bodyTailSeconds(body).toFixed(2)} с`;
  const bandMm = stringBandMm(state.strings.length, body.stringSpacingMm);
  const innerWidthMm = body.widthMm - 2 * body.wallMm;
  $('figBand').textContent = `${bandMm.toFixed(0)} / ${innerWidthMm.toFixed(0)} мм`;

  const angle = body.breakAngleDeg;
  const tooSmall = angle < 6;
  const tooLarge = angle > 20;
  const far = angle < 3 || angle > 30;
  const angleInput = $('breakAngle');
  angleInput.value = `${angle.toFixed(1)}`;
  angleInput.classList.toggle('warn', !far && (tooSmall || tooLarge));
  angleInput.classList.toggle('bad', far);

  const peg = body.pegHeightMm;
  const pegText = Math.abs(peg) < 0.05 ? '0.0' : peg.toFixed(1).replace('-', '−');

  const hint = $('angleHint');
  const pegPhrase = Math.abs(peg) < 0.05 ? 'колок на уровне деки' : `колок ${pegText} мм ${peg > 0 ? 'над декой' : 'ниже деки'}`;
  if (far) {
    hint.textContent = `Перегиб ${angle.toFixed(1)}° — ${tooSmall ? 'струна почти не прижимает деку' : 'перегруз деки и бриджа'}, ${pegPhrase}.`;
  } else if (tooSmall || tooLarge) {
    hint.textContent = `Перегиб ${angle.toFixed(1)}° вне нормы 6–20°, ${pegPhrase}.`;
  } else {
    hint.textContent = `Перегиб ${angle.toFixed(1)}° в норме, ${pegPhrase}.`;
  }
  hint.classList.toggle('warning', tooSmall || tooLarge);
  bodyView.setData({
    box: body,
    plate: { thicknessMm: body.plateThicknessMm },
    report: bodyReport,
    stringCount: state.strings.length,
  });
  $('bodyClashes').textContent = clashStrings.length
    ? `№ ${clashStrings.slice(0, 6).join(', ')}${clashStrings.length > 6 ? '…' : ''}`
    : 'нет совпадений';
  $('bodyLoad').textContent = `${load.downforce.toFixed(0)} Н · прогиб ${load.deflectionMm.toFixed(2)} мм`;
  $('bodyMixValue').value = `${Math.round(body.mix * 100)}%`;

  const warnings = [...bodyReport.warnings];
  if (clashStrings.length) {
    warnings.push(`Струны ${clashStrings.slice(0, 5).join(', ')} попадают в резонанс корпуса (${bodyModeLines.map((line) => `${line.label} ${line.frequency.toFixed(0)}`).join(', ')} Гц) — эти ноты будут раздуваться или гудеть.`);
  }
  if (load.deflectionMm > 0.6) {
    warnings.push(`Прогиб деки ${load.deflectionMm.toFixed(2)} мм при шаге рёбер ${body.ribSpacingMm} мм — строй будет уходить при игре.`);
  }
  if (bandMm > innerWidthMm) {
    warnings.push(`Полоса струн ${bandMm.toFixed(0)} мм при шаге ${body.stringSpacingMm} мм не влезает на деку (${innerWidthMm.toFixed(0)} мм): уменьшите шаг или увеличьте ширину на ${(bandMm - innerWidthMm).toFixed(0)} мм.`);
  }
  if (body.bridgeLengthMm < bandMm) {
    warnings.push(`Бридж ${body.bridgeLengthMm} мм короче полосы струн ${bandMm.toFixed(0)} мм — крайние струны лягут мимо бриджа.`);
  }
  if (body.stringHeightMm > body.heightMm * 0.5) {
    warnings.push(`Высота струн ${body.stringHeightMm} мм велика для корпуса ${body.heightMm} мм — рука будет проваливаться под струны.`);
  }
  if (tooSmall || tooLarge) {
    warnings.push(`Перегиб ${angle.toFixed(1)}° вне рабочего диапазона 6–20°: ${tooSmall ? 'струна слабо прижимает деку, звук будет тише и может дребезжать' : 'дека и бридж перегружены, строй будет уходить'}. Двигайте колки: сейчас ${body.tailPinMm} мм от бриджа.`);
  }
  const availablePin = (body.lengthMm - 2 * body.wallMm) * 0.14;
  if (body.tailPinMm > availablePin) {
    warnings.push(`Колки на ${body.tailPinMm} мм не помещаются за бриджем (осталось ~${availablePin.toFixed(0)} мм) — сдвиньте бридж ближе к порожку.`);
  }
  const crossingRibs = ribsCrossHole(body);
  if (crossingRibs > 0) {
    warnings.push(`Через отверстие проходит рёбер: ${crossingRibs}. В схеме они обрезаны, в расчёте жёсткость деки снижена — сдвиньте шаг рёбер, чтобы отверстие встало между ними.`);
  }
  renderWarnings($('bodyWarnings'), warnings, 'Корпус и дека в пределах разумного.');
}

function refreshAnalysis() {
  const analysis = analyzeTuning(state.strings);
  const names = [...analysis.pitchClasses]
    .sort((a, b) => a - b)
    .map((position) => NOTE_NAMES[Math.floor(position) % 12]);
  const unique = [...new Set(names)];
  $('pitchClasses').innerHTML = unique.map((name) => `<span>${name}</span>`).join('');
  $('intervalStats').innerHTML = [
    [analysis.unisons, 'унисоны'],
    [analysis.octaves, 'октавы'],
    [analysis.fifths, 'квинты'],
    [analysis.semitones, 'секунды'],
  ].map(([value, label]) => `<div><strong>${value}</strong><span>${label}</span></div>`).join('');

  let advice = 'Секунды дают напряжение в быстром глиссандо; октавы и квинты поддерживают общий резонанс.';
  if (analysis.pitchClasses.size === 1) advice = 'Все струны образуют унисон: сильный общий тон, небольшие различия тембра и фазы.';
  else if (analysis.semitones === 0) advice = 'В наборе нет малых секунд: глиссандо будет звучать открыто, без резких полутоновых трений.';
  else if (analysis.unisons > 50) advice = 'Повторы нот создают широкий хоровой унисон; октавы добавляют глубину без смены лада.';
  $('tuningAdvice').textContent = advice;
}

function refreshSummary() {
  const total = calculations.reduce((sum, item) => sum + item.tension, 0);
  const highLoad = calculations.filter((item) => item.loadRatio >= 0.6).length;
  $('totalTension').textContent = `${total.toFixed(0)} Н`;
  $('totalMass').textContent = `${(total / 9.80665).toFixed(1)} кгс суммарной нагрузки`;
  $('highLoadCount').textContent = `${highLoad} / ${state.strings.length}`;
  $('highLoadCount').classList.toggle('warning', highLoad > 0);
  const midis = state.strings.map((string) => string.midi + (string.cents ?? 0) / 100);
  $('rangeLabel').textContent = `${midiToNote(Math.min(...midis))} — ${midiToNote(Math.max(...midis))}`;
  $('tuningTitle').textContent = state.tuningName;
  const tuned = state.strings.some((string) => Math.abs(string.cents ?? 0) > 0.05);
  $('tuningSystem').textContent = tuned
    ? `${SCALES[state.builder.scale]?.name ?? 'свой строй'} · отклонения в центах`
    : 'равномерная темперация';
}

function refreshMap() {
  map.setData({
    mensuraMm: state.scaleLengthMm,
    materialId: state.material,
    maxLoadRatio: 0.5,
    maxInharmonicity: state.inharmonicityTarget,
    calculations,
    bodyLines: state.resonator.enabled ? bodyModeLines : [],
  });
}

function formatCents(value) {
  if (Math.abs(value) < 0.05) return '0.0¢';
  return `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(1)}¢`;
}

/** Недавно сыгранные струны — для живого индикатора биений. */
const ringing = new Map();
const RING_MS = 4000;
// Не даём быстрому проносу собирать облако симпатических обертонов:
// не чаще одного «отклика» на 80 мс.
const SYMPATHY_MIN_GAP_MS = 80;
let lastSympatheticAt = 0;
function markRinging(index) {
  ringing.set(index, performance.now());
}

function updateLiveBeat() {
  const now = performance.now();
  [...ringing.entries()].forEach(([index, time]) => {
    if (now - time > RING_MS) ringing.delete(index);
  });

  if (ringing.size < 2 || !calculations.length) {
    $('liveBeat').innerHTML = ringing.size === 1
      ? '<i style="--beat: 2s; opacity:.25"></i><span>звучит одна струна — сыграйте вторую, чтобы услышать биения</span>'
      : '<i style="--beat: 3s; opacity:.18"></i><span>биения появятся при двух звучащих струнах</span>';
    return;
  }

  const recent = [...ringing.entries()].sort((first, second) => second[1] - first[1]).slice(0, 2);
  const [a, b] = recent.map(([index]) => index);
  const report = intervalReport(a, b, calculations);
  const beat = report.beat;

  if (!beat) {
    $('liveBeat').innerHTML = `<i style="--beat: 2s; opacity:.25"></i><span>${a + 1} + ${b + 1}: <b>${report.ratio}</b> · биений нет</span>`;
    return;
  }

  const period = clamp(1 / Math.max(0.08, beat.hz), 0.08, 2.5);
  const quality = beat.hz < 0.5 ? 'в ноль' : beat.hz < 2 ? 'медленно' : beat.hz < 6 ? 'заметно' : 'грубо';
  $('liveBeat').innerHTML = `<i style="--beat:${period.toFixed(3)}s"></i><span>${a + 1} + ${b + 1}: <b>${report.ratio}</b> · биения <b>${beat.hz.toFixed(2)} Гц</b> · ${quality}</span>`;
}

function refreshConsonance() {
  $('tuneStatus').textContent = '«чисто» подтягивает струны к чистым отношениям от тоники трезвучия, не более ±22 цента.';
  const intervals = bestIntervals(calculations, 5);
  $('intervalList').innerHTML = intervals.map((report) => {
    const lowString = state.strings[report.low];
    const highString = state.strings[report.high];
    const low = `${String(report.low + 1).padStart(2, '0')} ${midiToNote(lowString.midi + (lowString.cents ?? 0) / 100)}`;
    const high = `${String(report.high + 1).padStart(2, '0')} ${midiToNote(highString.midi + (highString.cents ?? 0) / 100)}`;
    const beat = report.beat ? `${report.beat.hz.toFixed(2)} Гц` : '—';
    const cents = formatCents(report.deviationCents);
    return `<li>
      <span><b>${report.ratio}</b> <em>${low} — ${high}</em></span>
      <span class="${Math.abs(report.deviationCents) < 2 ? 'pure' : ''}">${cents} · ${beat}</span>
    </li>`;
  }).join('') || '<li><em>Все струны в одной ноте — интервалов нет, слушайте биения.</em></li>';

  const keys = rankTriads(state.strings, calculations, { bodyModes: bodyModeLines }).slice(0, 5);
  $('keyList').innerHTML = keys.map((key) => `<li>
      <span><b>${NOTE_NAMES[key.root]} ${key.type}</b> <em>${(key.roughness * 1000).toFixed(1)} · ${key.worstDeviation.toFixed(1)}¢${key.clash ? ` · ${key.clash} в моде` : ''}</em></span>
      <button type="button" data-tune="${key.indices[0]}">чисто</button>
    </li>`).join('') || '<li><em>В наборе нет полных трезвучий.</em></li>';
}

function applyJustTuning(rootIndex) {
  const shifts = retuneToJust(state.strings, calculations, rootIndex, 22);
  let changed = 0;
  shifts.forEach(({ index, shiftCents }) => {
    if (Math.abs(shiftCents) < 0.2) return;
    const current = state.strings[index].cents ?? 0;
    const next = clamp(current + shiftCents, -100, 100);
    if (Math.abs(next - current) > 0.01) changed += 1;
    state.strings[index].cents = Number(next.toFixed(2));
  });
  state.tuningName = `Чистый строй · ${midiToNote(state.strings[rootIndex].midi)}`;
  $('presetSelect').value = 'custom';
  refreshAll();
  showToast(changed
    ? `Подтянуто ${changed} струн к чистым отношениям.`
    : 'Строй уже близок к чистым отношениям.');
}

/** Свёрнутые разделы 01 и 02: состояние в localStorage, шеврон в шапке. */
function applyCollapsedSections() {
  const collapsed = new Set(state.collapsedSections ?? []);
  document.querySelectorAll('[data-collapse]').forEach((button) => {
    const id = button.dataset.collapse;
    const section = button.closest('.control-section');
    if (!section) return;
    const isCollapsed = collapsed.has(id);
    section.classList.toggle('is-collapsed', isCollapsed);
    button.setAttribute('aria-expanded', String(!isCollapsed));
    button.title = isCollapsed ? 'Развернуть раздел' : 'Свернуть раздел';
    button.setAttribute('aria-label', `${isCollapsed ? 'Развернуть' : 'Свернуть'} раздел ${id === 'tuning' ? '01' : '02'}`);
  });
}

function toggleSection(id) {
  const set = new Set(state.collapsedSections ?? []);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  state.collapsedSections = [...set];
  applyCollapsedSections();
  saveState();
  // Секция 03 смещается, а схема корпуса привязана к её верхнему краю.
  requestAnimationFrame(alignSchemePanel);
  setTimeout(alignSchemePanel, 60);
}

function alignSchemePanel() {
  const scheme = document.querySelector('.scheme-panel');
  const section = $('bodySection');
  const workspace = document.querySelector('.workspace');
  const instrument = document.querySelector('.instrument-panel');
  const controls = document.querySelector('.controls-panel');
  if (!scheme || !section || !workspace || !instrument) return;
  // Во время перетаскивания не меняем размер панели — иначе канвас уезжает из-под курсора.
  if (bodyView.drag) return;
  if (window.innerWidth <= 900) {
    scheme.style.top = '';
    scheme.style.height = '';
    workspace.style.minHeight = '';
    return;
  }
  const workspaceRect = workspace.getBoundingClientRect();
  const sectionRect = section.getBoundingClientRect();
  const instrumentRect = instrument.getBoundingClientRect();
  const controlsRect = controls ? controls.getBoundingClientRect() : instrumentRect;

  const targetTop = sectionRect.top - workspaceRect.top;
  // Если 01/02 свёрнуты, раздел 03 поднимается выше игрового поля. Схема
  // не должна наезжать на инструмент — ставим её сразу под ним.
  const minimumTop = instrumentRect.bottom - workspaceRect.top + 20;
  const top = Math.max(targetTop, minimumTop);
  const aligned = targetTop >= minimumTop;

  // Высота под чертёж: план во всю ширину плюс разрез под ним.
  const canvasWidth = Math.max(120, scheme.getBoundingClientRect().width - 2);
  const headH = scheme.querySelector('.scheme-head')?.offsetHeight ?? 0;
  const figuresH = scheme.querySelector('.body-figures')?.offsetHeight ?? 0;
  const natural = bodyViewNaturalHeight(state.resonator, canvasWidth) + headH + figuresH + 2;
  // В развёрнутом виде держим панель одного роста с секцией 03, если та выше.
  const height = Math.max(460, natural, aligned ? sectionRect.height : 0);

  scheme.style.top = `${Math.round(top)}px`;
  scheme.style.height = `${Math.round(height)}px`;

  // Абсолютная схема не увеличивает рабочую область: при свёрнутых
  // разделах ей может понадобиться место, которого нет у правой колонки.
  const contentBottom = Math.max(instrumentRect.bottom, controlsRect.bottom) - workspaceRect.top;
  const needed = top + height + 24;
  workspace.style.minHeight = needed > contentBottom + 1 ? `${Math.ceil(needed)}px` : '';
}

function refreshAll({ renderOpenTable = true } = {}) {
  selectedString = Math.min(Math.max(0, selectedString), Math.max(0, state.strings.length - 1));
  syncStrings();
  refreshControls();
  refreshSelected();
  refreshBody();
  refreshAnalysis();
  refreshConsonance();
  refreshSummary();
  refreshMap();
  field.setState(state, calculations);
  applyCollapsedSections();
  if (renderOpenTable && $('tableDialog').open) renderTable();
  saveState();
  alignSchemePanel();
}

function commitStrings() {
  state.tuningName = 'Собственный строй';
  $('presetSelect').value = 'custom';
  refreshAll();
}

function queueResonator() {
  clearTimeout(resonatorTimer);
  resonatorTimer = setTimeout(() => audio.updateResonator(state.resonator), 120);
  refreshBody();
  refreshMap();
  saveState();
  // Размер чертежа зависит от ширины коробки — пересобираем панель.
  alignSchemePanel();
}

async function enableAudio() {
  if (!audio.ready) {
    $('audioButton').disabled = true;
    $('audioButtonLabel').textContent = 'Запуск…';
  }
  try {
    await audio.start();
    audio.setStrings(audioSpecs());
    audio.setVolume(state.volume);
    audio.updateResonator(state.resonator);
    field.setAudioReady(true);
    $('audioButton').classList.add('is-ready');
    $('audioButtonLabel').textContent = 'Звук включён';
    $('audioButton').title = 'Модальный синтез · пререндеренные буферы';
    return true;
  } catch (error) {
    $('audioButtonLabel').textContent = 'Повторить запуск';
    showToast(error.message || 'Не удалось запустить звук. Проверьте поддержку Web Audio.');
    return false;
  } finally {
    $('audioButton').disabled = false;
  }
}

/** Струны, которые отзовутся на щипок через общий бридж. */
function sympatheticTargets(index) {
  if ((state.sympathy ?? 0) <= 0.01) return [];
  const source = calculations[index];
  if (!source) return [];
  const found = [];

  calculations.forEach((calculation, other) => {
    if (other === index) return;
    let weight = 0;
    for (let harmonic = 2; harmonic <= 8; harmonic += 1) {
      const partial = source.frequency * harmonic * Math.sqrt(1 + source.inharmonicity * harmonic ** 2);
      const cents = Math.abs(1200 * Math.log2(partial / calculation.frequency));
      if (cents < 35) weight = Math.max(weight, 1 / harmonic);
    }
    if (weight > 0) found.push({ other, weight });
  });

  found.sort((first, second) => second.weight - first.weight);
  return found.slice(0, 3);
}

function ringSympathetic(index, velocity) {
  const now = performance.now();
  if (now - lastSympatheticAt < SYMPATHY_MIN_GAP_MS) return;
  lastSympatheticAt = now;
  const targets = sympatheticTargets(index);
  targets.forEach(({ other, weight }, order) => {
    const timer = setTimeout(() => {
      const last = ringing.get(other);
      if (last && performance.now() - last < 900) return;
      const level = clamp(velocity * weight * state.sympathy * 0.55, 0.02, 0.3);
      audio.pluck(other, level, 0.34, { sympathetic: true });
      field.animatePluck(other, level * 0.5);
    }, 10 + order * 7);
    glissandoTimers.push(timer);
  });
}

async function playString(index, velocity = 0.72, position = 0.32) {
  if (!audio.ready && !(await enableAudio())) return;
  audio.pluck(index, velocity, position);
  markRinging(index);
  field.animatePluck(index, velocity);
  ringSympathetic(index, velocity);
}

function stopAll() {
  glissandoTimers.forEach(clearTimeout);
  glissandoTimers = [];
  audio.allOff();
}

async function playAll(direction = 'up') {
  stopAll();
  if (!audio.ready && !(await enableAudio())) return;
  const count = state.strings.length;
  const order = Array.from({ length: count }, (_, step) => (direction === 'up' ? step : count - 1 - step));
  order.forEach((index, step) => {
    const timer = setTimeout(() => {
      const velocity = 0.55 + 0.25 * Math.sin(step / Math.max(1, count - 1) * Math.PI);
      audio.pluck(index, velocity, 0.28);
      markRinging(index);
      field.animatePluck(index, velocity);
    }, step * 38);
    glissandoTimers.push(timer);
  });
}

function applyPreset(id) {
  const preset = PRESETS[id];
  if (!preset) return;
  const count = state.stringCount || 40;
  const notes = preset.scale === 'unison'
    ? unisonNotes(preset.root, count, state.unisonSpread)
    : generateTuning({ ...preset, count });
  state.strings = makeStrings(notes, 0.35);
  // Пресет сразу получает рабочие калибры, чтобы можно было играть без донастройки.
  const plans = planInstrument(state.strings, state, {
    maxInharmonicity: state.inharmonicityTarget,
    allowWound: state.woundStrings !== false,
  });
  state.strings = state.strings.map((string, index) => applyPlan(string, plans[index]));
  state.tuningName = preset.name;
  state.builder = preset.customNotes
    ? { ...state.builder }
    : { root: preset.root, scale: preset.scale, octaves: preset.octaves };
  selectedString = 0;
  stopAll();
  refreshAll();
}

function applyBuilder() {
  const count = state.stringCount || 40;
  const notes = state.builder.scale === 'unison'
    ? unisonNotes(state.builder.root, count, state.unisonSpread)
    : generateTuning({ ...state.builder, count });
  state.strings = makeStrings(notes, Number($('globalGauge').value), state.strings);
  state.tuningName = `${noteNameWithoutOctave(state.builder.root)} · ${SCALES[state.builder.scale].name}`;
  $('presetSelect').value = 'custom';
  selectedString = 0;
  stopAll();
  refreshAll();
}

function solveAll() {
  const plans = planInstrument(state.strings, state, {
    maxInharmonicity: state.inharmonicityTarget,
    allowWound: state.woundStrings !== false,
  });
  const warnings = plans.filter((plan) => !plan.feasible).length;
  state.strings = state.strings.map((string, index) => applyPlan(string, plans[index]));
  refreshAll();
  const wound = plans.filter((plan) => plan.kind === 'wound').length;
  showToast(warnings
    ? `Калибры подобраны, но ${warnings} струн вне физических пределов этой мензуры.`
    : `Калибры подобраны: ${wound} обвитых, ${state.strings.length - wound} голых.`);
}

function solveSelected() {
  const string = state.strings[selectedString];
  const plan = planString({
    frequency: calculations[selectedString].frequency,
    lengthMm: state.scaleLengthMm,
    materialId: state.material,
    wrapMaterialId: state.wrapMaterial,
    maxInharmonicity: state.inharmonicityTarget,
    allowWound: state.woundStrings !== false,
  });
  state.strings[selectedString] = applyPlan(string, plan);
  refreshAll();
  showToast(plan.feasible
    ? `Струна ${selectedString + 1}: ${plan.kind === 'wound' ? 'обвитая' : 'голая'} ${plan.diameterMm.toFixed(2)} мм.`
    : plan.warnings[0] ?? 'Подобрать калибр не удалось.');
}

function solveHole() {
  const body = state.resonator;
  if ((body.holeCount ?? 0) <= 0) {
    showToast('Сначала включите резонаторное отверстие.');
    return;
  }
  const raw = $('holeTargetHz').value.trim().replace(',', '.');
  const target = raw ? Number(raw) : 0;
  if (!(target > 0)) {
    showToast('Введите целевую частоту Гельмгольца.');
    return;
  }

  const result = solveHoleDiameter({ box: body, targetHz: target });
  if (!result.feasible) {
    const range = `${result.minFrequency.toFixed(0)}–${result.maxFrequency.toFixed(0)} Гц`;
    showToast(`Цель ${target.toFixed(0)} Гц вне диапазона отверстия ${result.minDiameterMm}–${result.maxDiameterMm} мм (${range}).`);
    return;
  }

  body.holeDiameterMm = clamp(
    Math.round(result.diameterMm),
    result.minDiameterMm,
    result.maxDiameterMm,
  );
  $('holeTargetHz').value = target.toFixed(1);
  refreshAll();
  const actual = bodyReport.helmholtz.frequency;
  showToast(`Отверстие ${body.holeDiameterMm} мм × ${body.holeCount}: Гельмгольц ${actual.toFixed(1)} Гц (цель ${target.toFixed(1)}).`);
}

function solveRibs() {
  const body = state.resonator;
  const plate = { material: body.plateMaterial, thicknessMm: body.plateThicknessMm };
  const totalTension = calculations.reduce((sum, item) => sum + item.tension, 0);
  const angleRad = body.breakAngleDeg * Math.PI / 180;
  const downforce = 2 * totalTension * Math.sin(angleRad / 2);
  const perMeter = downforce / Math.max(0.02, body.bridgeLengthMm / 1000);
  let best = null;
  for (let target = 90; target <= 260; target += 5) {
    const ribs = solveRibSpacing({ box: body, plate, targetHz: target, loadPerMeter: perMeter });
    if (!ribs) continue;
    const section = sizeRibs({
      spanMm: body.widthMm - 2 * body.wallMm,
      loadPerMeter: perMeter,
      spacingMm: ribs.spacingMm,
    });
    const candidateBox = {
      ...body,
      ribSpacingMm: ribs.spacingMm,
      ribWidthMm: section.widthMm,
      ribHeightMm: section.heightMm,
    };
    const { modes } = getPlateModes(candidateBox, plate, 3);
    const lines = [
      { frequency: bodyReport.helmholtz.frequency, label: 'Гельмгольц' },
      ...modes.slice(0, 2).map((mode, index) => ({ frequency: mode.frequency, label: `дека ${index + 1}` })),
    ];
    const clashes = new Set(findBodyClashes(calculations, lines).map((clash) => clash.index)).size;
    // Лёгкий штраф, если ребро упирается в отверстие: тогда его придётся обрезать.
    const crossesHole = ribsCrossHole(candidateBox) > 0 ? 3 : 0;
    const score = clashes * 100 + Math.abs(ribs.spacingMm - 130) * 0.05 + crossesHole;
    if (!best || score < best.score) best = { ...ribs, score, clashes };
  }
  if (!best) {
    showToast('Не удалось подобрать рёбра.');
    return;
  }
  body.ribSpacingMm = best.spacingMm;
  refreshAll();
  showToast(`Рёбра через ${best.spacingMm} мм: первая мода деки ${best.frequency.toFixed(0)} Гц, совпадений со струнами ${best.clashes}.`);
}

/**
 * Калибровка деки по замеру: коэффициент краёв подбирается так,
 * чтобы первая мода модели совпала с измеренной частотой.
 */
function calibratePlate(measuredHz) {
  const body = state.resonator;
  if (!Number.isFinite(measuredHz) || measuredHz < 40 || measuredHz > 600) {
    showToast('Введите измеренную частоту моды деки в герцах (40–600).');
    return false;
  }
  const base = getPlateModes(body, {
    material: body.plateMaterial,
    thicknessMm: body.plateThicknessMm,
    edgeFactor: 1,
  }, 1).modes[0]?.frequency;
  if (!base) return false;

  body.edgeFactor = clamp(measuredHz / base, 0.6, 4);
  refreshAll();
  showToast(`Дека откалибрована: первая мода ${measuredHz.toFixed(1)} Гц, коэффициент краёв ${body.edgeFactor.toFixed(2)}.`);
  return true;
}

/** Замер резонанса деки микрофоном: стучим по деке, ищем пик 45–400 Гц. */
async function measureResonance() {
  if (!navigator.mediaDevices?.getUserMedia) {
    showToast('Микрофон недоступен: введите частоту замера вручную.');
    return;
  }

  let stream;
  let abandoned = false;
  try {
    const request = navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    }).then((pendingStream) => {
      if (abandoned) pendingStream.getTracks().forEach((track) => track.stop());
      return pendingStream;
    });

    stream = await Promise.race([
      request,
      new Promise((_, reject) => setTimeout(
        () => reject(new Error('Микрофон не ответил за 6 с. Разрешите доступ или введите частоту вручную.')),
        6000,
      )),
    ]);
  } catch (error) {
    abandoned = true;
    showToast(error.message || 'Нет доступа к микрофону. Разрешите его или введите частоту вручную.');
    return;
  }

  $('measureMicButton').disabled = true;
  $('measureMicButton').textContent = 'Слушаю… постучите по деке';
  try {
    const context = new (window.AudioContext || window.webkitAudioContext)();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0.2;
    source.connect(analyser);

    const bins = new Float32Array(analyser.frequencyBinCount);
    const accumulator = new Float32Array(analyser.frequencyBinCount);
    const frames = 36;
    for (let frame = 0; frame < frames; frame += 1) {
      analyser.getFloatFrequencyData(bins);
      for (let index = 0; index < bins.length; index += 1) {
        accumulator[index] += Math.max(-130, bins[index]);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    const sampleRate = context.sampleRate;
    const fftSize = analyser.fftSize;
    stream.getTracks().forEach((track) => track.stop());
    await context.close();

    const binHz = sampleRate / fftSize;
    const minBin = Math.max(1, Math.floor(45 / binHz));
    const maxBin = Math.min(accumulator.length - 2, Math.ceil(400 / binHz));

    let peak = minBin;
    for (let index = minBin; index <= maxBin; index += 1) {
      if (accumulator[index] > accumulator[peak]) peak = index;
    }

    const level = accumulator[peak] / frames;
    if (!Number.isFinite(level) || level < -85) {
      showToast('Слишком тихо: постучите по деке ближе к микрофону.');
      return;
    }

    const left = accumulator[peak - 1] ?? accumulator[peak];
    const middle = accumulator[peak];
    const right = accumulator[peak + 1] ?? accumulator[peak];
    const denominator = left - 2 * middle + right;
    const offset = Math.abs(denominator) > 1e-9 ? 0.5 * (left - right) / denominator : 0;
    const frequency = (peak + offset) * binHz;

    $('measuredMode').value = frequency.toFixed(1);
    calibratePlate(frequency);
  } catch (error) {
    showToast(`Замер не удался: ${error.message}`);
  } finally {
    stream.getTracks().forEach((track) => track.stop());
    $('measureMicButton').disabled = false;
    $('measureMicButton').textContent = 'Замерить микрофоном';
  }
}

function renderTable() {
  $('stringTableBody').innerHTML = state.strings.map((string, index) => {
    const calculated = calculations[index];
    return `<tr data-row="${index}" class="${index === selectedString ? 'is-selected' : ''}">
      <td>${index + 1}</td>
      <td><select class="table-note" data-index="${index}" aria-label="Нота струны ${index + 1}">${noteOptions(24, 96)}</select></td>
      <td><select class="table-kind" data-index="${index}" aria-label="Тип струны ${index + 1}" ${state.woundStrings === false ? 'disabled' : ''}><option value="plain">голая</option><option value="wound">обвитая</option></select></td>
      <td><input class="table-core" data-index="${index}" aria-label="Сердечник струны ${index + 1}" type="number" min="0.05" max="2" step="0.01" value="${string.coreMm.toFixed(2)}" /></td>
      <td><input class="table-wrap" data-index="${index}" aria-label="Обмотка струны ${index + 1}" type="number" min="0" max="1.5" step="0.01" value="${string.wrapMm.toFixed(2)}" /></td>
      <td>${calculated.frequency.toFixed(2)}</td>
      <td>${calculated.tension.toFixed(0)} Н</td>
      <td><span class="load-pill ${calculated.loadLabel}">${Math.round(calculated.loadRatio * 100)}%</span></td>
      <td>${formatInharmonicity(calculated.inharmonicity)}</td>
    </tr>`;
  }).join('');
  state.strings.forEach((string, index) => {
    $('stringTableBody').querySelector(`.table-note[data-index="${index}"]`).value = string.midi;
    $('stringTableBody').querySelector(`.table-kind[data-index="${index}"]`).value = state.woundStrings === false ? 'plain' : string.kind;
  });
  const total = calculations.reduce((sum, item) => sum + item.tension, 0);
  const feasibility = getFeasibility({ lengthMm: state.scaleLengthMm, materialId: state.material });
  const aboveLimit = calculations.filter((item) => item.frequency > feasibility.fMax).length;
  $('dialogSummary').textContent = `Мензура ${state.scaleLengthMm} мм · ${MATERIALS[state.material].name} · Σ ${total.toFixed(0)} Н (${(total / 9.80665).toFixed(1)} кгс) · предел прочности ${feasibility.fMax.toFixed(0)} Гц${aboveLimit ? ` · ${aboveLimit} струн выше предела` : ''}`;
}

function bodySheet() {
  const totalTension = calculations.reduce((sum, item) => sum + item.tension, 0);
  const plate = { material: state.resonator.plateMaterial, thicknessMm: state.resonator.plateThicknessMm };
  return {
    box: state.resonator,
    helmholtz: bodyReport.helmholtz,
    plate: { ...bodyReport.plate, material: PLATE_MATERIALS[state.resonator.plateMaterial].name },
    modes: bodyReport.plate.modes,
    thicknessMm: state.resonator.plateThicknessMm,
    edgeFactor: state.resonator.edgeFactor,
    totalTension,
    breakAngleDeg: state.resonator.breakAngleDeg,
    load: getTopLoad({
      totalTensionN: totalTension,
      bridgeLengthMm: state.resonator.bridgeLengthMm,
      breakAngleDeg: state.resonator.breakAngleDeg,
      plate,
      box: state.resonator,
    }),
  };
}

function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportJson() {
  download('monochord-project.json', JSON.stringify({ format: 'monochord-lab', version: 2, state }, null, 2), 'application/json');
}

function exportCsv() {
  const namedStrings = state.strings.map((string) => ({ ...string, noteName: noteLabel(string) }));
  download('monochord-specification.csv', stringsToCsv(namedStrings, calculations, state, bodySheet()), 'text/csv;charset=utf-8');
}

/** Не перезаписываем поле, в которое сейчас печатают. */
function assign(id, value) {
  const element = $(id);
  if (element && document.activeElement !== element) element.value = value;
}

function bindNumber(id, min, max, callback) {
  const element = $(id);

  // Пока печатают, применяем только значения внутри диапазона,
  // иначе промежуточные «4» или «43» обрезались бы до минимума.
  element.addEventListener('input', () => {
    if (element.value === '') return;
    const value = Number(element.value);
    if (!Number.isFinite(value)) return;
    if (value < min || value > max) return;
    callback(value);
  });

  element.addEventListener('change', () => {
    const value = Number(element.value);
    if (!Number.isFinite(value)) {
      element.value = '';
      return;
    }
    const clamped = clamp(value, min, max);
    element.value = clamped;
    callback(clamped);
  });
}

function bindEvents() {
  document.querySelectorAll('[data-collapse]').forEach((button) => {
    button.addEventListener('click', () => toggleSection(button.dataset.collapse));
    const title = button.closest('.section-title');
    if (!title) return;
    // Вся шапка сворачивает раздел, кроме кнопок переключения струн и ▶.
    title.classList.add('is-collapsible');
    title.addEventListener('click', (event) => {
      if (event.target.closest('button, input, select, label')) return;
      toggleSection(button.dataset.collapse);
    });
  });

  // Наведение на поле подсвечивает соответствующий элемент на схеме.
  const highlightTargets = {
    bodyLength: 'length',
    bodyWidth: 'width',
    bodyHeight: 'height',
    wallThickness: 'wall',
    holeDiameter: 'hole',
    holeCount: 'hole',
    plateThickness: 'plate',
    ribSpacing: 'ribs',
    bridgeLength: 'bridge',
    tailPin: 'pins',
    pegHeight: 'pins',
    stringSpacing: 'strings',
    stringHeight: 'stringHeight',
  };
  Object.entries(highlightTargets).forEach(([id, kind]) => {
    const element = $(id);
    if (!element) return;
    const on = () => bodyView.setHighlight(kind);
    const off = () => bodyView.setHighlight(null);
    element.addEventListener('focus', on);
    element.addEventListener('blur', off);
    element.addEventListener('pointerenter', on);
    element.addEventListener('pointerleave', off);
  });

  $('audioButton').addEventListener('click', enableAudio);
  $('stringCount').addEventListener('change', () => {
    const value = clamp(Math.round(Number($('stringCount').value) || 40), 1, 40);
    state.stringCount = value;
    // Подгоняем шаг струн под ширину деки, чтобы новый набор сразу влезал.
    const inner = state.resonator.widthMm - 2 * state.resonator.wallMm;
    const fit = Math.round(((inner - 16) / Math.max(1, value - 1)) * 2) / 2;
    state.resonator.stringSpacingMm = clamp(fit, 4, 40);
    selectedString = Math.min(selectedString, value - 1);
    stopAll();
    applyBuilder();
  });
  $('presetSelect').addEventListener('change', () => applyPreset($('presetSelect').value));
  $('applyTuningButton').addEventListener('click', applyBuilder);
  $('rootSelect').addEventListener('change', () => { state.builder.root = Number($('rootSelect').value); saveState(); });
  $('scaleSelect').addEventListener('change', () => { state.builder.scale = $('scaleSelect').value; saveState(); });
  $('octavesSelect').addEventListener('change', () => { state.builder.octaves = Number($('octavesSelect').value); saveState(); });

  bindNumber('scaleLength', 200, 2000, (value) => { state.scaleLengthMm = value; stopAll(); refreshAll(); });
  bindNumber('a4Frequency', 415, 466, (value) => { state.a4 = value; stopAll(); refreshAll(); });
  $('materialSelect').addEventListener('change', () => { state.material = $('materialSelect').value; stopAll(); refreshAll(); });
  $('wrapMaterialSelect').addEventListener('change', () => { state.wrapMaterial = $('wrapMaterialSelect').value; stopAll(); refreshAll(); });
  $('bTarget').addEventListener('change', () => {
    state.inharmonicityTarget = Number($('bTarget').value);
    refreshMap();
    saveState();
  });
  $('woundToggle').addEventListener('change', () => {
    state.woundStrings = $('woundToggle').checked;
    if (!state.woundStrings) {
      state.strings.forEach((string) => {
        string.kind = 'plain';
        string.wrapMm = 0;
        string.diameterMm = string.coreMm;
      });
      solveAll();
    } else {
      refreshAll();
      showToast('Намотка разрешена — нажмите «Подобрать калибры», чтобы вернуть обвитые басы.');
    }
  });
  $('applyGaugeButton').addEventListener('click', () => {
    const diameter = finiteNumber($('globalGauge').value, 0.3, 0.05, 2);
    state.strings.forEach((string) => {
      string.kind = 'plain';
      string.coreMm = diameter;
      string.wrapMm = 0;
      string.diameterMm = diameter;
    });
    stopAll();
    refreshAll();
  });
  $('solveAllButton').addEventListener('click', solveAll);
  $('solveSelectedButton').addEventListener('click', solveSelected);

  $('selectedNote').addEventListener('change', () => {
    state.strings[selectedString].midi = Number($('selectedNote').value);
    stopAll();
    commitStrings();
  });
  bindNumber('selectedCents', -100, 100, (value) => {
    state.strings[selectedString].cents = value;
    stopAll();
    commitStrings();
  });
  $('stringKind').addEventListener('change', () => {
    const string = state.strings[selectedString];
    string.kind = $('stringKind').value;
    if (string.kind === 'wound' && string.wrapMm <= 0) string.wrapMm = 0.15;
    stopAll();
    refreshAll();
  });
  bindNumber('selectedCore', 0.05, 2, (value) => {
    state.strings[selectedString].coreMm = value;
    stopAll();
    refreshAll();
  });
  bindNumber('selectedWrap', 0, 1.5, (value) => {
    state.strings[selectedString].wrapMm = value;
    stopAll();
    refreshAll();
  });

  bindNumber('bodyLength', 100, 2500, (value) => { state.resonator.lengthMm = value; queueResonator(); });
  bindNumber('bodyWidth', 80, 1200, (value) => { state.resonator.widthMm = value; queueResonator(); });
  bindNumber('bodyHeight', 30, 600, (value) => { state.resonator.heightMm = value; queueResonator(); });
  bindNumber('holeDiameter', 10, 200, (value) => { state.resonator.holeDiameterMm = value; queueResonator(); });
  bindNumber('holeCount', 1, 6, (value) => { state.resonator.holeCount = Math.round(value); queueResonator(); });
  $('solveHoleButton').addEventListener('click', solveHole);
  $('holeTargetHz').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    solveHole();
  });
  $('noHole').addEventListener('change', () => {
    state.resonator.holeCount = $('noHole').checked ? 0 : 1;
    refreshControls();
    queueResonator();
  });
  bindNumber('wallThickness', 4, 40, (value) => { state.resonator.wallMm = value; queueResonator(); });
  bindNumber('plateThickness', 1, 12, (value) => { state.resonator.plateThicknessMm = value; queueResonator(); });
  bindNumber('ribSpacing', 40, 400, (value) => { state.resonator.ribSpacingMm = value; queueResonator(); });
  bindNumber('bridgeLength', 60, 900, (value) => { state.resonator.bridgeLengthMm = value; queueResonator(); });
  bindNumber('tailPin', 5, 200, (value) => { state.resonator.tailPinMm = value; queueResonator(); });
  bindNumber('stringSpacing', 4, 40, (value) => { state.resonator.stringSpacingMm = value; queueResonator(); });
  bindNumber('stringHeight', 2, 60, (value) => { state.resonator.stringHeightMm = value; queueResonator(); });
  bindNumber('pegHeight', -20, 30, (value) => { state.resonator.pegHeightMm = value; queueResonator(); });
  $('plateMaterial').addEventListener('change', () => {
    state.resonator.plateMaterial = $('plateMaterial').value;
    queueResonator();
  });
  $('solveRibsButton').addEventListener('click', solveRibs);
  $('calibratePlateButton').addEventListener('click', () => calibratePlate(Number($('measuredMode').value)));
  $('measureMicButton').addEventListener('click', measureResonance);
  bindNumber('unisonSpread', 0, 20, (value) => {
    state.unisonSpread = value;
    if (state.builder.scale === 'unison') applyBuilder();
    else saveState();
  });
  $('bodyMix').addEventListener('input', () => {
    state.resonator.mix = Number($('bodyMix').value);
    queueResonator();
  });  $('resonatorEnabled').addEventListener('change', () => {
    state.resonator.enabled = $('resonatorEnabled').checked;
    queueResonator();
  });

  $('sympathy').addEventListener('input', () => {
    state.sympathy = Number($('sympathy').value);
    $('sympathyValue').value = `${Math.round(state.sympathy * 100)}%`;
    saveState();
  });

  $('masterVolume').addEventListener('input', () => {
    state.volume = Number($('masterVolume').value);
    audio.setVolume(state.volume);
    saveState();
  });
  $('hoverPlay').addEventListener('change', () => { state.hoverPlay = $('hoverPlay').checked; saveState(); });
  $('tensionColors').addEventListener('change', () => {
    state.tensionColors = $('tensionColors').checked;
    $('tensionLegend').hidden = !state.tensionColors;
    field.setColorMode(state.tensionColors);
    saveState();
  });
  $('playUpButton').addEventListener('click', () => playAll('up'));
  $('playDownButton').addEventListener('click', () => playAll('down'));
  $('playSelectedButton').addEventListener('click', () => playString(selectedString));
  $('selectedPlayIcon').addEventListener('click', () => playString(selectedString));
  $('prevStringButton').addEventListener('click', () => selectString(selectedString - 1));
  $('nextStringButton').addEventListener('click', () => selectString(selectedString + 1));
  $('stopButton').addEventListener('click', stopAll);

  $('openTableButton').addEventListener('click', () => { renderTable(); $('tableDialog').showModal(); });
  $('closeTableButton').addEventListener('click', () => $('tableDialog').close());
  $('tableDialog').addEventListener('click', (event) => {
    if (event.target === $('tableDialog')) $('tableDialog').close();
  });
  $('stringTableBody').addEventListener('change', (event) => {
    const index = Number(event.target.dataset.index);
    if (!Number.isInteger(index)) return;
    const string = state.strings[index];
    const tuningChanged = event.target.classList.contains('table-note');
    if (tuningChanged) string.midi = Number(event.target.value);
    if (event.target.classList.contains('table-kind')) {
      string.kind = event.target.value;
      if (string.kind === 'wound' && string.wrapMm <= 0) string.wrapMm = 0.15;
    }
    if (event.target.classList.contains('table-core')) string.coreMm = finiteNumber(event.target.value, 0.3, 0.05, 2);
    if (event.target.classList.contains('table-wrap')) string.wrapMm = finiteNumber(event.target.value, 0.1, 0, 1.5);
    selectedString = index;
    stopAll();
    if (tuningChanged) commitStrings();
    else refreshAll();
  });
  $('stringTableBody').addEventListener('click', (event) => {
    const row = event.target.closest('tr[data-row]');
    if (!row) return;
    selectString(Number(row.dataset.row));
  });

  window.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, select, textarea')) return;
    const key = event.key.toLowerCase();
    if (key === 'c') {
      event.preventDefault();
      copyStringSettings();
    } else if (key === 'v') {
      event.preventDefault();
      pasteStringSettings(event.shiftKey);
    }
  });

  window.addEventListener('keydown', (event) => {
    if (event.code !== 'Space') return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, select, textarea, button, dialog')) return;
    event.preventDefault();
    stopAll();
    showToast('Демпфер: все струны приглушены.');
  });

  $('keyList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-tune]');
    if (!button) return;
    applyJustTuning(Number(button.dataset.tune));
  });

  $('exportCsvButton').addEventListener('click', exportCsv);  $('dialogExportCsvButton').addEventListener('click', exportCsv);
  $('exportJsonButton').addEventListener('click', exportJson);
  $('importProjectButton').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async () => {
    const file = $('importFile').files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      state = normalizeState(parsed.state ?? parsed);
      selectedString = 0;
      stopAll();
      audio.updateResonator(state.resonator);
      field.setAudioReady(audio.ready);
      $('presetSelect').value = 'custom';
      refreshAll();
      showToast('Проект загружен.');
    } catch {
      showToast('Не удалось прочитать JSON: проверьте формат файла.');
    }
    $('importFile').value = '';
  });
}

populateControls();
bindEvents();
window.addEventListener('resize', alignSchemePanel);
if (window.ResizeObserver) {
  new ResizeObserver(() => alignSchemePanel()).observe($('bodySection'));
}
// После перетаскивания на схеме выравниваем панель заново.
['pointerup', 'pointercancel'].forEach((type) => {
  $('bodyCanvas').addEventListener(type, () => setTimeout(alignSchemePanel, 30));
});
$('presetSelect').value = Object.entries(PRESETS).find(([, preset]) => preset.name === state.tuningName)?.[0] ?? 'custom';
refreshAll();
audio.setVolume(state.volume);
audio.updateResonator(state.resonator);
updateLiveBeat();
setInterval(updateLiveBeat, 250);

if (import.meta.env.DEV) {
  window.__monochord = {
    audio,
    bodyView,
    get state() { return state; },
    get calculations() { return calculations; },
  };
}
