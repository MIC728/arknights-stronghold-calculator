import { localAssets } from './local-assets.ts';

const UI_IMAGES = Object.values(localAssets.art);

function loadImage(src: string): Promise<void> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      if (typeof image.decode === 'function') {
        image.decode().then(() => resolve(), () => resolve());
      } else {
        resolve();
      }
    };
    image.onerror = () => resolve();
    image.src = src;
  });
}

let resolveReady!: () => void;
const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
let started = false;

/** Start fetching/decoding the operator/equipment/covenant UI atlases. */
export function preloadBootAssets(): Promise<void> {
  if (!UI_IMAGES.length) return Promise.resolve();
  if (!started) {
    started = true;
    // A failed/blocked image must not trap the user behind the boot screen.
    void Promise.race([
      Promise.all(UI_IMAGES.map(loadImage)),
      new Promise<void>((resolve) => window.setTimeout(resolve, 15_000)),
    ]).finally(resolveReady);
  }
  return ready;
}

/** Resolves after the first-screen UI atlases are decoded (or timed out). */
export function waitForBootAssets(): Promise<void> {
  return preloadBootAssets();
}

/** Hide the static boot layer after React has painted underneath it. */
export function hideBoot(): void {
  const boot = document.getElementById('boot');
  if (!boot) return;
  boot.classList.add('boot-done');
  window.setTimeout(() => boot.remove(), 240);
}
