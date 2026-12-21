// Board outline: the rectangle 0..width × 0..height with rounded corners, or a
// free polygon drawn by the user (pcb.outline) whose corners may be rounded
// (a fillet radius per vertex), minus the cut-outs and slots milled out of it.
// Signed distances, inside tests, polygons for copper pours and the exact
// lines and arcs for drawing and Gerber work for all of them.

import type { CutoutItem, Doc, OutlineVertex } from '../model/types.ts';
import { distToSegment, type Pt } from '../geometry/geom.ts';

const EPS = 1e-9;
/** arcs are approximated by chords of at most this angle */
const ARC_STEP = Math.PI / 24;

/** Exact pieces of an outline: straight edges and fillet arcs (`cw` as seen on screen, y down). */
export type OutlineEl = { kind: 'line'; a: Pt; b: Pt } | { kind: 'arc'; c: Pt; r: number; a: Pt; b: Pt; cw: boolean };

/** The vertices of the custom outline, if the board has one. */
export function outlineVertices(doc: Doc): OutlineVertex[] | undefined {
  const o = doc.pcb?.outline;
  return o && o.length >= 3 ? o : undefined;
}

export const cornerRadiusOf = (doc: Doc) => Math.max(0, Math.min(doc.pcb?.cornerRadius ?? 0, doc.width / 2, doc.height / 2));

/** The rectangular board as vertices (its corner radius on every corner). */
export function rectVertices(doc: Doc): OutlineVertex[] {
  const r = cornerRadiusOf(doc);
  const v = (x: number, y: number): OutlineVertex => (r > 0 ? { x, y, r } : { x, y });
  return [v(0, 0), v(doc.width, 0), v(doc.width, doc.height), v(0, doc.height)];
}

/** Outline vertices of any board: the custom outline or the rectangle. */
export function boardVertices(doc: Doc): OutlineVertex[] {
  return outlineVertices(doc) ?? rectVertices(doc);
}

/**
 * Lines and fillet arcs of a closed polygon with rounded vertices. A radius
 * is reduced where the neighbouring edges are too short for it.
 */
export function outlineElements(vs: OutlineVertex[]): OutlineEl[] {
  const n = vs.length;
  if (n < 3) return [];
  // tangent points and arcs per vertex
  const corners = vs.map((v, i) => {
    const p = vs[(i + n - 1) % n];
    const q = vs[(i + 1) % n];
    const r0 = v.r ?? 0;
    const lp = Math.hypot(p.x - v.x, p.y - v.y);
    const lq = Math.hypot(q.x - v.x, q.y - v.y);
    if (r0 <= EPS || lp < EPS || lq < EPS) return { a: { x: v.x, y: v.y }, b: { x: v.x, y: v.y } };
    const u = { x: (p.x - v.x) / lp, y: (p.y - v.y) / lp };
    const w = { x: (q.x - v.x) / lq, y: (q.y - v.y) / lq };
    const cos = Math.max(-1, Math.min(1, u.x * w.x + u.y * w.y));
    const theta = Math.acos(cos);
    // straight (or folded back) corners stay sharp
    if (theta < 1e-6 || Math.PI - theta < 1e-6) return { a: { x: v.x, y: v.y }, b: { x: v.x, y: v.y } };
    const tanHalf = Math.tan(theta / 2);
    let t = r0 / tanHalf;
    // neighbouring fillets share an edge: at most half of it each
    t = Math.min(t, ((vs[(i + n - 1) % n].r ?? 0) > EPS ? lp / 2 : lp), (vs[(i + 1) % n].r ?? 0) > EPS ? lq / 2 : lq);
    const r = t * tanHalf;
    const a = { x: v.x + u.x * t, y: v.y + u.y * t };
    const b = { x: v.x + w.x * t, y: v.y + w.y * t };
    const bis = { x: u.x + w.x, y: u.y + w.y };
    const bl = Math.hypot(bis.x, bis.y);
    const d = r / Math.sin(theta / 2);
    const c = { x: v.x + (bis.x / bl) * d, y: v.y + (bis.y / bl) * d };
    const cw = (a.x - c.x) * (b.y - c.y) - (a.y - c.y) * (b.x - c.x) > 0;
    return { a, b, arc: { c, r, cw } };
  });
  const out: OutlineEl[] = [];
  for (let i = 0; i < n; i++) {
    const k = corners[i];
    if (k.arc) out.push({ kind: 'arc', c: k.arc.c, r: k.arc.r, a: k.a, b: k.b, cw: k.arc.cw });
    const next = corners[(i + 1) % n];
    if (Math.hypot(next.a.x - k.b.x, next.a.y - k.b.y) > EPS) out.push({ kind: 'line', a: k.b, b: next.a });
  }
  return out;
}

