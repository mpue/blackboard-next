// Tests for keep-out areas: geometry, DRC, zone fills, autorouter and footprint keep-outs.

import { describe, expect, it } from 'vitest';
import type { Doc, FootprintItem, Item, KeepoutItem, PadDef, TrackItem, ViaItem, ZoneItem } from '../model/types.ts';
import type { Pt } from '../geometry/geom.ts';
import { keepoutAreas, polygonSdf, shapeInKeepout } from './keepout.ts';
import { createPcbDoc } from './defaults.ts';
import { runDrc } from './drc.ts';
import { fillAllZones } from './zones.ts';
import { autoroute } from './autoroute.ts';
import { insidePolygon } from './outline.ts';
import { FOOTPRINTS } from './footprints/index.ts';
import { trackShape } from './geometry.ts';
import { mm } from './units.ts';

const tht = (num: string, x = 0, y = 0): PadDef => ({ num, x, y, shape: 'circle', w: mm(1.6), h: mm(1.6), drill: mm(0.8) });

function fp(id: string, x: number, y: number, pads: PadDef[], nets: Record<string, string>, keepouts?: FootprintItem['footprint']['keepouts']): FootprintItem {
  return {
    id,
    kind: 'footprint',
    layer: 'L1',
    x: mm(x),
    y: mm(y),
    rotation: 0,
    side: 'top',
    name: id,
    value: '',
    nets,
    refLabel: { visible: false },
    footprint: { id: 'test', name: 'test', description: '', category: 'test', pads, silk: [], courtyard: { x: 0, y: 0, w: 0, h: 0 }, ...(keepouts ? { keepouts } : {}) },
  };
}

const rect = (x1: number, y1: number, x2: number, y2: number): Pt[] => [
  { x: mm(x1), y: mm(y1) },
  { x: mm(x2), y: mm(y1) },
  { x: mm(x2), y: mm(y2) },
  { x: mm(x1), y: mm(y2) },
];

const keepout = (id: string, pts: Pt[], extra: Partial<KeepoutItem> = {}): KeepoutItem => ({ id, kind: 'keepout', layer: 'L1', points: pts, allLayers: true, ...extra });

const track = (id: string, x1: number, y1: number, x2: number, y2: number, net = 'N', layer = 'L1'): TrackItem => ({ id, kind: 'track', layer, x1: mm(x1), y1: mm(y1), x2: mm(x2), y2: mm(y2), width: mm(0.3), net });

function board(w: number, h: number, items: Item[]): Doc {
  return { ...createPcbDoc(mm(w), mm(h)), items };
}

const keepoutFindings = (doc: Doc) => runDrc(doc).filter((v) => v.kind === 'keepout');

describe('keep-out geometry', () => {
  const sq = rect(0, 0, 10, 10);

  it('measures the signed distance to the polygon', () => {
    expect(polygonSdf(sq, { x: mm(5), y: mm(5) })).toBeCloseTo(-mm(5), 6);
    expect(polygonSdf(sq, { x: mm(12), y: mm(5) })).toBeCloseTo(mm(2), 6);
  });

  it('finds copper inside, across the edge or around the area', () => {
    expect(shapeInKeepout(trackShape({ x1: mm(2), y1: mm(2), x2: mm(3), y2: mm(3), width: mm(0.2) }), sq)).toBeDefined();
    expect(shapeInKeepout(trackShape({ x1: mm(-5), y1: mm(5), x2: mm(15), y2: mm(5), width: mm(0.2) }), sq)).toBeDefined();
    expect(shapeInKeepout(trackShape({ x1: mm(-5), y1: mm(-1), x2: mm(15), y2: mm(-1), width: mm(0.2) }), sq)).toBeUndefined();
    // touching the edge is allowed
    expect(shapeInKeepout(trackShape({ x1: mm(-5), y1: mm(-0.1), x2: mm(15), y2: mm(-0.1), width: mm(0.2) }), sq)).toBeUndefined();
    // a rectangle of copper covering the whole area
    expect(shapeInKeepout({ pts: rect(-1, -1, 11, 11), r: 0 }, sq)).toBeDefined();
  });

  it('resolves the layers of a keep-out', () => {
    const doc = board(30, 20, [keepout('k1', rect(1, 1, 5, 5)), keepout('k2', rect(1, 1, 5, 5), { allLayers: undefined, layer: 'L2' })]);
    const [a, b] = keepoutAreas(doc);
    expect(a.layers).toEqual(['top', 'bottom']);
    expect(b.layers).toEqual(['bottom']);
  });
});

