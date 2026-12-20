import type { Quality } from './renderer';
import { DEFAULT_AIDS, type AidSettings, type AidToggle } from './aids';
import { CONFIG } from './config';
import { SteerInput } from './input';

const BEST_KEY = 'wall-glider.best';
const QUALITY_KEY = 'wall-glider.quality';
const AIDS_KEY = 'wall-glider.aids';

function readAids(): AidSettings {
  try {
    const saved = JSON.parse(readStorage(AIDS_KEY) ?? 'null') as Partial<AidSettings> | null;
    return { ...DEFAULT_AIDS, ...(saved ?? {}) };
  } catch {
    return { ...DEFAULT_AIDS };
  }
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable (private mode etc.): the value just isn't remembered */
  }
}

/** DOM overlay: score, best score, menu and game-over card, mode buttons, free-flight readout, quality toggle. */
export class Hud {
  private scoreEl = document.getElementById('score')!;
  private bestEl = document.getElementById('best')!;
  private readoutEl = document.getElementById('readout')!;
  private exitBtn = document.getElementById('exit') as HTMLButtonElement;
  private overlay = document.getElementById('overlay')!;
  private title = this.overlay.querySelector('h1')!;
  private sub = document.getElementById('overlay-sub')!;
  private cta = document.getElementById('overlay-cta')!;
  private qualityBtn = document.getElementById('quality') as HTMLButtonElement;
  /** Best score is kept per game preset (classic keeps the original key, so old records carry over). */
  private bestKey = BEST_KEY;
  best = Number(readStorage(BEST_KEY) ?? 0) || 0;

  setBestFor(preset: 'classic' | 'fast'): void {
    this.bestKey = preset === 'classic' ? BEST_KEY : `${BEST_KEY}.${preset}`;
    this.best = Number(readStorage(this.bestKey) ?? 0) || 0;
    this.renderBest();
  }

  /** Current flight-aid toggles (saved per browser). */
  readonly aids: AidSettings = readAids();
  private aidsBtn = document.getElementById('aids') as HTMLButtonElement;
  private aidsPanel = document.getElementById('aids-panel')!;

  onQualityChange: ((q: Quality) => void) | null = null;
  onControlsChange: (() => void) | null = null;
  onTunnel: (() => void) | null = null;
  onFast: (() => void) | null = null;
  onFree: (() => void) | null = null;
  onSky: (() => void) | null = null;
  onExit: (() => void) | null = null;