/** Points along an arc from a to b (a included, b excluded). */
function arcPoints(e: Extract<OutlineEl, { kind: 'arc' }>): Pt[] {
  const a0 = Math.atan2(e.a.y - e.c.y, e.a.x - e.c.x);
  const a1 = Math.atan2(e.b.y - e.c.y, e.b.x - e.c.x);
  // y down: clockwise on screen is an increasing angle
  let sweep = e.cw ? a1 - a0 : a0 - a1;
  sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const steps = Math.max(2, Math.ceil(sweep / ARC_STEP));
  const dir = e.cw ? 1 : -1;
  return Array.from({ length: steps }, (_, i) => {
    const a = a0 + (dir * sweep * i) / steps;
    return { x: e.c.x + e.r * Math.cos(a), y: e.c.y + e.r * Math.sin(a) };
  });
}

/** Elements as a closed polygon (arcs approximated). */
export function elementsPolygon(els: OutlineEl[]): Pt[] {
  const out: Pt[] = [];
  for (const e of els) {
    if (e.kind === 'line') out.push(e.a);
    else out.push(...arcPoints(e));
  }
  return out;
}

/** The custom outline as a polygon (rounded corners approximated), if the board has one. */
export function customOutline(doc: Doc): Pt[] | undefined {
  const vs = outlineVertices(doc);
  if (!vs) return undefined;
  if (!vs.some((v) => (v.r ?? 0) > EPS)) return vs.map((v) => ({ x: v.x, y: v.y }));
  return elementsPolygon(outlineElements(vs));
}

// ---- cut-outs ------------------------------------------------------------------------------------

export const cutoutsOf = (doc: Doc): CutoutItem[] => doc.items.filter((i): i is CutoutItem => i.kind === 'cutout' && i.points.length > 0);

/** Slots and round cut-outs: centre line and radius; undefined for polygon cut-outs. */
export function slotOf(c: CutoutItem): { a: Pt; b: Pt; r: number } | undefined {
  if (c.width === undefined || !c.points.length) return undefined;
  const a = c.points[0];
  return { a, b: c.points[1] ?? a, r: c.width / 2 };
}

/** Exact pieces of a cut-out (slots: two lines and two half circles). */
export function cutoutElements(c: CutoutItem): OutlineEl[] {
  const s = slotOf(c);
  if (!s) return c.points.length >= 3 ? outlineElements(c.points) : [];
  const { a, b, r } = s;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < EPS) {
    // a full circle as two half circles
    const p = { x: a.x + r, y: a.y };
    const q = { x: a.x - r, y: a.y };
    return [
      { kind: 'arc', c: a, r, a: p, b: q, cw: true },
      { kind: 'arc', c: a, r, a: q, b: p, cw: true },
    ];
  }
  const d = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const n = { x: -d.y * r, y: d.x * r };
  const a1 = { x: a.x + n.x, y: a.y + n.y };
  const b1 = { x: b.x + n.x, y: b.y + n.y };
  const b2 = { x: b.x - n.x, y: b.y - n.y };
  const a2 = { x: a.x - n.x, y: a.y - n.y };
  return [
    { kind: 'line', a: a1, b: b1 },
    { kind: 'arc', c: b, r, a: b1, b: b2, cw: false },
    { kind: 'line', a: b2, b: a2 },
    { kind: 'arc', c: a, r, a: a2, b: a1, cw: false },
  ];
}

/** A cut-out as a polygon (arcs approximated). */
export function cutoutPolygon(c: CutoutItem): Pt[] {
  return elementsPolygon(cutoutElements(c));
}

// ---- inside tests and distances -----------------------------------------------------------------

/** Even-odd point in polygon. */
export function insidePolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function edgeDist(p: Pt, poly: Pt[]): number {
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, distToSegment(p, poly[j], poly[i]));
  return d;
}

/** Signed distance from a cut-out, negative inside it. */
export function cutoutSdf(c: CutoutItem): (x: number, y: number) => number {
  const s = slotOf(c);
  if (s) return (x, y) => distToSegment({ x, y }, s.a, s.b) - s.r;
  const poly = cutoutPolygon(c);
  return (x, y) => {
    const p = { x, y };
    const d = edgeDist(p, poly);
    return insidePolygon(p, poly) ? -d : d;
  };
}

