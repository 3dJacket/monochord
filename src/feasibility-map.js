import { classifyPitch } from './physics.js';

const ZONE = {
  plain: '#405b3c',
  wound: '#6f5730',
  tight: '#7a4231',
  impossible: '#3a2b29',
};

const MIN_L = 200;
const MAX_L = 1400;
const MIN_F = 40;
const MAX_F = 800;

/**
 * Карта «мензура × частота»: чем физически можно взять каждую ноту.
 * Ось X — мензура в мм, ось Y — частота (лог.).
 */
export class FeasibilityMap {
  constructor(canvas, { onPickMensura } = {}) {
    this.canvas = canvas;
    this.onPickMensura = onPickMensura;
    this.state = null;
    this.gridCache = null;
    this.resizeObserver = new ResizeObserver(() => this.render());
    this.resizeObserver.observe(canvas);
    canvas.addEventListener('click', (event) => {
      if (!this.state) return;
      const rect = canvas.getBoundingClientRect();
      const ratio = (event.clientX - rect.left) / rect.width;
      const length = MIN_L + ratio * (MAX_L - MIN_L);
      this.onPickMensura?.(Math.round(length / 10) * 10);
    });
  }

  setData(state) {
    this.state = state;
    this.render();
  }

  yToRatio(frequency) {
    const clamped = Math.min(MAX_F, Math.max(MIN_F, frequency));
    return 1 - Math.log(clamped / MIN_F) / Math.log(MAX_F / MIN_F);
  }

  buildGrid(materialId, maxLoadRatio, maxInharmonicity) {
    const columns = 34;
    const rows = 64;
    const cells = [];
    for (let row = 0; row < rows; row += 1) {
      const frequency = MIN_F * (MAX_F / MIN_F) ** (1 - row / (rows - 1));
      for (let column = 0; column < columns; column += 1) {
        const length = MIN_L + (MAX_L - MIN_L) * (column / (columns - 1));
        cells.push({
          row,
          column,
          kind: classifyPitch(frequency, length, materialId, { maxLoadRatio, maxInharmonicity }),
        });
      }
    }
    return { cells, columns, rows, key: `${materialId}:${maxLoadRatio}:${maxInharmonicity}` };
  }

  render() {
    const canvas = this.canvas;
    const context = canvas.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);

    if (!this.state) return;
    const { materialId, maxLoadRatio, maxInharmonicity } = this.state;
    const key = `${materialId}:${maxLoadRatio}:${maxInharmonicity}`;
    if (!this.gridCache || this.gridCache.key !== key) {
      this.gridCache = this.buildGrid(materialId, maxLoadRatio, maxInharmonicity);
    }
    const grid = this.gridCache;

    // Зоны
    const cellWidth = width / grid.columns;
    const cellHeight = height / grid.rows;
    for (const cell of grid.cells) {
      context.fillStyle = ZONE[cell.kind] ?? ZONE.impossible;
      context.fillRect(cell.column * cellWidth, cell.row * cellHeight, cellWidth + 1, cellHeight + 1);
    }

    // Сетка частот
    context.strokeStyle = 'rgba(255,255,255,0.12)';
    context.fillStyle = 'rgba(233,230,220,0.62)';
    context.lineWidth = 1;
    context.font = '11px ui-monospace, monospace';
    [55, 82, 110, 165, 220, 330, 440, 660].forEach((frequency) => {
      const y = this.yToRatio(frequency) * height;
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(width, y);
      context.stroke();
      context.fillText(`${frequency}`, 6, y - 4);
    });

    // Сетка мензур
    for (let length = 400; length <= 1200; length += 200) {
      const x = ((length - MIN_L) / (MAX_L - MIN_L)) * width;
      context.beginPath();
      context.moveTo(x, 0);
      context.lineTo(x, height);
      context.stroke();
      context.fillText(`${length}`, x + 4, height - 8);
    }

    // Моды корпуса
    (this.state.bodyLines ?? []).forEach((line) => {
      const y = this.yToRatio(line.frequency) * height;
      context.strokeStyle = 'rgba(214,178,120,0.75)';
      context.setLineDash([6, 5]);
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(width, y);
      context.stroke();
      context.setLineDash([]);
      context.fillStyle = 'rgba(214,178,120,0.9)';
      context.fillText(line.label, width - 74, y - 5);
    });

    // Текущая мензура
    const currentX = ((this.state.mensuraMm - MIN_L) / (MAX_L - MIN_L)) * width;
    context.strokeStyle = 'rgba(233,230,220,0.55)';
    context.beginPath();
    context.moveTo(currentX, 0);
    context.lineTo(currentX, height);
    context.stroke();

    // Струны
    this.state.calculations.forEach((calculated, index) => {
      const y = this.yToRatio(calculated.frequency) * height;
      const bad = calculated.loadRatio > maxLoadRatio;
      context.beginPath();
      context.arc(currentX, y, bad ? 3.6 : 2.8, 0, Math.PI * 2);
      context.fillStyle = bad ? '#e0765a' : '#e9e6dc';
      context.fill();
      if (index % 5 === 0) {
        context.fillStyle = 'rgba(233,230,220,0.7)';
        context.font = '10px ui-monospace, monospace';
        context.fillText(`${index + 1}`, currentX + 7, y + 3);
      }
    });

    // Легенда
  }
}