  constructor() {
    const button = (el: HTMLElement, fn: () => void) => {
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
    };
    button(this.qualityBtn, () => {
      const q: Quality = this.qualityBtn.textContent === 'HI' ? 'low' : 'high';
      this.setQualityLabel(q);
      writeStorage(QUALITY_KEY, q);
      this.onQualityChange?.(q);
    });
    button(document.getElementById('mode-tunnel')!, () => this.onTunnel?.());
    button(document.getElementById('mode-fast')!, () => this.onFast?.());
    button(document.getElementById('mode-free')!, () => this.onFree?.());
    button(document.getElementById('mode-sky')!, () => this.onSky?.());
    button(this.exitBtn, () => this.onExit?.());

    // Aids panel: the button opens/closes it; each checkbox toggles one aid.
    button(this.aidsBtn, () => this.setAidsPanel(this.aidsPanel.hidden !== false));
    this.aidsPanel.addEventListener('pointerdown', (e) => e.stopPropagation());
    const boxes: [AidToggle, string][] = [
      ['shadow', 'aid-shadow'],
      ['rim', 'aid-rim'],
      ['arcs', 'aid-arcs'],
      ['headlight', 'aid-headlight'],
      ['heat', 'aid-heat'],
      ['dust', 'aid-dust'],
      ['markers', 'aid-markers'],
      ['forgiving', 'aid-forgiving'],
    ];
    for (const [key, id] of boxes) {
      const box = document.getElementById(id) as HTMLInputElement;
      box.checked = this.aids[key];
      box.addEventListener('change', () => {
        this.aids[key] = box.checked;
        writeStorage(AIDS_KEY, JSON.stringify(this.aids));
      });
    }

    // Control scheme radios.
    for (const scheme of ['steer', 'rollpitch'] as const) {
      const radio = document.getElementById(`ctl-${scheme}`) as HTMLInputElement;
      radio.checked = this.aids.controls === scheme;
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        this.aids.controls = scheme;
        writeStorage(AIDS_KEY, JSON.stringify(this.aids));
        this.onControlsChange?.();
      });
    }

    // Shadow distance slider.
    const slider = document.getElementById('aid-shadow-distance') as HTMLInputElement;
    const sliderValue = document.getElementById('aid-shadow-distance-value')!;
    slider.min = String(CONFIG.aids.shadowDistanceMin);
    slider.max = String(CONFIG.aids.shadowDistanceMax);
    slider.value = String(this.aids.shadowDistance);
    const showDistance = () => (sliderValue.textContent = `${this.aids.shadowDistance} m`);
    showDistance();
    slider.addEventListener('input', () => {
      this.aids.shadowDistance = Number(slider.value);
      showDistance();
      writeStorage(AIDS_KEY, JSON.stringify(this.aids));
    });
    this.renderBest();
  }

  setAidsPanel(open: boolean): void {
    this.aidsPanel.hidden = !open;
    this.aidsBtn.setAttribute('aria-expanded', String(open));
  }

  savedQuality(): Quality {
    return readStorage(QUALITY_KEY) === 'low' ? 'low' : 'high';
  }

  setQualityLabel(q: Quality): void {
    this.qualityBtn.textContent = q === 'high' ? 'HI' : 'LO';
  }

  /**
   * `style`: 'double' for a boosted pass (bigger, violet), 'bonus' for a bonus gap (biggest, gold).
   */
  setScore(n: number, bump = false, style: 'normal' | 'double' | 'bonus' = 'normal'): void {
    this.scoreEl.textContent = String(n);
    if (bump) {
      const cls = style === 'normal' ? 'bump' : `bump-${style}`;
      this.scoreEl.classList.remove('bump', 'bump-double', 'bump-bonus');
      void this.scoreEl.offsetWidth;
      this.scoreEl.classList.add(cls);
      setTimeout(() => this.scoreEl.classList.remove(cls), style === 'normal' ? 120 : style === 'double' ? 260 : 420);
    }
  }

  private showScore(visible: boolean): void {
    this.scoreEl.style.visibility = visible ? 'visible' : 'hidden';
    this.bestEl.hidden = !visible;
  }

  showTitle(): void {
    this.title.textContent = 'WALL GLIDER';
    if (SteerInput.isDesktop()) {
      this.sub.textContent = 'Slide on the trackpad (or arrow keys / WASD) to steer. Shift to boost. Esc for the menu.';
      this.cta.textContent = 'Press Space to start';
    } else {
      this.sub.textContent = 'Drag to steer. Fly through the gaps. Double-tap to boost.';
      this.cta.textContent = 'Tap to start';
    }
    this.overlay.classList.add('visible');
    this.showScore(false);
    this.setFreeFlight(false);
  }

  showGameOver(score: number): void {
    const isBest = score > this.best;
    if (isBest) {
      this.best = score;
      writeStorage(this.bestKey, String(score));
      this.renderBest();
    }
    this.title.textContent = isBest && score > 0 ? 'NEW BEST' : 'CRASHED';
    this.sub.textContent = `Score ${score}  ·  Best ${this.best}`;
    this.cta.textContent = SteerInput.isDesktop() ? 'Press Space to retry' : 'Tap to retry';
    this.overlay.classList.add('visible');
  }

  hideOverlay(): void {
    this.overlay.classList.remove('visible');
  }

  /** Tunnel run: score visible. */
  showRun(): void {
    this.hideOverlay();
    this.setFreeFlight(false);
    this.showScore(true);
  }

  /** Free flight: no score; heading readout and a way back to the menu. */
  showFreeFlight(): void {
    this.hideOverlay();
    this.showScore(false);
    this.setFreeFlight(true);
  }

  setReadout(text: string): void {
    this.readoutEl.textContent = text;
  }

  private setFreeFlight(on: boolean): void {
    this.readoutEl.hidden = !on;
    this.exitBtn.hidden = !on;
  }

  private renderBest(): void {
    this.bestEl.textContent = this.best > 0 ? `Best ${this.best}` : '';
  }
}
