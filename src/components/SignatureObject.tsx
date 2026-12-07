/**
 * シグネチャー物体の描画（依存なしの 2D キャンバス。面を奥から塗る）。
 * ゆっくり自転し、ドラッグで回せる。動きを減らす設定の端末では自転しない。
 */
import { useEffect, useMemo, useRef } from 'react';
import { buildMesh, type SignatureParams } from '../lib/signature';

function parseColor(s: string, fallback: [number, number, number]): [number, number, number] {
  const m = s.trim().match(/^#([0-9a-f]{6})$/i);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
  const r = s.match(/rgba?\(([^)]+)\)/);
  if (r) {
    const p = r[1].split(/[ ,/]+/).map(Number);
    if (p.length >= 3 && p.slice(0, 3).every(Number.isFinite)) return [p[0], p[1], p[2]];
  }
  return fallback;
}

export function SignatureObject({ params, size = 260 }: { params: SignatureParams; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const mesh = useMemo(() => buildMesh(params), [params]);

  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.round(size * dpr);
    cv.width = px;
    cv.height = px;
    const css = getComputedStyle(cv);
    const accent = parseColor(css.getPropertyValue('--accent'), [200, 240, 80]);
    const low: [number, number, number] = [255, 86, 72];
    // 定着率 60% 以下は赤、95% 以上はアクセント色
    const t = Math.max(0, Math.min(1, (params.retention - 0.6) / 0.35));
    const base = accent.map((c, i) => low[i] + (c - low[i]) * t);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const { positions, indices } = mesh;
    const nv = positions.length / 3;
    const nf = indices.length / 3;
    const tx = new Float32Array(nv * 3);
    const depth = new Float32Array(nf);
    const order = new Uint32Array(nf);
    let yaw = params.seed[2] * 6.28;
    let pitch = 0.35;
    let vy = reduce ? 0 : 0.5;
    let drag: { x: number; y: number } | null = null;
    let raf = 0;
    let last = performance.now();
    let dirty = true;

    const draw = () => {
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
      for (let i = 0; i < nv; i++) {
        const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
        const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
        tx[i * 3] = x1;
        tx[i * 3 + 1] = y * cp - z1 * sp;
        tx[i * 3 + 2] = y * sp + z1 * cp;
      }
      for (let f = 0; f < nf; f++) {
        depth[f] = tx[indices[f * 3] * 3 + 2] + tx[indices[f * 3 + 1] * 3 + 2] + tx[indices[f * 3 + 2] * 3 + 2];
        order[f] = f;
      }
      order.sort((a, b) => depth[a] - depth[b]);
      ctx.clearRect(0, 0, px, px);
      const s = px * 0.4;
      const c = px / 2;
      for (let k = 0; k < nf; k++) {
        const f = order[k];
        const a = indices[f * 3] * 3, b = indices[f * 3 + 1] * 3, d = indices[f * 3 + 2] * 3;
        const ux = tx[b] - tx[a], uy = tx[b + 1] - tx[a + 1], uz = tx[b + 2] - tx[a + 2];
        const wx = tx[d] - tx[a], wy = tx[d + 1] - tx[a + 1], wz = tx[d + 2] - tx[a + 2];
        let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len; ny /= len; nz /= len;
        if (nz < 0) continue; // 裏向きの面は描かない
        // 左上手前からの光＋ふちの明るさ
        const diff = Math.max(0, nx * -0.45 + ny * 0.6 + nz * 0.66);
        const rim = Math.pow(1 - nz, 3) * 0.5;
        const l = 0.16 + 0.84 * diff;
        const col = `rgb(${Math.min(255, base[0] * l + 255 * rim) | 0},${Math.min(255, base[1] * l + 255 * rim) | 0},${Math.min(255, base[2] * l + 255 * rim) | 0})`;
        ctx.fillStyle = col;
        ctx.strokeStyle = col;
        ctx.lineWidth = dpr * 0.6;
        ctx.beginPath();
        ctx.moveTo(c + tx[a] * s, c - tx[a + 1] * s);
        ctx.lineTo(c + tx[b] * s, c - tx[b + 1] * s);
        ctx.lineTo(c + tx[d] * s, c - tx[d + 1] * s);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!drag && vy !== 0) {
        yaw += vy * dt;
        dirty = true;
      }
      if (dirty) {
        draw();
        dirty = false;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const down = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY };
      cv.setPointerCapture?.(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      yaw += (e.clientX - drag.x) * 0.012;
      pitch = Math.max(-1.3, Math.min(1.3, pitch + (e.clientY - drag.y) * 0.012));
      drag = { x: e.clientX, y: e.clientY };
      dirty = true;
    };
    const up = () => (drag = null);
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    return () => {
      cancelAnimationFrame(raf);
      cv.removeEventListener('pointerdown', down);
      cv.removeEventListener('pointermove', move);
      cv.removeEventListener('pointerup', up);
      cv.removeEventListener('pointercancel', up);
    };
  }, [mesh, params, size]);

  return <canvas ref={ref} className="signature-canvas" style={{ width: size, height: size }} aria-hidden />;
}
