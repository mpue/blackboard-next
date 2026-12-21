// Tests for shaping boards: rounded outline corners, cut-outs and milled
// slots (geometry, Gerber, copper pours, DRC, autorouter, 3D) and cutting the
// board along a line.

import { describe, expect, it } from 'vitest';
import type { CutoutItem, Doc, FootprintItem, Item, OutlineVertex, PadDef, TrackItem } from '../model/types.ts';
import { createPcbDoc } from './defaults.ts';
import { boardSdf, boardVertices, customOutline, cutoutPolygon, outlineElements, outlinePath, elementsPolygon } from './outline.ts';
import { applyOutline, cutOutline, isSimpleOutline, itemsOutside } from './cut.ts';
import { gerberFiles } from './fab/gerber.ts';
import { fillAllZones } from './zones.ts';
import { runDrc } from './drc.ts';
import { autoroute } from './autoroute.ts';
import { computePcbConnectivity, unroutedNets } from './connectivity.ts';
import { boardShape } from '../pcb3d/board.ts';
import { cornerSpots } from '../editor/pcbActions.ts';
import { mm } from './units.ts';

const sq = (n: number): OutlineVertex[] => [
  { x: 0, y: 0 },
  { x: n, y: 0 },
  { x: n, y: n },
  { x: 0, y: n },
];

function area(poly: { x: number; y: number }[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) a += poly[i].x * poly[(i + 1) % poly.length].y - poly[(i + 1) % poly.length].x * poly[i].y;
  return Math.abs(a) / 2;
}

function board(w: number, h: number, items: Item[] = [], outline?: OutlineVertex[]): Doc {
  const doc = createPcbDoc(mm(w), mm(h));
  return { ...doc, items, pcb: { ...doc.pcb!, ...(outline ? { outline: outline.map((v) => ({ ...v, x: mm(v.x), y: mm(v.y), ...(v.r ? { r: mm(v.r) } : {}) })) } : {}) } };
}

const slot = (id: string, x1: number, y1: number, x2: number, y2: number, w: number): CutoutItem => ({
  id,
  kind: 'cutout',
  layer: 'L4',
  points: [
    { x: mm(x1), y: mm(y1) },
    { x: mm(x2), y: mm(y2) },
  ],
  width: mm(w),
});

const polyCut = (id: string, pts: [number, number][]): CutoutItem => ({ id, kind: 'cutout', layer: 'L4', points: pts.map(([x, y]) => ({ x: mm(x), y: mm(y) })) });

const tht = (num: string): PadDef => ({ num, x: 0, y: 0, shape: 'circle', w: mm(1.6), h: mm(1.6), drill: mm(0.8) });
const pad = (id: string, x: number, y: number, net: string): FootprintItem => ({
  id,
  kind: 'footprint',
  layer: 'L1',
  x: mm(x),
  y: mm(y),
  rotation: 0,
  side: 'top',
  name: id,
  value: '',
  nets: { 1: net },
  refLabel: { visible: false },
  footprint: { id: 't', name: 't', description: '', category: 't', pads: [tht('1')], silk: [], courtyard: { x: 0, y: 0, w: 0, h: 0 } },
});
const track = (id: string, x1: number, y1: number, x2: number, y2: number, net: string): TrackItem => ({ id, kind: 'track', layer: 'L1', x1: mm(x1), y1: mm(y1), x2: mm(x2), y2: mm(y2), width: mm(0.3), net });

describe('rounded outline corners', () => {
  it('turns radii into tangent arcs', () => {
    const els = outlineElements(sq(10).map((v) => ({ ...v, r: 2 })));
    expect(els.map((e) => e.kind)).toEqual(['arc', 'line', 'arc', 'line', 'arc', 'line', 'arc', 'line']);
    const first = els[0];
    expect(first.kind === 'arc' && first.c).toEqual({ x: 2, y: 2 });
    expect(first.a.x).toBeCloseTo(0, 9);
    expect(first.a.y).toBeCloseTo(2, 9);
    expect(first.b.x).toBeCloseTo(2, 9);
    expect(first.b.y).toBeCloseTo(0, 9);
    // the outline runs clockwise on screen, so do the fillets
    expect(els.every((e) => e.kind === 'line' || e.cw)).toBe(true);
    expect(area(elementsPolygon(els))).toBeCloseTo(100 - (4 - Math.PI) * 4, 1);
  });

  it('shrinks radii that do not fit and keeps straight and sharp corners', () => {
    const els = outlineElements(sq(10).map((v) => ({ ...v, r: 8 })));
    const arc = els.find((e) => e.kind === 'arc')!;
    expect(arc.kind === 'arc' && arc.r).toBeCloseTo(5, 9);
    const mixed = outlineElements([{ x: 0, y: 0, r: 3 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 10, r: 4 }, { x: 0, y: 10 }]);
    // the straight vertex at (5, 10) stays a point on the edge
    expect(mixed.filter((e) => e.kind === 'arc')).toHaveLength(1);
  });

  it('is used by the board shape, the SVG path and the Gerber profile', () => {
    const doc = board(20, 10, [], [{ x: 0, y: 0, r: 2 }, { x: 20, y: 0, r: 2 }, { x: 20, y: 10 }, { x: 0, y: 10 }]);
    expect(customOutline(doc)!.length).toBeGreaterThan(8);
    expect(boardSdf(doc)(mm(0.2), mm(0.2))).toBeGreaterThan(0);
    expect(boardSdf(doc)(mm(19.9), mm(9.9))).toBeLessThan(0);
    expect(outlinePath(doc)).toMatch(/A[\d.]+ [\d.]+ 0 0 1/);
    const edge = gerberFiles(doc, { project: 'p' }).find((f) => f.name === 'p-Edge_Cuts.gm1')!.content;
    expect(edge.match(/G02\*/g)).toHaveLength(2);
  });
});

