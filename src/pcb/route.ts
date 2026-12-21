// Interactive routing helpers: what copper is under the cursor, 45° track
// postures and the track width for a net.

import type { CuLayer, Doc, FootprintItem } from '../model/types.ts';
import type { Pt } from '../geometry/geom.ts';
import { footprintToWorld, padShapeWorld, padSides, pointGap, trackShape, viaShape } from './geometry.ts';
import { defaultRules } from './defaults.ts';
import { copperStack, cuLayerOf, layerIdOf, routingStack, viaLayers } from './stack.ts';
import { netRulesOf } from './netclass.ts';

export interface CopperHit {
  kind: 'pad' | 'track' | 'via';
  itemId: string;
  net?: string;
  /** copper layers the copper exists on */
  sides: CuLayer[];
  /** where a track should start/end: pad or via centre, or the point on the track */
  anchor: Pt;
}

/** Topmost copper under `p` (pads before vias before tracks), optionally on one side only. */
export function copperAt(doc: Doc, p: Pt, tol: number, side?: CuLayer, netOf?: (itemId: string) => string | undefined): CopperHit | undefined {
  const onSide = (sides: CuLayer[]) => !side || sides.includes(side);
  const stack = copperStack(doc);
  for (let i = doc.items.length - 1; i >= 0; i--) {
    const it = doc.items[i];
    if (it.kind !== 'footprint') continue;
    const fp = it as FootprintItem;
    for (const pad of fp.footprint.pads) {
      const sides = padSides(fp, pad, stack);
      if (!sides.length || !onSide(sides)) continue;
      if (pointGap(p, padShapeWorld(fp, pad)) <= tol) return { kind: 'pad', itemId: fp.id, net: fp.nets[pad.num], sides, anchor: footprintToWorld(fp, pad) };
    }
  }
  for (let i = doc.items.length - 1; i >= 0; i--) {
    const it = doc.items[i];
    if (it.kind !== 'via') continue;
    const sides = viaLayers(it, stack);
    if (onSide(sides) && pointGap(p, viaShape(it)) <= tol) return { kind: 'via', itemId: it.id, net: it.net ?? netOf?.(it.id), sides, anchor: { x: it.x, y: it.y } };
  }
  for (let i = doc.items.length - 1; i >= 0; i--) {
    const it = doc.items[i];
    if (it.kind !== 'track') continue;
    const s = cuLayerOf(doc, it.layer);
    if (!s || !onSide([s]) || pointGap(p, trackShape(it)) > tol) continue;
    // snap to an end point when close, else onto the centre line
    const ends = [
      { x: it.x1, y: it.y1 },
      { x: it.x2, y: it.y2 },
    ];
    const end = ends.find((e) => Math.hypot(e.x - p.x, e.y - p.y) <= it.width);
    return { kind: 'track', itemId: it.id, net: it.net ?? netOf?.(it.id), sides: [s], anchor: end ?? projectOnSegment(p, ends[0], ends[1]) };
  }
  return undefined;
}

function projectOnSegment(p: Pt, a: Pt, b: Pt): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return { x: a.x + t * dx, y: a.y + t * dy };
}

/**
 * Two segment route from `a` to `b` using only 0/45/90° directions: a diagonal
 * and a straight part. `diagonalFirst` chooses where the bend goes.
 */
export function posture(a: Pt, b: Pt, diagonalFirst: boolean): Pt[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.min(Math.abs(dx), Math.abs(dy));
  if (d < 1e-6 || Math.abs(Math.abs(dx) - Math.abs(dy)) < 1e-6) return [a, b];
  const step = { x: Math.sign(dx) * d, y: Math.sign(dy) * d };
  const mid = diagonalFirst ? { x: a.x + step.x, y: a.y + step.y } : { x: b.x - step.x, y: b.y - step.y };
  return [a, mid, b];
}

/** Track width of a net: its net class, else the design rules (supply nets: the power track width). */
export function trackWidthFor(doc: Doc, net: string | undefined): number {
  return netRulesOf(doc.pcb?.rules ?? defaultRules())(net).trackWidth;
}

/** Via size of a net: its net class, else the design rules. */
export function viaSizeFor(doc: Doc, net: string | undefined): { diameter: number; drill: number } {
  const r = netRulesOf(doc.pcb?.rules ?? defaultRules())(net);
  return { diameter: r.viaDiameter, drill: r.viaDrill };
}

/** Copper layer to route on: the current layer if it is copper, else the default of its side. */
export function routingLayer(doc: Doc, current: string): string | undefined {
  const stack = routingStack(doc);
  const cu = cuLayerOf(doc, current);
  if (cu && stack.includes(cu)) return current;
  const role = doc.layers.find((l) => l.id === current)?.role;
  const want = role === 'bottom-silk' ? 'bottom' : 'top';
  return layerIdOf(doc, stack.includes(want) ? want : stack[0] ?? 'top');
}
