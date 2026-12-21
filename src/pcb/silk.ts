// Silkscreen texts of footprints (designator and value): where they are, how
// large, and their strokes in the single stroke font, so that the editor, the
// Gerber files and the DRC all show the same legend.

import type { CopperSide, Doc, FootprintItem, PcbSettings, SilkLabel } from '../model/types.ts';
import { rotatePt, type Pt } from '../geometry/geom.ts';
import { footprintToWorld, worldToFootprint } from './geometry.ts';
import { strokeText, strokeTextWidth } from './fab/strokeFont.ts';
import type { Segment } from './fab/types.ts';
import { mm } from './units.ts';

export type LabelKind = 'ref' | 'value';

export const DEFAULT_TEXT_SIZE = mm(1);
export const DEFAULT_MIN_SILK_WIDTH = mm(0.15);
export const DEFAULT_MIN_SILK_TEXT = mm(0.8);
/** thinnest default stroke of a label: what board houses print reliably */
const MIN_STROKE = DEFAULT_MIN_SILK_WIDTH;

export interface PlacedLabel {
  kind: LabelKind;
  fp: FootprintItem;
  text: string;
  /** centre in world coordinates */
  at: Pt;
  /** cap height and stroke width */
  size: number;
  width: number;
  /** world angle, turned so that the text reads upright */
  rotation: number;
  side: CopperSide;
  visible: boolean;
  /** outline of the text block in world coordinates (for picking and overlaps) */
  corners: Pt[];
}

const EPS = 1e-6;

/** Readable text: rotations in (90°, 270°] are turned by 180°. */
export function uprightAngle(deg: number): number {
  const a = ((deg % 360) + 360) % 360;
  return a > 90 + EPS && a <= 270 + EPS ? a - 180 : a;
}

export const labelOf = (fp: FootprintItem, kind: LabelKind): SilkLabel | undefined => (kind === 'ref' ? fp.refLabel : fp.valueLabel);

/** Centre of a label in footprint coordinates when it was never moved. */
export function defaultLabelPos(fp: FootprintItem, kind: LabelKind): Pt {
  const c = fp.footprint.courtyard;
  if (kind === 'ref') return fp.refOffset ?? fp.footprint.refPos ?? { x: 0, y: c.y - mm(0.8) };
  return { x: c.x + c.w / 2, y: c.y + c.h + mm(0.8) };
}

/** Position, size and visibility of a label. */
export function placeLabel(fp: FootprintItem, kind: LabelKind, silk?: PcbSettings['silk']): PlacedLabel {
  const l = labelOf(fp, kind) ?? {};
  const local = l.x !== undefined && l.y !== undefined ? { x: l.x, y: l.y } : defaultLabelPos(fp, kind);
  const at = footprintToWorld(fp, local);
  const size = l.size ?? silk?.textSize ?? DEFAULT_TEXT_SIZE;
  const width = l.width ?? silk?.textWidth ?? Math.max(size * 0.15, MIN_STROKE);
  // on the bottom side the footprint is mirrored: the text angle follows the mirrored footprint
  const rel = l.rotation ?? 0;
  const rotation = uprightAngle(fp.rotation + (fp.side === 'bottom' ? -rel : rel));
  const text = kind === 'ref' ? fp.name : (fp.value ?? '');
  const visible = !!text.trim() && (kind === 'ref' ? l.visible !== false : (l.visible ?? silk?.showValues ?? false));
  const hw = strokeTextWidth(text, size) / 2 + width / 2;
  const hh = size / 2 + width / 2;
  const corners = [
    { x: at.x - hw, y: at.y - hh },
    { x: at.x + hw, y: at.y - hh },
    { x: at.x + hw, y: at.y + hh },
    { x: at.x - hw, y: at.y + hh },
  ].map((p) => rotatePt(p, at, rotation));
  return { kind, fp, text, at, size, width, rotation, side: fp.side, visible, corners };
}

/** Strokes of a label (centre lines; draw with the label width). */
export function labelSegments(l: PlacedLabel): Segment[] {
  return strokeText(l.text, l.at.x, l.at.y, l.size, { rotation: l.rotation, mirror: l.side === 'bottom', anchor: 'middle', valign: 'middle' });
}

/** Visible labels of the footprints on one side (both sides when omitted). */
export function placedLabels(doc: Doc, side?: CopperSide): PlacedLabel[] {
  const out: PlacedLabel[] = [];
  for (const it of doc.items) {
    if (it.kind !== 'footprint' || (side && it.side !== side)) continue;
    for (const kind of ['ref', 'value'] as const) {
      const l = placeLabel(it, kind, doc.pcb?.silk);
      if (l.visible) out.push(l);
    }
  }
  return out;
}

/** Label position in footprint coordinates for a centre at world point `p`. */
export function labelLocal(fp: FootprintItem, p: Pt): Pt {
  return worldToFootprint(fp, p);
}

/** Even-odd test of a point in a (convex) polygon. */
function inside(p: Pt, poly: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** Topmost visible label under `p` on the given sides. */
export function labelAt(doc: Doc, p: Pt, sides: CopperSide[], tol = 0): PlacedLabel | undefined {
  const labels = placedLabels(doc).filter((l) => sides.includes(l.side));
  for (let i = labels.length - 1; i >= 0; i--) {
    const l = labels[i];
    const grown = tol ? l.corners.map((c) => ({ x: c.x + Math.sign(c.x - l.at.x) * tol, y: c.y + Math.sign(c.y - l.at.y) * tol })) : l.corners;
    if (inside(p, grown)) return l;
  }
  return undefined;
}

/** SVG path data of segments, consecutive segments joined into polylines. */
export function segmentsPath(segs: Segment[]): string {
  let d = '';
  let last: { x: number; y: number } | undefined;
  const f = (v: number) => String(Math.round(v * 1000) / 1000);
  for (const s of segs) {
    if (!last || Math.abs(last.x - s.x1) > EPS || Math.abs(last.y - s.y1) > EPS) d += `M${f(s.x1)} ${f(s.y1)}`;
    d += `L${f(s.x2)} ${f(s.y2)}`;
    last = { x: s.x2, y: s.y2 };
  }
  return d;
}