describe('cut-outs and slots', () => {
  const doc = board(40, 30, [slot('s', 10, 15, 30, 15, 2), polyCut('w', [[2, 2], [8, 2], [8, 8], [2, 8]])]);

  it('are holes of the board', () => {
    const sdf = boardSdf(doc);
    expect(sdf(mm(20), mm(15))).toBeCloseTo(mm(1), 6);
    expect(sdf(mm(5), mm(5))).toBeGreaterThan(0);
    expect(sdf(mm(20), mm(20))).toBeCloseTo(-mm(4), 6);
    expect(sdf(mm(20), mm(25))).toBeCloseTo(-mm(5), 6);
    // a round cut-out of 3 mm
    const round = board(20, 20, [{ id: 'r', kind: 'cutout', layer: 'L4', points: [{ x: mm(10), y: mm(10) }], width: mm(3) }]);
    expect(boardSdf(round)(mm(10), mm(10))).toBeCloseTo(mm(1.5), 6);
    expect(area(cutoutPolygon(round.items[0] as CutoutItem))).toBeCloseTo(Math.PI * mm(1.5) ** 2, -1);
  });

  it('are milled: closed profiles in Edge_Cuts, holes in the SVG and in 3D', () => {
    const edge = gerberFiles(doc, { project: 'p' }).find((f) => f.name === 'p-Edge_Cuts.gm1')!.content;
    // slot: two half circles
    expect(edge.match(/G03\*/g)).toHaveLength(2);
    expect(outlinePath(doc).match(/M/g)).toHaveLength(3);
    expect(boardShape(doc).holes).toHaveLength(2);
  });

  it('keep copper pours away by the edge clearance', () => {
    const zone: Item = {
      id: 'z',
      kind: 'zone',
      layer: 'L1',
      net: 'GND',
      points: [
        { x: 0, y: 0 },
        { x: mm(40), y: 0 },
        { x: mm(40), y: mm(30) },
        { x: 0, y: mm(30) },
      ],
    };
    const d = { ...doc, items: [...doc.items, zone, pad('J1', 35, 25, 'GND')] };
    const fill = fillAllZones(d).get('z')!;
    const inFill = (x: number, y: number) =>
      fill.some((poly) => {
        const hit = (ring: { x: number; y: number }[]) => {
          let c = false;
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            if (ring[i].y > y !== ring[j].y > y && x < ((ring[j].x - ring[i].x) * (y - ring[i].y)) / (ring[j].y - ring[i].y) + ring[i].x) c = !c;
          }
          return c;
        };
        return hit(poly[0]) && !poly.slice(1).some(hit);
      });
    expect(inFill(mm(20), mm(20))).toBe(true);
    expect(inFill(mm(20), mm(15))).toBe(false);
    // 1 mm slot half width + 0.3 mm clearance
    expect(inFill(mm(20), mm(16.2))).toBe(false);
    expect(inFill(mm(20), mm(16.5))).toBe(true);
    expect(inFill(mm(5), mm(5))).toBe(false);
  });

  it('are board edges for the DRC', () => {
    // a track across the slot, a pad 0.2 mm from it (0.3 mm required), a cut-out beyond the edge
    const d = { ...doc, items: [...doc.items, track('t', 20, 10, 20, 20, 'A'), pad('J1', 25, 17, 'B'), polyCut('far', [[38, 10], [42, 10], [42, 14], [38, 14]])] };
    const v = runDrc(d);
    const of = (kind: string) => v.filter((x) => x.kind === kind).map((x) => x.items.sort().join('+'));
    expect(of('edgeClearance').sort()).toEqual(['J1+s', 's+t']);
    expect(of('cutoutOverlap')).toEqual(['far']);
  });

  it('are routed around', () => {
    const d = board(40, 30, [slot('s', 4, 15, 36, 15, 2), pad('A', 20, 10, 'N'), pad('B', 20, 20, 'N')]);
    const r = autoroute(d, { timeLimitMs: 15000 });
    expect(r.failed).toEqual([]);
    const after = { ...d, items: [...d.items, ...r.tracks, ...r.vias] };
    expect(unroutedNets(after, computePcbConnectivity(after))).toEqual([]);
    expect(runDrc(after).filter((x) => x.kind === 'edgeClearance' || x.kind === 'outsideBoard' || x.kind === 'clearance')).toEqual([]);
  });
});

