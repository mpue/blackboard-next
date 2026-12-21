// Physical layer stack (copper and dielectric thicknesses) and the trace
// impedance it gives: microstrip on the outer layers, stripline between two
// planes on the inner layers, each against the neighbouring copper layers as
// reference planes. All lengths in board units unless noted.

import type { Dielectric, Doc, Stackup } from '../model/types.ts';
import { mm } from './units.ts';

export const ER_CORE = 4.6;
export const ER_PREPREG = 4.4;
/** 1 oz and ½ oz copper */
export const OUTER_COPPER = mm(0.035);
export const INNER_COPPER = mm(0.0175);
export const MASK = mm(0.015);

/** Finished thickness of a default stack: 1.6 mm, thicker for many layers. */
export function defaultThickness(count: number): number {
  return mm(count <= 8 ? 1.6 : count <= 12 ? 2.0 : 2.4);
}

/**
 * Default stack for `count` copper layers: one core on two layers; else prepreg
 * at the outer layers and between core pairs, cores between (like the stacks of
 * hobby board houses: 4 layers 0.2 mm prepreg, 1.1 mm core).
 */
export function defaultStackup(count: number): Stackup {
  const n = Math.max(1, count);
  const copper = n === 1 ? OUTER_COPPER : 2 * OUTER_COPPER + (n - 2) * INNER_COPPER;
  const avail = defaultThickness(n) - copper;
  const dielectrics: Dielectric[] = [];
  if (n === 2) dielectrics.push({ kind: 'core', thickness: avail, er: ER_CORE, material: 'FR-4' });
  else if (n > 2) {
    const prepregs = n / 2;
    const cores = n / 2 - 1;
    const pp = Math.min(mm(0.2), (avail * 0.5) / prepregs);
    const core = (avail - prepregs * pp) / cores;
    for (let i = 0; i < n - 1; i++) {
      dielectrics.push(i % 2 === 0 ? { kind: 'prepreg', thickness: pp, er: ER_PREPREG, material: '7628' } : { kind: 'core', thickness: core, er: ER_CORE, material: 'FR-4' });
    }
  }
  return { outerCopper: OUTER_COPPER, innerCopper: INNER_COPPER, dielectrics, mask: MASK };
}

/** The stack of a stored stackup when it fits `count` layers, else the default. */
export function stackupFor(count: number, stored: Stackup | undefined): Stackup {
  return stored && stored.dielectrics.length === Math.max(0, count - 1) ? stored : defaultStackup(count);
}

export function stackupOf(doc: Doc): Stackup {
  return stackupFor(doc.pcb?.rules.copperLayers ?? 2, doc.pcb?.stackup);
}

/** Copper thickness of layer `i` (0 = top). */
export function copperThickness(s: Stackup, count: number, i: number): number {
  return i === 0 || i === count - 1 ? s.outerCopper : s.innerCopper;
}

/** Copper and dielectrics, without solder mask; single sided boards: the default 1.6 mm. */
export function boardThickness(s: Stackup, count: number): number {
  if (count < 2) return defaultThickness(1);
  let t = s.dielectrics.reduce((sum, d) => sum + d.thickness, 0);
  for (let i = 0; i < count; i++) t += copperThickness(s, count, i);
  return t;
}

// ---- impedance ------------------------------------------------------------------------------

