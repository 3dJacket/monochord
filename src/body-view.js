import { ribPositions, ribsCrossHole } from './physics.js';

const AMBER = 'rgba(214,178,120,0.85)';
const AMBER_SOFT = 'rgba(214,178,120,0.32)';
const TEXT = 'rgba(233,230,220,0.62)';
const DIM = 'rgba(233,230,220,0.38)';
const HANDLE = 'rgba(241,199,126,0.9)';

const LIMITS = {
  lengthMm: [300, 1500, 5],
  widthMm: [120, 900, 5],
  heightMm: [40, 400, 5],
  holeDiameterMm: [10, 200, 1],
  pegHeightMm: [-20, 30, 0.5],
};

// Общая горизонтальная шкала для плана и разреза: обе проекции занимают
// всю ширину панели и совпадают по краям.
const VIEW_PAD = { left: 40, right: 30 };
const PLAN_PAD = { top: 26, bottom: 28 };
const SECTION_PAD = { top: 30, bottom: 36 };
const SECTION_STRETCH_MIN = 1.6;
const SECTION_STRETCH_MAX = 3;

/** Естественная высота холста, при которой план заполняет ширину без искажений. */
export function bodyViewNaturalHeight(box, canvasWidth) {
  const L = Math.max(50, box.lengthMm);
  const W = Math.max(50, box.widthMm);
  const H = Math.max(10, box.heightMm);
  const viewW = Math.max(60, canvasWidth - VIEW_PAD.left - VIEW_PAD.right);
  const scale = viewW / L;
  // Над разрезом нужно место для струны и колка, иначе они залезают на план.
  const rise = Math.max(
    Math.min(0.6 * H, Math.max(0, box.stringHeightMm ?? 12)),
    Math.max(0, box.pegHeightMm ?? 0),
  );
  const plan = PLAN_PAD.top + W * scale + PLAN_PAD.bottom;
  const topSpace = Math.max(SECTION_PAD.top, rise * scale * SECTION_STRETCH_MIN + 18);
  const section = topSpace + H * scale * SECTION_STRETCH_MIN + SECTION_PAD.bottom;
  return plan + section;
}

/**
 * Схема корпуса: сверху план деки (рёбра, отверстие, бридж, струны),
 * под ним разрез по длине с углом перегиба струн.
 *
 * Размеры тянутся прямо на рисунке: правый край — длина, нижний край плана —
 * ширина, дно разреза — глубина, край отверстия — диаметр.
 */