describe('keep-outs in the DRC', () => {
  const pads = (): Item[] => [fp('A', 2, 10, [tht('1')], { 1: 'N' }), fp('B', 28, 10, [tht('1')], { 1: 'N' })];

  it('reports tracks and vias inside', () => {
    const via: ViaItem = { id: 'v', kind: 'via', layer: 'L1', x: mm(15), y: mm(4), diameter: mm(0.8), drill: mm(0.4), net: 'N' };
    const doc = board(30, 20, [...pads(), track('t', 2, 10, 28, 10), via, keepout('k', rect(10, 2, 20, 12))]);
    const found = keepoutFindings(doc);
    expect(found.map((v) => v.items.sort())).toEqual([
      ['k', 't'],
      ['k', 'v'],
    ]);
    expect(found.every((v) => v.severity === 'error')).toBe(true);
  });

  it('keeps out only what it is set to, on its layers', () => {
    const t = track('t', 2, 10, 28, 10);
    expect(keepoutFindings(board(30, 20, [...pads(), t, keepout('k', rect(10, 5, 20, 15), { tracks: false })]))).toEqual([]);
    expect(keepoutFindings(board(30, 20, [...pads(), t, keepout('k', rect(10, 5, 20, 15), { allLayers: undefined, layer: 'L2' })]))).toEqual([]);
    expect(keepoutFindings(board(30, 20, [...pads(), { ...t, layer: 'L2' }, keepout('k', rect(10, 5, 20, 15), { allLayers: undefined, layer: 'L2' })]))).toHaveLength(1);
  });

  it('lets the pads of a footprint lie in its own keep-out, not foreign ones', () => {
    const own = fp('M', 10, 10, [tht('1')], { 1: 'N' }, [{ points: rect(-3, -3, 3, 3) }]);
    expect(keepoutFindings(board(30, 20, [own]))).toEqual([]);
    const other = fp('P', 11, 11, [tht('1')], { 1: 'X' });
    expect(keepoutFindings(board(30, 20, [own, other])).map((v) => v.items.sort())).toEqual([['M', 'P']]);
  });
});

describe('keep-outs in zone fills', () => {
  it('leaves the area empty', () => {
    const zone: ZoneItem = { id: 'z', kind: 'zone', layer: 'L1', net: 'GND', points: rect(0, 0, 30, 20) };
    const area = rect(10, 5, 20, 15);
    const doc = board(30, 20, [fp('G', 3, 3, [tht('1')], { 1: 'GND' }), zone, keepout('k', area)]);
    const fill = fillAllZones(doc).get('z')!;
    expect(fill.length).toBeGreaterThan(0);
    const inside = (p: Pt) => fill.some((poly) => insidePolygon(p, poly[0]) && !poly.slice(1).some((h) => insidePolygon(p, h)));
    expect(inside({ x: mm(15), y: mm(10) })).toBe(false);
    expect(inside({ x: mm(5), y: mm(10) })).toBe(true);
    // pours allowed: the area is filled
    const open = board(30, 20, [fp('G', 3, 3, [tht('1')], { 1: 'GND' }), zone, keepout('k', area, { pours: false })]);
    const f2 = fillAllZones(open).get('z')!;
    expect(f2.some((poly) => insidePolygon({ x: mm(15), y: mm(10) }, poly[0]) && !poly.slice(1).some((h) => insidePolygon({ x: mm(15), y: mm(10) }, h)))).toBe(true);
  });
});

describe('keep-outs in the autorouter', () => {
  it('routes around a keep-out on every layer', () => {
    const area = rect(12, 4, 18, 16);
    const doc = board(30, 26, [fp('A', 3, 10, [tht('1')], { 1: 'N' }), fp('B', 27, 10, [tht('1')], { 1: 'N' }), keepout('k', area)]);
    const r = autoroute(doc);
    expect(r.failed).toEqual([]);
    const after = { ...doc, items: [...doc.items, ...r.tracks, ...r.vias] };
    expect(runDrc(after).filter((v) => v.severity === 'error')).toEqual([]);
    expect(r.tracks.every((t) => !shapeInKeepout(trackShape(t), area))).toBe(true);
    // the detour is longer than the straight line
    const len = r.tracks.reduce((s, t) => s + Math.hypot(t.x2 - t.x1, t.y2 - t.y1), 0);
    expect(len).toBeGreaterThan(mm(24));
  });

  it('may cross a keep-out on the other layer', () => {
    const doc = board(30, 20, [fp('A', 3, 10, [tht('1')], { 1: 'N' }), fp('B', 27, 10, [tht('1')], { 1: 'N' }), keepout('k', rect(12, 0.5, 18, 19.5), { allLayers: undefined, layer: 'L1' })]);
    const r = autoroute(doc);
    expect(r.failed).toEqual([]);
    const after = { ...doc, items: [...doc.items, ...r.tracks, ...r.vias] };
    expect(runDrc(after).filter((v) => v.severity === 'error')).toEqual([]);
    expect(r.tracks.some((t) => t.layer === 'L2')).toBe(true);
  });
});

describe('footprint keep-outs', () => {
  it('keeps copper away from the ESP32 DevKitC antenna, pins 1 and 20 stay routable', () => {
    const def = FOOTPRINTS.find((f) => f.id === 'Module_ESP32-DevKitC_V4')!;
    expect(def.keepouts).toHaveLength(2);
    expect(def.keepouts![1].tracks).toBe(false);
    const pad1 = def.pads.find((p) => p.num === '1')!;
    // the full keep-out ends before the first pin row
    expect(Math.max(...def.keepouts![0].points.map((p) => p.y))).toBeLessThan(pad1.y - pad1.h / 2);
  });
});