/** Characteristic impedance (Ω) of a microstrip: Hammerstad & Jensen with the thickness correction. */
export function microstripZ0(w: number, h: number, t: number, er: number): number {
  const u = w / h;
  let ur = u;
  if (t > 0) {
    const tn = t / h;
    const coth = 1 / Math.tanh(Math.sqrt(6.517 * u));
    const du1 = (tn / Math.PI) * Math.log(1 + (4 * Math.E) / (tn * coth * coth));
    ur = u + 0.5 * (1 + 1 / Math.cosh(Math.sqrt(Math.max(0, er - 1)))) * du1;
  }
  const z01 = (x: number) => {
    const f = 6 + (2 * Math.PI - 6) * Math.exp(-Math.pow(30.666 / x, 0.7528));
    return 60 * Math.log(f / x + Math.sqrt(1 + (2 / x) ** 2));
  };
  const a = 1 + Math.log((ur ** 4 + (ur / 52) ** 2) / (ur ** 4 + 0.432)) / 49 + Math.log(1 + (ur / 18.1) ** 3) / 18.7;
  const b = 0.564 * Math.pow((er - 0.9) / (er + 3), 0.053);
  const eeff = (er + 1) / 2 + ((er - 1) / 2) * Math.pow(1 + 10 / ur, -a * b);
  return z01(ur) / Math.sqrt(eeff);
}

/** Centred stripline between planes `b` apart (Wheeler). */
export function striplineZ0(w: number, b: number, t: number, er: number): number {
  let we = w;
  if (t > 0 && t < b) {
    const x = t / b;
    const m = 6 / (3 + (2 * t) / (b - t));
    const dw = ((b - t) * x) / Math.PI * (1 - 0.5 * Math.log((x / (2 - x)) ** 2 + Math.pow((0.0796 * x) / (w / b + 1.1 * x), m)));
    we = w + dw;
  }
  const k = (4 / Math.PI) * ((b - t) / we);
  return (30 / Math.sqrt(er)) * Math.log(1 + k * (2 * k + Math.sqrt(4 * k * k + 6.27)));
}

/** Off-centre stripline: dielectrics h1 above and h2 below the trace (two centred striplines in parallel). */
export function offsetStriplineZ0(w: number, h1: number, h2: number, t: number, er: number): number {
  const z1 = striplineZ0(w, 2 * h1 + t, t, er);
  const z2 = striplineZ0(w, 2 * h2 + t, t, er);
  return (2 * z1 * z2) / (z1 + z2);
}

export interface TraceGeometry {
  model: 'microstrip' | 'stripline';
  /** dielectric to the reference plane(s) */
  h1: number;
  h2?: number;
  t: number;
  er: number;
}

/** Geometry of a trace on copper layer `i` (0 = top); undefined without a reference plane (single sided). */
export function traceGeometry(s: Stackup, count: number, i: number): TraceGeometry | undefined {
  if (count < 2 || i < 0 || i >= count) return undefined;
  const t = copperThickness(s, count, i);
  if (i === 0 || i === count - 1) {
    const d = s.dielectrics[i === 0 ? 0 : count - 2];
    return { model: 'microstrip', h1: d.thickness, t, er: d.er };
  }
  const a = s.dielectrics[i - 1];
  const b = s.dielectrics[i];
  return { model: 'stripline', h1: a.thickness, h2: b.thickness, t, er: (a.er * a.thickness + b.er * b.thickness) / (a.thickness + b.thickness) };
}

export function traceZ0(g: TraceGeometry, w: number): number {
  return g.model === 'microstrip' ? microstripZ0(w, g.h1, g.t, g.er) : offsetStriplineZ0(w, g.h1, g.h2!, g.t, g.er);
}

/** Edge coupled pair with gap `s` (IPC-2141 coupling factors). */
export function differentialZ(g: TraceGeometry, w: number, s: number): number {
  const z0 = traceZ0(g, w);
  if (g.model === 'microstrip') return 2 * z0 * (1 - 0.48 * Math.exp((-0.96 * s) / g.h1));
  const b = g.h1 + g.h2! + g.t;
  return 2 * z0 * (1 - 0.347 * Math.exp((-2.9 * s) / b));
}

/** Track width for a target impedance (single ended, or differential with gap `s`); undefined when out of reach. */
export function widthForImpedance(g: TraceGeometry, target: number, s?: number): number | undefined {
  const z = (w: number) => (s === undefined ? traceZ0(g, w) : differentialZ(g, w, s));
  let lo = mm(0.02);
  let hi = mm(20);
  if (z(lo) < target || z(hi) > target) return undefined;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (z(mid) > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