export class BodyView {
  constructor(canvas, { onChange } = {}) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.data = null;
    this.drag = null;
    this.hover = null;
    this.highlight = null;
    this.layoutCache = null;
    this.resizeObserver = new ResizeObserver(() => this.render());
    this.resizeObserver.observe(canvas);
    this.bindEvents();
  }

  bindEvents() {
    const canvas = this.canvas;
    canvas.style.touchAction = 'none';

    canvas.addEventListener('pointerdown', (event) => {
      const point = this.eventPoint(event);
      const hit = this.hitTest(point.x, point.y);
      if (!hit) return;
      event.preventDefault();
      const layout = this.layoutCache;
      this.drag = {
        kind: hit.kind,
        freeze: {
          planScale: layout.plan.scale,
          planX0: layout.plan.x0,
          planY0: layout.plan.y0,
          planHeight: layout.planHeight,
          secScaleX: layout.section.scaleX,
          secScaleY: layout.section.scaleY,
          secX0: layout.section.x0,
          secY0: layout.section.y0,
          holeX: layout.hole.x,
          planMaxW: (this.canvas.clientWidth - 6 - layout.plan.x0) / layout.plan.scale,
          planMaxH: (layout.planHeight - 4 - layout.plan.y0) / layout.plan.scale,
          secMaxH: (this.canvas.clientHeight - 6 - layout.section.y0) / layout.section.scaleY,
        },
      };
      try { canvas.setPointerCapture(event.pointerId); } catch { /* синтетические указатели */ }
      this.render();
    });

    canvas.addEventListener('pointermove', (event) => {
      const point = this.eventPoint(event);
      if (this.drag) {
        event.preventDefault();
        this.applyDrag(point);
        return;
      }
      const hit = this.hitTest(point.x, point.y);
      const kind = hit?.kind ?? null;
      if (kind !== this.hover) {
        this.hover = kind;
        canvas.style.cursor = kind === 'lengthMm' || kind === 'holeDiameterMm'
          ? 'ew-resize'
          : kind === 'widthMm' || kind === 'heightMm' || kind === 'pegHeightMm' ? 'ns-resize' : 'default';
        this.render();
      }
    });

    const release = () => {
      if (!this.drag) return;
      this.drag = null;
      this.hover = null;
      this.render();
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('pointerleave', () => {
      if (this.drag) return;
      this.hover = null;
      this.canvas.style.cursor = 'default';
      this.render();
    });
  }

  eventPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  applyDrag(point) {
    const { kind, freeze } = this.drag;
    const [min, maxLimit, step] = LIMITS[kind];
    let max = maxLimit;
    let raw;

    if (kind === 'lengthMm') {
      raw = (point.x - freeze.planX0) / freeze.planScale;
      max = Math.min(max, freeze.planMaxW);
    } else if (kind === 'widthMm') {
      raw = (point.y - freeze.planY0) / freeze.planScale;
      max = Math.min(max, freeze.planMaxH);
    } else if (kind === 'heightMm') {
      raw = (point.y - freeze.secY0) / freeze.secScaleY;
      max = Math.min(max, freeze.secMaxH);
    } else if (kind === 'pegHeightMm') {
      raw = (freeze.secY0 - point.y) / freeze.secScaleY;
    } else {
      raw = 2 * Math.abs(point.x - freeze.holeX) / freeze.planScale;
    }

    max = Math.floor(max / step) * step;

    const value = Math.min(max, Math.max(min, Math.round(raw / step) * step));
    if (this.drag.value === value) return;
    this.drag.value = value;
    this.drag.pointer = point;
    this.onChange?.({ [kind]: value });
  }

  hitTest(x, y) {
    const layout = this.layoutCache;
    if (!layout) return null;
    const tolerance = 9;
    const { plan, section, hole } = layout;

    if (layout.hasHole) {
      const holeDistance = Math.hypot(x - hole.x, y - hole.y);
      if (Math.abs(holeDistance - hole.r) < tolerance) {
        return { kind: 'holeDiameterMm' };
      }
    }

    if (Math.abs(x - (plan.x0 + plan.boxW)) < tolerance
      && y > plan.y0 - tolerance && y < plan.y0 + plan.boxH + tolerance) {
      return { kind: 'lengthMm' };
    }

    if (Math.abs(y - (plan.y0 + plan.boxH)) < tolerance
      && x > plan.x0 - tolerance && x < plan.x0 + plan.boxW + tolerance) {
      return { kind: 'widthMm' };
    }

    if (Math.abs(y - (section.y0 + section.boxH)) < tolerance
      && x > section.x0 - tolerance && x < section.x0 + section.boxW + tolerance) {
      return { kind: 'heightMm' };
    }

    if (Math.hypot(x - layout.pin.x, y - layout.pin.y) < tolerance + 2) {
      return { kind: 'pegHeightMm' };
    }

    return null;
  }

  setData(data) {
    this.data = data;
    this.render();
  }

  /** Подсветка элемента схемы при наведении на поле или ручку. */
  setHighlight(kind) {
    if (this.highlight === kind) return;
    this.highlight = kind;
    this.render();
  }

  layout() {
    const { box } = this.data;
    const L = Math.max(50, box.lengthMm);
    const W = Math.max(50, box.widthMm);
    const H = Math.max(10, box.heightMm);
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const hasHole = Math.round(box.holeCount) > 0;
    const freeze = this.drag?.freeze;

    const viewW = Math.max(60, width - VIEW_PAD.left - VIEW_PAD.right);
    // Место над разрезом: струна и колок могут подниматься выше корпуса.
    const riseMm = Math.max(
      Math.min(0.6 * H, Math.max(0, box.stringHeightMm ?? 12)),
      Math.max(0, box.pegHeightMm ?? 0),
    );
    // В десктопной панели высота подобрана под полную ширину. Если холст
    // всё же ниже (мобильная статичная раскладка), ужимаем обе проекции.
    const planPads = PLAN_PAD.top + PLAN_PAD.bottom;
    const rough = Math.max(
      0.05,
      (height - planPads - SECTION_PAD.bottom - 18 - SECTION_PAD.top)
        / (W + (H + riseMm) * SECTION_STRETCH_MIN),
    );
    const topSpaceAtRough = Math.max(SECTION_PAD.top, riseMm * rough * SECTION_STRETCH_MIN + 18);
    const fitScale = Math.max(
      0.05,
      (height - planPads - SECTION_PAD.bottom - topSpaceAtRough) / (W + H * SECTION_STRETCH_MIN),
    );
    const planScale = freeze?.planScale ?? Math.min(viewW / L, fitScale);
    const boxW = L * planScale;
    const boxH = W * planScale;
    const planBlockH = PLAN_PAD.top + boxH + PLAN_PAD.bottom;
    const planX0 = freeze?.planX0 ?? VIEW_PAD.left;

    const sectionScaleX = freeze?.secScaleX ?? planScale;
    const availableForSection = height - planBlockH;
    const fitStretch = availableForSection > 18
      ? (availableForSection - SECTION_PAD.bottom - 18) / ((H + riseMm) * sectionScaleX)
      : SECTION_STRETCH_MIN;
    const stretch = freeze?.secScaleY
      ? freeze.secScaleY / sectionScaleX
      : Math.min(SECTION_STRETCH_MAX, Math.max(SECTION_STRETCH_MIN, fitStretch));
    const sectionScaleY = freeze?.secScaleY ?? sectionScaleX * stretch;
    const sectionBoxW = L * sectionScaleX;
    const sectionBoxH = H * sectionScaleY;
    const stringRise = Math.min(sectionBoxH * 0.6, Math.max(6, (box.stringHeightMm ?? 12) * sectionScaleY));
    const pegRise = Math.max(0, box.pegHeightMm ?? 0) * sectionScaleY;
    const sectionTopSpace = Math.max(SECTION_PAD.top, Math.max(stringRise, pegRise) + 18);

    // Чертёж прижат к верху панели: план, под ним разрез, остаток — внизу.
    const planHeight = freeze?.planHeight ?? planBlockH;
    const planY0 = freeze?.planY0 ?? PLAN_PAD.top;
    const sectionAreaTop = planHeight;
    const sectionX0 = freeze?.secX0 ?? VIEW_PAD.left;
    const sectionY0 = freeze?.secY0 ?? sectionAreaTop + sectionTopSpace;

    const wallPx = Math.min(box.wallMm, W / 4, L / 4) * planScale;
    const wallMm = Math.min(box.wallMm, W / 4, L / 4);
    const innerX = planX0 + wallPx;
    const innerW = boxW - 2 * wallPx;
    const innerY = planY0 + wallPx;

    // точка колка в разрезе — нужна и для отрисовки, и для перетаскивания
    const sectionInnerX = sectionX0 + wallMm * sectionScaleX;
    const sectionInnerW = sectionBoxW - 2 * wallMm * sectionScaleX;
    const bridgeCenterX = sectionInnerX + sectionInnerW * 0.86;
    const bridgeW = Math.max(5, sectionBoxW * 0.008);
    const bridgeRight = bridgeCenterX + bridgeW / 2;
    const tailLimit = sectionInnerX + sectionInnerW - 2;
    const pinRun = Math.min((box.tailPinMm ?? 56) * sectionScaleX, tailLimit - bridgeRight);
    const pinX = bridgeRight + pinRun;
    const pinY = Math.max(6, Math.min(height - 6, sectionY0 - (box.pegHeightMm ?? 0) * sectionScaleY));

    const layout = {
      planHeight,
      hasHole,
      stringCount: this.data.stringCount ?? 30,
      plan: { scale: planScale, x0: planX0, y0: planY0, boxW, boxH, innerX, innerW, innerY },
      section: {
        scaleX: sectionScaleX,
        scaleY: sectionScaleY,
        x0: sectionX0,
        y0: sectionY0,
        boxW: sectionBoxW,
        boxH: sectionBoxH,
      },
      hole: {
        x: innerX + innerW * 0.31,
        y: planY0 + boxH / 2,
        r: Math.max(2, box.holeDiameterMm * planScale / 2),
      },
      pin: { x: pinX, y: pinY },
      bridge: { centerX: bridgeCenterX, width: bridgeW, right: bridgeRight },
    };
    this.layoutCache = layout;
    return layout;
  }

  render() {
    const canvas = this.canvas;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!this.data) return;

    const layout = this.layout();
    const { box, plate } = this.data;

    this.drawPlan(ctx, layout, box, plate);
    this.drawSection(ctx, layout, box, plate);

    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath();
    ctx.moveTo(12, layout.planHeight);
    ctx.lineTo(width - 12, layout.planHeight);
    ctx.stroke();

    this.drawHandles(ctx, layout);
    if (this.drag?.value) this.drawTooltip(ctx, this.drag);
  }

  drawPlan(ctx, layout, box, plate) {
    const { plan, hole, hasHole, stringCount } = layout;
    const { x0, y0, boxW, boxH, innerX, innerW, innerY } = plan;
    const wallMm = Math.min(box.wallMm, box.widthMm / 4, box.lengthMm / 4);
    const innerH = boxH - 2 * wallMm * plan.scale;
    const hot = (kind) => this.highlight === kind;
    const HOT = '#f7dca6';

    // струны с заданным шагом
    const count = Math.max(1, stringCount);
    const spacingPx = Math.max(1, (box.stringSpacingMm ?? 12) * plan.scale);
    const band = spacingPx * (count - 1);
    const fits = band <= innerH;
    const startY = innerY + (innerH - band) / 2;
    const stringsHot = hot('strings');
    if (stringsHot) {
      ctx.fillStyle = 'rgba(241,199,126,0.08)';
      ctx.fillRect(innerX, startY - 4, innerW, band + 8);
    }
    ctx.strokeStyle = stringsHot ? 'rgba(247,220,166,0.6)' : fits ? 'rgba(233,230,220,0.14)' : 'rgba(224,118,90,0.45)';
    ctx.lineWidth = stringsHot ? 0.9 : 0.6;
    for (let index = 0; index < count; index += 1) {
      const y = startY + index * spacingPx;
      ctx.beginPath();
      ctx.moveTo(innerX + innerW * 0.04, y);
      ctx.lineTo(innerX + innerW * 0.965, y);
      ctx.stroke();
    }

    // корпус
    ctx.fillStyle = 'rgba(255,255,255,0.02)';
    ctx.fillRect(x0, y0, boxW, boxH);
    ctx.strokeStyle = AMBER;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(x0, y0, boxW, boxH);

    const wallHot = hot('wall');
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = wallHot ? HOT : AMBER_SOFT;
    ctx.lineWidth = wallHot ? 1.8 : 1;
    ctx.strokeRect(innerX, innerY, innerW, innerH);
    ctx.setLineDash([]);

    // продольные рёбра: в плане видна их ширина b; под отверстием ребро обрезано
    const ribLayout = ribPositions(box.widthMm, box.wallMm ?? 0, box.ribSpacingMm ?? 120);
    const ribsHot = hot('ribs');
    const ribWidthPx = Math.max(2, (box.ribWidthMm ?? 20) * plan.scale);
    const centerY = innerY + innerH / 2;

    ribLayout.offsets.forEach((offsetMm) => {
      const y = centerY + offsetMm * plan.scale;
      const crossesHole = hasHole && Math.abs(y - hole.y) < hole.r + ribWidthPx / 2 + 1;

      const bar = (fromX, toX) => {
        if (toX - fromX < 3) return;
        if (ribsHot) {
          ctx.fillStyle = 'rgba(241,199,126,0.26)';
          ctx.fillRect(fromX - 1, y - ribWidthPx / 2 - 3, toX - fromX + 2, ribWidthPx + 6);
        }
        ctx.fillStyle = ribsHot ? HOT : 'rgba(214,178,120,0.4)';
        ctx.fillRect(fromX, y - ribWidthPx / 2, toX - fromX, ribWidthPx);
      };

      if (crossesHole) {
        bar(innerX + 2, hole.x - hole.r - 2);
        bar(hole.x + hole.r + 2, innerX + innerW - 2);
      } else {
        bar(innerX + 2, innerX + innerW - 2);
      }
    });

    // отверстия
    if (hasHole) {
      const holeHot = hot('hole');
      const holes = Math.max(1, Math.round(box.holeCount));
      for (let index = 0; index < holes; index += 1) {
        const offset = (index - (holes - 1) / 2) * (hole.r * 2.4);
        ctx.beginPath();
        ctx.arc(hole.x, hole.y + offset, hole.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(10,12,10,0.85)';
        ctx.fill();
        if (holeHot) {
          ctx.strokeStyle = 'rgba(241,199,126,0.25)';
          ctx.lineWidth = 9;
          ctx.stroke();
        }
        ctx.strokeStyle = holeHot ? HOT : AMBER;
        ctx.lineWidth = holeHot ? 2.2 : 1.2;
        ctx.stroke();
      }
    }

    // бридж и порожек
    const bridgeLength = Math.min(box.bridgeLengthMm, box.widthMm * 0.92);
    const bridgeX = innerX + innerW * 0.86;
    const bridgeTop = innerY + (innerH - bridgeLength * plan.scale) / 2;
    const bridgeHot = hot('bridge');
    if (bridgeHot) {
      ctx.fillStyle = 'rgba(241,199,126,0.28)';
      ctx.fillRect(bridgeX - 6, bridgeTop - 3, 12, bridgeLength * plan.scale + 6);
    }
    ctx.fillStyle = bridgeHot ? HOT : 'rgba(214,178,120,0.55)';
    ctx.fillRect(bridgeX - 3, bridgeTop, 6, bridgeLength * plan.scale);
    ctx.fillStyle = 'rgba(214,178,120,0.35)';
    ctx.fillRect(innerX + innerW * 0.04 - 2, innerY, 3, innerH);

    // размеры: только цифры, без выносных линий
    const lengthHot = hot('length');
    ctx.font = `${lengthHot ? '600' : '400'} 10px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    const dimY = y0 + boxH + 25;
    ctx.fillStyle = lengthHot ? HOT : TEXT;
    ctx.fillText(`${Math.round(box.lengthMm)} мм`, x0 + boxW / 2, dimY);
    ctx.save();
    ctx.translate(x0 - 18, y0 + boxH / 2);
    ctx.rotate(-Math.PI / 2);
    const widthHot = hot('width');
    ctx.font = `${widthHot ? '600' : '400'} 10px ui-monospace, monospace`;
    ctx.fillStyle = widthHot ? HOT : TEXT;
    ctx.fillText(`${Math.round(box.widthMm)} мм`, 0, 0);
    ctx.restore();

    ctx.fillStyle = TEXT;
    ctx.textAlign = 'left';
    ctx.fillText('план деки', 12, Math.max(14, y0 - 10));
  }

  drawSection(ctx, layout, box, plate) {
    const { section, planHeight, hasHole } = layout;
    const { x0, y0, boxW, boxH, scaleX, scaleY } = section;
    const hot = (kind) => this.highlight === kind;
    const HOT = '#f7dca6';
    const wall = Math.min(box.wallMm, box.widthMm / 4, box.lengthMm / 4);
    const plateThickness = plate.thicknessMm;

    const top = y0;
    const bottom = y0 + boxH;
    const innerX = x0 + wall * scaleX;
    const innerW = boxW - 2 * wall * scaleX;

    const wallHot = hot('wall');
    ctx.strokeStyle = wallHot ? HOT : AMBER;
    ctx.lineWidth = wallHot ? 2 : 1.4;
    ctx.beginPath();
    ctx.moveTo(x0, bottom);
    ctx.lineTo(x0 + boxW, bottom);
    ctx.stroke();
    ctx.fillStyle = wallHot ? 'rgba(247,220,166,0.5)' : 'rgba(214,178,120,0.22)';
    ctx.fillRect(x0, top, wall * scaleX, boxH);
    ctx.fillRect(x0 + boxW - wall * scaleX, top, wall * scaleX, boxH);
    ctx.strokeRect(x0, top, wall * scaleX, boxH);
    ctx.strokeRect(x0 + boxW - wall * scaleX, top, wall * scaleX, boxH);

    // дека: со звуковым отверстием или сплошная
    const topThickness = Math.max(3, plateThickness * scaleY);
    const holeWidth = hasHole ? box.holeDiameterMm * scaleX : 0;
    const holeX = innerX + innerW * 0.31;
    const plateHot = hot('plate');
    ctx.strokeStyle = plateHot ? HOT : AMBER;
    ctx.lineWidth = plateHot ? 2 : 1;
    ctx.fillStyle = plateHot ? 'rgba(247,220,166,0.85)' : 'rgba(214,178,120,0.68)';
    if (hasHole) {
      const leftW = Math.max(4, holeX - holeWidth / 2 - innerX);
      const rightW = Math.max(4, innerX + innerW - (holeX + holeWidth / 2));
      ctx.fillRect(innerX, top, leftW, topThickness);
      ctx.fillRect(holeX + holeWidth / 2, top, rightW, topThickness);
      ctx.strokeRect(innerX, top, leftW, topThickness);
      ctx.strokeRect(holeX + holeWidth / 2, top, rightW, topThickness);
    } else {
      ctx.fillRect(innerX, top, innerW, topThickness);
      ctx.strokeRect(innerX, top, innerW, topThickness);
    }

    // ребро в разрезе: видно, что h — это высота вниз от деки
    const ribsHot = hot('ribs');
    const ribHeightPx = Math.max(2, (box.ribHeightMm ?? 8) * scaleY);
    const ribTopY = top + topThickness;
    const interrupted = hasHole && ribsCrossHole(box) > 0;
    const ribFrom = innerX;
    const ribTo = innerX + innerW;
    const bar = (fromX, toX) => {
      if (toX - fromX < 3) return;
      if (ribsHot) {
        ctx.fillStyle = 'rgba(241,199,126,0.26)';
        ctx.fillRect(fromX - 3, ribTopY - 3, toX - fromX + 6, ribHeightPx + 6);
      }
      ctx.fillStyle = ribsHot ? HOT : 'rgba(214,178,120,0.38)';
      ctx.fillRect(fromX, ribTopY, toX - fromX, ribHeightPx);
    };
    if (interrupted) {
      bar(ribFrom, holeX - holeWidth / 2 - 2);
      bar(holeX + holeWidth / 2 + 2, ribTo);
    } else {
      bar(ribFrom, ribTo);
    }
    ctx.fillStyle = TEXT;
    ctx.textAlign = 'left';
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillText(`ребро h ${box.ribHeightMm} мм`, ribFrom + 6, ribTopY + ribHeightPx + 11);

    // струна: параллельно деке до бриджа, затем перегиб на заданный угол
    const nutX = innerX + innerW * 0.04;
    const bridgeX = innerX + innerW * 0.86;
    const stringY = top - Math.min(boxH * 0.6, Math.max(6, (box.stringHeightMm ?? 12) * scaleY));
    const bridgeWidth = Math.max(5, boxW * 0.008);
    const bridgeLeft = bridgeX - bridgeWidth / 2;
    const bridgeRight = bridgeX + bridgeWidth / 2;
    // Точка колка: её можно тянуть по вертикали, высота хранится в state.
    const pegMm = box.pegHeightMm ?? 0;
    const pinX = layout.pin.x;
    const tailY = layout.pin.y;
    const run = Math.max(1, pinX - bridgeRight);
    const screenSlope = (tailY - stringY) / run;

    // бридж и порожек как стойки от деки до струны
    const bridgeHot = hot('bridge');
    ctx.fillStyle = bridgeHot ? HOT : 'rgba(214,178,120,0.4)';
    ctx.strokeStyle = bridgeHot ? HOT : AMBER;
    ctx.lineWidth = bridgeHot ? 2 : 1;
    if (bridgeHot) {
      ctx.fillStyle = 'rgba(241,199,126,0.25)';
      ctx.fillRect(bridgeLeft - 5, stringY - 3, bridgeWidth + 10, top - stringY + 6);
    }
    ctx.fillStyle = bridgeHot ? HOT : 'rgba(214,178,120,0.4)';
    ctx.fillRect(bridgeLeft, stringY, bridgeWidth, top - stringY);
    ctx.strokeRect(bridgeLeft, stringY, bridgeWidth, top - stringY);
    ctx.fillRect(nutX - 1.5, stringY, 3, top - stringY);

    const stringHot = hot('stringHeight');
    ctx.strokeStyle = stringHot ? HOT : 'rgba(241,199,126,0.9)';
    ctx.lineWidth = stringHot ? 2.4 : 1.3;
    ctx.beginPath();
    ctx.moveTo(nutX, stringY);
    ctx.lineTo(bridgeLeft, stringY);
    ctx.lineTo(bridgeRight, stringY);
    ctx.lineTo(pinX, tailY);
    if (stringHot) {
      ctx.save();
      ctx.strokeStyle = 'rgba(241,199,126,0.22)';
      ctx.lineWidth = 9;
      ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = HOT;
      ctx.lineWidth = 2.4;
    }
    ctx.stroke();

    // штифт на клёце
    const pinHot = hot('pins');
    if (pinHot) {
      ctx.beginPath();
      ctx.arc(pinX, tailY, 7, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(241,199,126,0.25)';
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(pinX, tailY, pinHot ? 4 : 2.5, 0, Math.PI * 2);
    ctx.fillStyle = pinHot ? HOT : 'rgba(241,199,126,0.9)';
    ctx.fill();

    ctx.fillStyle = TEXT;
    ctx.textAlign = 'right';
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillText(`колок ${pegMm.toFixed(1)}`, pinX - 6, tailY - 8);
    ctx.textAlign = 'left';

    // угол перегиба: дуга между горизонталью и струной за бриджем
    const angleOk = box.breakAngleDeg >= 6 && box.breakAngleDeg <= 20;    const angleFar = box.breakAngleDeg < 3 || box.breakAngleDeg > 30;
    const angleTone = angleOk ? '#9dc38c' : angleFar ? '#e0765a' : '#e0b070';

    const arcRadius = Math.min(26, Math.max(14, run * 0.5));
    ctx.strokeStyle = angleOk ? 'rgba(157,195,140,0.55)' : angleFar ? 'rgba(224,118,90,0.7)' : 'rgba(224,176,112,0.7)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(bridgeRight, stringY);
    ctx.lineTo(bridgeRight + arcRadius + 10, stringY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(bridgeRight, stringY, arcRadius, 0, Math.atan(screenSlope));
    ctx.stroke();
    ctx.fillStyle = angleTone;
    ctx.textAlign = 'left';
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(`${box.breakAngleDeg.toFixed(1)}°`, bridgeRight + arcRadius + 12, stringY - 7);

    ctx.save();
    ctx.translate(x0 + boxW + 18, (top + bottom) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    const heightHot = hot('height');
    ctx.font = `${heightHot ? '600' : '400'} 10px ui-monospace, monospace`;
    ctx.fillStyle = heightHot ? HOT : TEXT;
    ctx.fillText(`${Math.round(box.heightMm)} мм`, 0, 0);
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(233,230,220,0.34)';
    ctx.font = '9px ui-monospace, monospace';
    const scaleLabelY = Math.min(this.canvas.clientHeight - 6, bottom + 24);
    ctx.fillText(`вертикальный масштаб ×${(scaleY / scaleX).toFixed(1)}`, innerX, scaleLabelY);

    ctx.fillStyle = TEXT;
    ctx.textAlign = 'left';
    ctx.font = '10px ui-monospace, monospace';
  }

  drawHandles(ctx, layout) {
    const { plan, section, hole, hasHole } = layout;
    const active = this.drag?.kind ?? this.hover;
    const grip = (x, y, horizontal, kind) => {
      ctx.fillStyle = active === kind ? HANDLE : 'rgba(241,199,126,0.45)';
      const w = horizontal ? 22 : 3;
      const h = horizontal ? 3 : 22;
      ctx.fillRect(x - w / 2, y - h / 2, w, h);
    };

    grip(plan.x0 + plan.boxW, plan.y0 + plan.boxH / 2, false, 'lengthMm');
    grip(plan.x0 + plan.boxW / 2, plan.y0 + plan.boxH, true, 'widthMm');
    grip(section.x0 + section.boxW / 2, section.y0 + section.boxH, true, 'heightMm');
    if (hasHole) {
      ctx.beginPath();
      ctx.arc(hole.x + hole.r, hole.y, 3, 0, Math.PI * 2);
      ctx.fillStyle = active === 'holeDiameterMm' ? HANDLE : 'rgba(241,199,126,0.45)';
      ctx.fill();
    }
  }

  drawTooltip(ctx, drag) {
    const point = drag.pointer ?? { x: 12, y: 12 };
    const label = `${drag.value} мм`;
    ctx.font = '11px ui-monospace, monospace';
    const textWidth = ctx.measureText(label).width;
    const x = Math.min(this.canvas.clientWidth - textWidth - 16, point.x + 12);
    const y = Math.max(18, point.y - 12);
    ctx.fillStyle = 'rgba(12,14,12,0.88)';
    ctx.fillRect(x - 6, y - 13, textWidth + 12, 19);
    ctx.strokeStyle = 'rgba(241,199,126,0.5)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 6, y - 13, textWidth + 12, 19);
    ctx.fillStyle = '#f1c77e';
    ctx.textAlign = 'left';
    ctx.fillText(label, x, y);
  }
}
