// Cutting boards to shape: the outline is cut along a straight line and the
// piece on one side is kept; after any outline change the board is moved so
// that the outline starts at 0/0 (the Gerber origin is its lower left corner).

import type { Doc, Item, OutlineVertex } from '../model/types.ts';
import type { Pt } from '../geometry/geom.ts';
import { translateItem } from '../model/ops.ts';
import { boardSdf, boardVertices, outlineBounds } from './outline.ts';
import { intersection, type PRing } from './polygon.ts';

const EPS = 1e-6;

/**
 * The board outline after a cut along the line a–b: the piece that contains
 * `keep` (else the largest piece on its side). Corners that survive keep their
 * radius; corners made by the cut are sharp. Undefined when the line does not
 * divide the board.
 */
export function cutOutline(doc: Doc, a: Pt, b: Pt, keep: Pt): OutlineVertex[] | undefined {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < EPS) return undefined;
  const vs = boardVertices(doc);
  const d = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  let n = { x: -d.y, y: d.x };
  const side = (keep.x - a.x) * n.x + (keep.y - a.y) * n.y;
  if (Math.abs(side) < EPS) return undefined;
  if (side < 0) n = { x: -n.x, y: -n.y };
  // the board must lie on both sides of the line
  const dist = vs.map((v) => (v.x - a.x) * n.x + (v.y - a.y) * n.y);
  if (Math.max(...dist) <= EPS || Math.min(...dist) >= -EPS) return undefined;
  const L = 10 * (doc.width + doc.height + Math.hypot(a.x, a.y) + Math.hypot(b.x, b.y));
  const half: PRing = [
    [a.x - d.x * L, a.y - d.y * L],
    [a.x + d.x * L, a.y + d.y * L],
    [a.x + d.x * L + n.x * L, a.y + d.y * L + n.y * L],
    [a.x - d.x * L + n.x * L, a.y - d.y * L + n.y * L],
  ];
  const ring: PRing = vs.map((v) => [v.x, v.y]);
  const pieces = intersection([ring], [half]);
  if (!pieces.length) return undefined;
  const area = (r: PRing) => Math.abs(r.reduce((s, p, i) => s + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0)) / 2;
  const contains = (r: PRing, p: Pt) => {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if (r[i][1] > p.y !== r[j][1] > p.y && p.x < ((r[j][0] - r[i][0]) * (p.y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
    }
    return c;
  };
  const outers = pieces.map((poly) => {
    const r = poly[0];
    // polygon-clipping repeats the first point at the end
    return r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r;
  });
  const chosen = outers.find((r) => contains(r, keep)) ?? outers.reduce((m, r) => (area(r) > area(m) ? r : m));
  if (chosen.length < 3) return undefined;
  return chosen.map(([x, y]) => {
    const orig = vs.find((v) => Math.abs(v.x - x) < 1e-6 && Math.abs(v.y - y) < 1e-6);
    return orig?.r ? { x, y, r: orig.r } : { x, y };
  });
}

/** True when no two edges of the closed polygon cross (touching neighbours allowed). */
export function isSimpleOutline(vs: Pt[]): boolean {
  const n = vs.length;
  if (n < 3) return false;
  const cross = (o: Pt, p: Pt, q: Pt) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  for (let i = 0; i < n; i++) {
    const a = vs[i];
    const b = vs[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      if (j === i || (j + 1) % n === i || j === (i + 1) % n) continue;
      const c = vs[j];
      const e = vs[(j + 1) % n];
      const d1 = cross(c, e, a);
      const d2 = cross(c, e, b);
      const d3 = cross(a, b, c);
      const d4 = cross(a, b, e);
      if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) return false;
    }
  }
  return true;
}

/**
 * Sets a new outline (current coordinates) and moves the board so that the
 * outline starts at 0/0; the document size becomes the outline bounds.
 * Returns the shift that was applied to everything.
 */
export function applyOutline(doc: Doc, outline: OutlineVertex[]): Pt {
  const b = outlineBounds(outline);
  const dx = -b.x;
  const dy = -b.y;
  for (const it of doc.items) translateItem(it as Item, dx, dy);
  if (doc.pcb) {
    doc.pcb.outline = outline.map((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
    delete doc.pcb.cornerRadius;
  }
  doc.width = b.w;
  doc.height = b.h;
  return { x: dx, y: dy };
}

/** Items whose reference point lies outside the board (after a cut). */
export function itemsOutside(doc: Doc): Item[] {
  const sdf = boardSdf(doc);
  return doc.items.filter((it) => {
    let p: Pt | undefined;
    if (it.kind === 'footprint' || it.kind === 'via') p = { x: it.x, y: it.y };
    else if (it.kind === 'track') p = { x: (it.x1 + it.x2) / 2, y: (it.y1 + it.y2) / 2 };
    else if (it.kind === 'zone') return false;
    return !!p && sdf(p.x, p.y) > 0;
  });
}
