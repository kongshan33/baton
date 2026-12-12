import { useEffect, useRef } from 'react';
import { useMotion } from '../hooks/useMotion';
import s from './Hero.module.css';

// A small, local, animated colour field. The rim curves the bands around the sphere.
const palette = [
  [163, 38, 9],
  [217, 50, 5],
  [251, 75, 15],
  [255, 128, 52],
  [255, 177, 96],
  [255, 207, 135],
  [255, 229, 173],
];
const size = 56;
const surface = Array.from({ length: size * size }, (_, i) => {
  const x = (((i % size) + 0.5) / size) * 2 - 1;
  const y = ((Math.floor(i / size) + 0.5) / size) * 2 - 1;
  const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
  return { x, y, z };
});

function paint(frame: ImageData, t: number) {
  const { sin, cos } = Math;
  const tilt = 0.68 + 0.44 * sin(t * 0.69);
  const ca = cos(tilt),
    sa = sin(tilt);
  for (let i = 0; i < surface.length; i++) {
    const { x, y, z } = surface[i];
    if (!z) continue;
    const u = x * ca - y * sa;
    const v = y * ca + x * sa;
    const bend = 0.38 * sin(3 * v + t * 1.35) + 0.25 * cos(6 * z - t * 0.86);
    const light =
      0.49 +
      0.29 * u -
      0.09 * y +
      0.13 * sin(4.2 * u + 2.6 * z + bend + t * 1.3) +
      0.13 * sin(3.2 * v - 2 * u + bend - t) +
      0.045 * sin(8 * u + 5 * bend - 3 * z + t * 0.73) +
      0.17 * (1 - z) * cos(8 * z + 2 * t);
    const value = Math.max(0, Math.min(5.999, light * 6));
    const k = Math.floor(value);
    for (let c = 0; c < 3; c++) {
      frame.data[i * 4 + c] = palette[k][c] + (palette[k + 1][c] - palette[k][c]) * (value - k);
    }
    frame.data[i * 4 + 3] = 255;
  }
}

export function GoalOrb() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const motion = useMotion();
  useEffect(() => {
    const element = canvas.current;
    if (!element || !motion || !window.CanvasRenderingContext2D || !window.IntersectionObserver)
      return;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    const frame = ctx.createImageData(size, size);
    let id = 0;
    let last = -Infinity;
    function draw(time: number) {
      if (time - last >= 40) {
        paint(frame, time * 0.001);
        ctx?.putImageData(frame, 0, 0);
        last = time;
      }
      id = requestAnimationFrame(draw);
    }
    const observer = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(id);
      if (entry.isIntersecting) id = requestAnimationFrame(draw);
    });
    observer.observe(element);
    return () => {
      cancelAnimationFrame(id);
      observer.disconnect();
      ctx.clearRect(0, 0, size, size);
    };
  }, [motion]);
  return (
    <span className={s.orb} aria-hidden="true">
      <canvas ref={canvas} width={size} height={size} />
    </span>
  );
}