/** Signed distance from the outer edge only (cut-outs ignored), negative inside. */
export function outerSdf(doc: Doc): (x: number, y: number) => number {
  const poly = customOutline(doc);
  if (poly) {
    return (x, y) => {
      const p = { x, y };
      const d = edgeDist(p, poly);
      return insidePolygon(p, poly) ? -d : d;
    };
  }
  const w = doc.width;
  const h = doc.height;
  const r = cornerRadiusOf(doc);
  return (x, y) => {
    const qx = Math.abs(x - w / 2) - (w / 2 - r);
    const qy = Math.abs(y - h / 2) - (h / 2 - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
}

/**
 * Signed distance from the board edge, negative inside: returns a fast
 * function for the board of `doc` (rounded rectangle or polygon, minus the
 * cut-outs and slots).
 */
export function boardSdf(doc: Doc): (x: number, y: number) => number {
  const outer = outerSdf(doc);
  const cuts = cutoutsOf(doc).map((c) => ({ sdf: cutoutSdf(c), box: cutoutBox(c) }));
  if (!cuts.length) return outer;
  return (x, y) => {
    let d = outer(x, y);
    for (const c of cuts) {
      // far from a cut-out its distance is only a bound, good enough for max()
      const bx = Math.max(c.box.x1 - x, 0, x - c.box.x2);
      const by = Math.max(c.box.y1 - y, 0, y - c.box.y2);
      if (Math.hypot(bx, by) > -d) continue;
      d = Math.max(d, -c.sdf(x, y));
    }
    return d;
  };
}

function cutoutBox(c: CutoutItem): { x1: number; y1: number; x2: number; y2: number } {
  const pts = cutoutPolygon(c);
  return { x1: Math.min(...pts.map((p) => p.x)), y1: Math.min(...pts.map((p) => p.y)), x2: Math.max(...pts.map((p) => p.x)), y2: Math.max(...pts.map((p) => p.y)) };
}

/** Closest point of the polygon edges to p. */
export function nearestOutlinePoint(p: Pt, poly: Pt[]): Pt {
  let best = poly[0];
  let bd = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    const q = { x: a.x + t * dx, y: a.y + t * dy };
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d < bd) {
      bd = d;
      best = q;
    }
  }
  return best;
}

// ---- drawing ------------------------------------------------------------------------------------

/** Outline as a polygon (rounded corners approximated) — for drawing and exports. */
export function outlinePolygon(doc: Doc, segmentsPerCorner = 8): Pt[] {
  const poly = customOutline(doc);
  if (poly) return poly;
  const w = doc.width;
  const h = doc.height;
  const r = cornerRadiusOf(doc);
  if (r <= 0) {
    return [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ];
  }
  const out: Pt[] = [];
  const corner = (cx: number, cy: number, a0: number) => {
    for (let k = 0; k <= segmentsPerCorner; k++) {
      const a = ((a0 + (90 * k) / segmentsPerCorner) * Math.PI) / 180;
      out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
  };
  corner(w - r, r, -90);
  corner(w - r, h - r, 0);
  corner(r, h - r, 90);
  corner(r, r, 180);
  return out;
}

const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

/** SVG path data of closed elements. */
export function elementsPath(els: OutlineEl[]): string {
  if (!els.length) return '';
  let d = `M${fmt(els[0].a.x)} ${fmt(els[0].a.y)}`;
  for (const e of els) {
    if (e.kind === 'line') d += `L${fmt(e.b.x)} ${fmt(e.b.y)}`;
    else {
      // fillets are less than a half circle; slot ends are exactly one
      d += `A${fmt(e.r)} ${fmt(e.r)} 0 0 ${e.cw ? 1 : 0} ${fmt(e.b.x)} ${fmt(e.b.y)}`;
    }
  }
  return `${d}Z`;
}

/** SVG path of the outer board edge. */
function outerPath(doc: Doc): string {
  const vs = outlineVertices(doc);
  if (vs) return elementsPath(outlineElements(vs));
  const w = doc.width;
  const h = doc.height;
  const r = cornerRadiusOf(doc);
  if (r <= 0) return `M0 0H${w}V${h}H0Z`;
  return `M${r} 0H${w - r}A${r} ${r} 0 0 1 ${w} ${r}V${h - r}A${r} ${r} 0 0 1 ${w - r} ${h}H${r}A${r} ${r} 0 0 1 0 ${h - r}V${r}A${r} ${r} 0 0 1 ${r} 0Z`;
}

/** SVG path of the board: outer edge and cut-outs (draw with fill-rule evenodd). */
export function outlinePath(doc: Doc): string {
  return outerPath(doc) + cutoutsOf(doc).map((c) => elementsPath(cutoutElements(c))).join('');
}

/** Bounding box of the outline. */
export function outlineBounds(points: Pt[]): { x: number; y: number; w: number; h: number } {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
