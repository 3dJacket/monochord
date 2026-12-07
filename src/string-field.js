import { clamp, noteLabel } from './physics.js';

/**
 * Игра наведением временно отключена; весь код «смычковых» голосов сохранён.
 * Чтобы вернуть: HOVER_PLAY_ENABLED = true, показать #hoverPlay в index.html
 * и вернуть фразу про наведение в .play-hint.
 */
const HOVER_PLAY_ENABLED = false;

/**
 * Оттяжка правой кнопкой временно отключена; код оттяжки и щипка на отпускание
 * сохранён целиком. Чтобы вернуть: RMB_PULL_ENABLED = true и вернуть пункт «ПКМ»
 * в .play-hint и README.
 */
const RMB_PULL_ENABLED = false;

// Быстрый пронос не должен сыпать десятки щипков подряд: ограничиваем частоту
// и слегка смягчаем силу. Медленный проход по струнам звучит как раньше.
const SWEEP_MIN_GAP_MS = 32;
const SWEEP_MAX_VELOCITY = 0.85;

export class StringField {
  constructor(canvas, callbacks) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.callbacks = callbacks;
    this.state = null;
    this.calculations = [];
    this.selected = 0;
    this.audioReady = false;
    this.pointerDown = false;
    this.pull = null;
    this.hoverIndex = null;
    this.lastIndex = null;
    this.lastPointer = null;
    this.lastSweepAt = 0;
    this.pendingSweep = null;
    this.sweepTimer = null;
    this.cursor = null;
    this.animations = new Map();
    this.layout = { left: 96, right: 72, top: 32, bottom: 18 };

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement);
    this.bindEvents();
    this.resize();
    this.draw();
  }

  setState(state, calculations) {
    this.state = state;
    this.calculations = calculations;
    this.count = calculations?.length || 0;
    this.staticDirty = true;
  }

  setSelected(index) {
    this.selected = index;
    this.staticDirty = true;
  }

  setAudioReady(ready) {
    this.audioReady = ready;
  }

  setColorMode(enabled) {
    this.colorMode = Boolean(enabled);
  }

  /** Цвет струны по натяжению: синий — слабо, зелёный — рабочие 70 Н, красный — перегруз. */
  tensionColor(tension) {
    const stops = [
      [20, [74, 95, 122]],
      [70, [111, 143, 106]],
      [110, [201, 162, 78]],
      [140, [192, 86, 63]],
    ];
    const value = clamp(tension, 20, 140);
    for (let index = 1; index < stops.length; index += 1) {
      if (value <= stops[index][0]) {
        const [valueA, colorA] = stops[index - 1];
        const [valueB, colorB] = stops[index];
        const ratio = (value - valueA) / (valueB - valueA);
        const channels = colorA.map((channel, channelIndex) => Math.round(channel + (colorB[channelIndex] - channel) * ratio));
        return `rgb(${channels[0]},${channels[1]},${channels[2]})`;
      }
    }
    return 'rgb(192,86,63)';
  }

  animatePluck(index, velocity) {
    this.animations.set(index, { start: performance.now(), velocity });
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.width = Math.max(320, rect.width);
    this.height = Math.max(480, rect.height);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.context.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.dpr = dpr;
    this.staticDirty = true;
  }

  /** Статический слой (подписи, частоты, рамка) рисуется только при изменениях. */
  ensureStatic() {
    if (!this.staticCanvas) {
      this.staticCanvas = document.createElement('canvas');
      this.staticContext = this.staticCanvas.getContext('2d');
    }
    const dpr = this.dpr || 1;
    const width = Math.round(this.width * dpr);
    const height = Math.round(this.height * dpr);
    if (this.staticCanvas.width !== width || this.staticCanvas.height !== height) {
      this.staticCanvas.width = width;
      this.staticCanvas.height = height;
      this.staticDirty = true;
    }
    if (!this.staticDirty) return;
    this.renderStatic();
    this.staticDirty = false;
  }

  renderStatic() {
    const ctx = this.staticContext;
    if (!ctx) return;
    const { left, right, top, bottom } = this.layout;
    const stringRight = this.width - right;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    ctx.fillRect(left, top - 12, stringRight - left, this.height - top - bottom + 24);

    ctx.strokeStyle = 'rgba(218,183,119,0.42)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left, top - 12);
    ctx.lineTo(left, this.height - bottom + 12);
    ctx.moveTo(stringRight, top - 12);
    ctx.lineTo(stringRight, this.height - bottom + 12);
    ctx.stroke();

    const rowHeight = (this.height - top - bottom) / Math.max(1, (this.count || 30) - 1);
    for (let index = 0; index < (this.count || 0); index += 1) {
      const string = this.state?.strings[index];
      if (!string) break;
      const calculation = this.calculations[index];
      const y = this.rowY(index);
      const selected = index === this.selected;

      if (selected) {
        ctx.fillStyle = 'rgba(215,169,88,0.09)';
        ctx.fillRect(8, y - rowHeight * 0.47, this.width - 16, rowHeight * 0.94);
      }

      const labelSize = (this.count || 0) > 32 ? 9.5 : 11;
      ctx.font = `${selected ? '600' : '400'} ${labelSize}px ui-monospace, SFMono-Regular, Consolas, monospace`;
      ctx.textBaseline = 'middle';
      ctx.fillStyle = selected ? '#f1c77e' : 'rgba(235,229,215,0.72)';
      ctx.textAlign = 'left';
      ctx.fillText(`${String(index + 1).padStart(2, '0')}  ${noteLabel(string)}`, 15, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = selected ? 'rgba(241,199,126,0.82)' : 'rgba(235,229,215,0.42)';
      ctx.fillText(calculation ? `${calculation.frequency.toFixed(1)} Hz` : '', this.width - 12, y);
    }
  }

  rowY(index) {
    const { top, bottom } = this.layout;
    const usable = this.height - top - bottom;
    const count = this.count || 30;
    if (count <= 1) return top + usable / 2;
    return top + (count - 1 - index) * usable / (count - 1);
  }

  hitTest(x, y) {
    if (!this.state) return null;
    const usable = this.height - this.layout.top - this.layout.bottom;
    if (y < this.layout.top - usable / 58 || y > this.height - this.layout.bottom + usable / 58) return null;
    const count = this.count || 30;
    if (count <= 1) return 0;
    const index = Math.round((count - 1) - (y - this.layout.top) * (count - 1) / usable);
    return clamp(index, 0, count - 1);
  }

  bindEvents() {
    this.canvas.addEventListener('pointerdown', (event) => {
      const point = this.eventPoint(event);
      const index = this.hitTest(point.x, point.y);
      if (index === null) return;
      if (event.button === 2 && !RMB_PULL_ENABLED) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      this.pointerDown = true;
      this.cursor = point;
      this.lastIndex = index;
      this.lastPointer = { ...point, time: event.timeStamp };
      this.callbacks.onSelect(index);
      if (event.button === 2) {
        // Правая кнопка — оттяжка: щипок сработает на отпускание.
        this.pull = { index, x: point.x, offset: 0 };
      } else {
        // Левая — «медиатор»: щипок в точке нажатия, дальше щиплем при проходе.
        if (this.hoverIndex !== null) {
          this.callbacks.onHoverLeave?.(this.hoverIndex);
          this.hoverIndex = null;
        }
        this.clearSweepQueue();
        this.lastSweepAt = performance.now();
        this.triggerPluck(index, point, 0.72, event.timeStamp);
      }
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // Синтетические и некоторые перьевые указатели не поддерживают захват.
      }
    });

    this.canvas.addEventListener('pointermove', (event) => {
      const point = this.eventPoint(event);
      this.cursor = point;

      if (this.pull) {
        this.pull.x = point.x;
        this.pull.offset = clamp(point.y - this.rowY(this.pull.index), -18, 18);
        return;
      }

      const index = this.hitTest(point.x, point.y);
      if (index === null) {
        this.clearSweepQueue();
        if (this.hoverIndex !== null) {
          this.callbacks.onHoverLeave?.(this.hoverIndex);
          this.hoverIndex = null;
        }
        this.lastIndex = null;
        this.exciteIndex = null;
        this.lastPointer = { ...point, time: event.timeStamp };
        return;
      }

      const previous = this.lastPointer;
      const elapsed = Math.max(4, event.timeStamp - (previous?.time ?? event.timeStamp - 16));
      const distance = previous ? Math.hypot(point.x - previous.x, point.y - previous.y) : 10;
      const speed = distance / elapsed;
      const strength = clamp(0.18 + speed * 0.62, 0.12, 1);

      // С зажатой ЛКМ — ведём по струнам и щиплем каждую пройденную.
      // Быстрый пронос ограничен по частоте, чтобы не было очереди щипков.
      if (this.pointerDown) {
        if (index !== this.lastIndex) {
          // Диапазон силы проноса выровнен с кнопкой «Провести по всем» (0.55–0.85),
          // чтобы мышь не звучала заметно тише автоматического прохода.
          const sweepVelocity = clamp(0.52 + speed * 0.34, 0.50, SWEEP_MAX_VELOCITY);
          this.queueSweepPluck(index, point, sweepVelocity, event.timeStamp);
        }
        this.lastIndex = index;
        this.lastPointer = { ...point, time: event.timeStamp };
        return;
      }

      if (index !== this.hoverIndex) {
        if (this.hoverIndex !== null) this.callbacks.onHoverLeave?.(this.hoverIndex);
        this.hoverIndex = index;
      }

      if (HOVER_PLAY_ENABLED && this.state?.hoverPlay && this.audioReady) {
        this.triggerExcite(index, point, strength, event.timeStamp);
      }

      this.lastIndex = index;
      this.lastPointer = { ...point, time: event.timeStamp };
    });

    const release = (event) => {
      const pull = this.pull;
      this.pull = null;
      this.pointerDown = false;
      this.clearSweepQueue();
      try {
        if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
      } catch {
        // noop
      }
      if (!pull) return;

      const offset = Math.abs(pull.offset);
      const velocity = clamp(0.22 + offset / 18 * 0.78, 0.22, 1);
      this.triggerPluck(pull.index, { x: pull.x, y: this.rowY(pull.index) }, velocity, event.timeStamp);
    };
    this.canvas.addEventListener('pointerup', release);
    this.canvas.addEventListener('pointercancel', release);
    this.canvas.addEventListener('pointerleave', () => {
      this.clearSweepQueue();
      if (this.pull) return;
      if (this.hoverIndex !== null) {
        this.callbacks.onHoverLeave?.(this.hoverIndex);
        this.hoverIndex = null;
      }
      if (!this.pointerDown) {
        this.cursor = null;
        this.lastIndex = null;
      }
    });
    this.canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  clearSweepQueue() {
    if (this.sweepTimer) clearTimeout(this.sweepTimer);
    this.sweepTimer = null;
    this.pendingSweep = null;
  }

  /**
   * Щипок при проносе с зажатой ЛКМ. Если двигать мышью слишком быстро,
   * щипки не успевают отзвучать и превращаются в резкую очередь — поэтому
   * здесь ограничение ~30 щипков в секунду. Последняя струна под курсором
   * всё равно звучит: отложенный щипок срабатывает таймером.
   */
  queueSweepPluck(index, point, velocity, time) {
    const now = performance.now();
    const elapsed = now - (this.lastSweepAt || 0);
    if (elapsed >= SWEEP_MIN_GAP_MS) {
      if (this.sweepTimer) clearTimeout(this.sweepTimer);
      this.sweepTimer = null;
      this.pendingSweep = null;
      this.triggerPluck(index, point, velocity, time);
      this.lastSweepAt = now;
      return;
    }

    this.pendingSweep = { index, point: { ...point }, velocity };
    if (this.sweepTimer) return;

    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      const pending = this.pendingSweep;
      if (!pending || !this.pointerDown) return;
      this.pendingSweep = null;
      this.triggerPluck(pending.index, pending.point, pending.velocity, performance.now());
      this.lastSweepAt = performance.now();
    }, SWEEP_MIN_GAP_MS - elapsed);
  }

  triggerPluck(index, point, velocity, time) {
    const position = clamp(
      (point.x - this.layout.left) / (this.width - this.layout.left - this.layout.right),
      0.05,
      0.95,
    );
    this.animatePluck(index, velocity);
    this.callbacks.onPluck(index, velocity, position, time);
  }

  /** Возбуждение наведением: не чаще 45 мс на одну струну. */
  triggerExcite(index, point, strength, time) {
    if (this.exciteIndex === index && time - (this.exciteTime ?? 0) < 45) return;
    this.exciteIndex = index;
    this.exciteTime = time;
    if (strength > 0.28) this.animatePluck(index, strength * 0.45);
    const position = clamp(
      (point.x - this.layout.left) / (this.width - this.layout.left - this.layout.right),
      0.05,
      0.95,
    );
    this.callbacks.onExcite?.(index, strength, position, time);
  }

  eventPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  draw() {
    const ctx = this.context;
    if (!ctx || !this.width) return;
    if (!this.state) {
      ctx.clearRect(0, 0, this.width, this.height);
      requestAnimationFrame(() => this.draw());
      return;
    }

    this.ensureStatic();
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.drawImage(this.staticCanvas, 0, 0, this.width, this.height);

    const { left, right } = this.layout;
    const stringRight = this.width - right;
    const now = performance.now();

    const count = this.count || 0;
    for (let index = 0; index < count; index += 1) {
      const string = this.state.strings[index];
      const y = this.rowY(index);
      const selected = index === this.selected;
      const animation = this.animations.get(index);
      const elapsed = animation ? now - animation.start : Infinity;

      const lineWidth = clamp(string.diameterMm * 2.2, 0.65, 3.6);
      ctx.lineWidth = lineWidth;
      if (this.colorMode) {
        ctx.strokeStyle = this.tensionColor(this.calculations[index]?.tension ?? 0);
      } else if (selected) {
        ctx.strokeStyle = '#efc475';
      } else {
        ctx.strokeStyle = `rgba(225,210,177,${0.42 + Math.min(string.diameterMm, 1) * 0.35})`;
      }
      ctx.beginPath();

      if (this.pull && this.pull.index === index) {
        const grabX = clamp(this.pull.x, left + 6, stringRight - 6);
        ctx.moveTo(left, y);
        ctx.lineTo(grabX, y + this.pull.offset);
        ctx.lineTo(stringRight, y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(grabX, y + this.pull.offset, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(241,199,126,0.85)';
        ctx.fill();
        continue;
      }

      if (elapsed < 1100) {
        const envelope = Math.exp(-elapsed / 330) * animation.velocity;
        const oscillation = Math.cos(elapsed * 0.052) * envelope;
        const segments = 52;
        for (let segment = 0; segment <= segments; segment += 1) {
          const ratio = segment / segments;
          const x = left + ratio * (stringRight - left);
          const displacement = Math.sin(Math.PI * ratio) * Math.sin(3 * Math.PI * ratio) * oscillation * 7;
          if (segment === 0) ctx.moveTo(x, y + displacement);
          else ctx.lineTo(x, y + displacement);
        }
      } else {
        this.animations.delete(index);
        ctx.moveTo(left, y);
        ctx.lineTo(stringRight, y);
      }
      ctx.stroke();
    }

    if (this.cursor) {
      ctx.beginPath();
      ctx.arc(this.cursor.x, this.cursor.y, this.pointerDown ? 9 : 7, 0, Math.PI * 2);
      ctx.fillStyle = this.pointerDown ? 'rgba(241,199,126,0.22)' : 'rgba(241,199,126,0.12)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(241,199,126,0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    requestAnimationFrame(() => this.draw());
  }
}
