// Keep-out areas: polygons that tracks, vias, zone fills or pads must stay out
// of, drawn as rule areas on the board or part of a footprint (no copper under
// an antenna). The zone filler leaves them empty, the autorouter avoids them
// and the DRC reports copper inside.

import type { CuLayer, Doc, KeepoutItem } from '../model/types.ts';
import type { Pt } from '../geometry/geom.ts';
import { footprintToWorld, polygonDistance, type CopperShape } from './geometry.ts';
import { copperStack, cuLayerOf } from './stack.ts';
import { insidePolygon } from './outline.ts';

export interface KeepoutArea {
  /** keep-out item id, or `${footprintId}#k${n}` for footprint keep-outs */
  key: string;
  /** the keep-out item or the footprint */
  itemId: string;
  poly: Pt[];
  layers: CuLayer[];
  tracks: boolean;
  vias: boolean;
  pours: boolean;
  pads: boolean;
  /** footprint keep-outs: the footprint whose pads may lie inside */
  owner?: string;
}

const EPS = 1e-9;

/** Copper layers of a keep-out item: all, or the copper layer it is drawn on (all when it is on no copper layer). */
export function keepoutLayers(doc: Doc, k: KeepoutItem): CuLayer[] {
  const stack = copperStack(doc);
  const cu = k.allLayers ? undefined : cuLayerOf(doc, k.layer);
  return cu && stack.includes(cu) ? [cu] : stack;
}

export function keepoutAreas(doc: Doc): KeepoutArea[] {
  const out: KeepoutArea[] = [];
  const stack = copperStack(doc);
  for (const it of doc.items) {
    if (it.kind === 'keepout' && it.points.length >= 3) {
      out.push({
        key: it.id,
        itemId: it.id,
        poly: it.points,
        layers: keepoutLayers(doc, it),
        tracks: it.tracks !== false,
        vias: it.vias !== false,
        pours: it.pours !== false,
        pads: it.pads !== false,
      });
    } else if (it.kind === 'footprint') {
      it.footprint.keepouts?.forEach((k, n) => {
        if (k.points.length < 3) return;
        const poly = k.points.map((p) => footprintToWorld(it, p));
        out.push({ key: `${it.id}#k${n}`, itemId: it.id, poly, layers: stack, tracks: k.tracks !== false, vias: k.vias !== false, pours: k.pours !== false, pads: true, owner: it.id });
      });
    }
  }
  return out;
}

/** Signed distance to the polygon edge, negative inside. */
export function polygonSdf(poly: Pt[], p: Pt): number {
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    d = Math.min(d, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return insidePolygon(p, poly) ? -d : d;
}

/** A point of the copper inside the keep-out polygon, or undefined when it stays out (touching is allowed). */
export function shapeInKeepout(s: CopperShape, poly: Pt[]): Pt | undefined {
  for (const p of s.pts) if (insidePolygon(p, poly)) return p;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (polygonDistance(s.pts, [a, b]) < s.r - EPS || (s.r <= EPS && polygonDistance(s.pts, [a, b]) <= EPS && s.pts.length >= 3)) return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }
  // the keep-out lies inside the copper
  return s.pts.length >= 3 && polygonDistance(s.pts, [poly[0]]) <= EPS ? poly[0] : undefined;
}

export function keepoutBounds(poly: Pt[]): { x1: number; y1: number; x2: number; y2: number } {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of poly) {
    x1 = Math.min(x1, p.x);
    y1 = Math.min(y1, p.y);
    x2 = Math.max(x2, p.x);
    y2 = Math.max(y2, p.y);
  }
  return { x1, y1, x2, y2 };
}