describe('cutting a board', () => {
  it('keeps the piece on the clicked side, with its rounded corners', () => {
    const doc = { ...board(40, 30), pcb: { ...board(40, 30).pcb!, cornerRadius: mm(2) } };
    const vs = cutOutline(doc, { x: mm(25), y: -mm(5) }, { x: mm(25), y: mm(40) }, { x: mm(5), y: mm(5) })!;
    expect(vs).toHaveLength(4);
    const xs = vs.map((v) => v.x);
    expect(Math.max(...xs)).toBeCloseTo(mm(25), 6);
    // the two old corners keep their radius, the two made by the cut are sharp
    const rounded = vs.filter((v) => v.r).map((v) => [v.x, v.y]);
    expect(rounded.sort((a, b) => a[0] - b[0] || a[1] - b[1])).toEqual([
      [0, 0],
      [0, mm(30)],
    ]);
    const right = cutOutline(doc, { x: mm(25), y: -mm(5) }, { x: mm(25), y: mm(40) }, { x: mm(35), y: mm(5) })!;
    expect(Math.min(...right.map((v) => v.x))).toBeCloseTo(mm(25), 6);
  });

  it('cuts diagonally and picks one of several pieces', () => {
    // U shape: a horizontal cut through both arms leaves two pieces above it
    const u = board(30, 30, [], [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 }]);
    const left = cutOutline(u, { x: 0, y: mm(10) }, { x: mm(30), y: mm(10) }, { x: mm(5), y: mm(5) })!;
    expect(area(left)).toBeCloseTo(mm(10) * mm(10), 3);
    const right = cutOutline(u, { x: 0, y: mm(10) }, { x: mm(30), y: mm(10) }, { x: mm(25), y: mm(5) })!;
    expect(Math.min(...right.map((v) => v.x))).toBeCloseTo(mm(20), 6);
    const diag = cutOutline(board(20, 20), { x: 0, y: 0 }, { x: mm(20), y: mm(20) }, { x: mm(15), y: mm(5) })!;
    expect(diag).toHaveLength(3);
  });

  it('refuses lines that miss the board', () => {
    expect(cutOutline(board(20, 20), { x: mm(30), y: 0 }, { x: mm(30), y: mm(20) }, { x: mm(5), y: mm(5) })).toBeUndefined();
    expect(cutOutline(board(20, 20), { x: mm(5), y: mm(5) }, { x: mm(5), y: mm(5) }, { x: 0, y: 0 })).toBeUndefined();
  });

  it('moves the board to the origin and reports what is left outside', () => {
    const doc = board(40, 30, [pad('J1', 10, 10, 'A'), pad('J2', 35, 10, 'A')]);
    const vs = cutOutline(doc, { x: mm(20), y: 0 }, { x: mm(20), y: mm(30) }, { x: mm(30), y: mm(5) })!;
    const d = structuredClone(doc);
    const shift = applyOutline(d, vs);
    expect(shift.x).toBeCloseTo(-mm(20), 6);
    expect(d.width).toBeCloseTo(mm(20), 6);
    expect(d.pcb!.outline!.every((v) => v.x >= -1e-9 && v.y >= -1e-9)).toBe(true);
    expect((d.items[1] as FootprintItem).x).toBeCloseTo(mm(15), 6);
    expect(itemsOutside(d).map((i) => i.id)).toEqual(['J1']);
  });

  it('checks outlines for crossing edges', () => {
    expect(isSimpleOutline(sq(10))).toBe(true);
    expect(isSimpleOutline([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toBe(false);
    expect(isSimpleOutline(sq(10).slice(0, 2))).toBe(false);
  });
});

describe('corner mounting holes', () => {
  it('go into every convex corner of any outline', () => {
    expect(cornerSpots(board(40, 30), mm(3.5), mm(1.6))).toHaveLength(4);
    const l = board(40, 40, [], [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 15 }, { x: 15, y: 15 }, { x: 15, y: 40 }, { x: 0, y: 40 }]);
    const spots = cornerSpots(l, mm(3.5), mm(1.6));
    // the inner (reflex) corner gets none
    expect(spots).toHaveLength(5);
    for (const [x, y] of spots) expect(boardSdf(l)(x, y)).toBeLessThan(-mm(3));
    expect(boardVertices(l)).toHaveLength(6);
  });
});
