// Tests for multilayer boards: the layer stack, blind and buried vias, copper
// connectivity, zones and DRC on inner layers, the autorouter and the
// fabrication files.

import { describe, expect, it } from 'vitest';
import type { CuLayer, Doc, FootprintItem, Item, PadDef, TrackItem, ViaItem, ZoneItem } from '../model/types.ts';
import { createPcbDoc } from './defaults.ts';
import { copperStack, cuLayerOf, layerIdOf, layersForCount, pairedLayer, routingStack, viaKind, viaLayers, viaSpan } from './stack.ts';
import { computePcbConnectivity, copperObjects, unroutedNets } from './connectivity.ts';
import { fillAllZones } from './zones.ts';
import { runDrc } from './drc.ts';
import { autoroute } from './autoroute.ts';
import { gerberFiles } from './fab/gerber.ts';
import { drillFiles } from './fab/drill.ts';
import { fabricationFiles } from './fab/index.ts';
import { mm } from './units.ts';

const tht = (num: string, x = 0, y = 0): PadDef => ({ num, x, y, shape: 'circle', w: mm(1.6), h: mm(1.6), drill: mm(0.8) });
const smd = (num: string, x = 0, y = 0): PadDef => ({ num, x, y, shape: 'rect', w: mm(1), h: mm(1.2) });

/** A PCB with `n` copper layers. */
function board(n: number, items: Item[] = [], w = 40, h = 30): Doc {
  const doc = createPcbDoc(mm(w), mm(h));
  const layers = layersForCount(doc, n).layers;
  return { ...doc, layers, items, pcb: { ...doc.pcb!, rules: { ...doc.pcb!.rules, copperLayers: n } } };
}

const id = (doc: Doc, cu: CuLayer) => layerIdOf(doc, cu)!;

function fp(doc: Doc, name: string, x: number, y: number, pads: PadDef[], nets: Record<string, string>, side: 'top' | 'bottom' = 'top'): FootprintItem {
  return {
    id: name,
    kind: 'footprint',
    layer: id(doc, side),
    x: mm(x),
    y: mm(y),
    rotation: 0,
    side,
    name,
    value: '',
    nets,
    footprint: { id: 'test', name: 'test', description: '', category: 'test', pads, silk: [], courtyard: { x: 0, y: 0, w: 0, h: 0 } },
  };
}

const track = (doc: Doc, tid: string, cu: CuLayer, x1: number, y1: number, x2: number, y2: number, net?: string): TrackItem => ({
  id: tid,
  kind: 'track',
  layer: id(doc, cu),
  x1: mm(x1),
  y1: mm(y1),
  x2: mm(x2),
  y2: mm(y2),
  width: mm(0.3),
  ...(net ? { net } : {}),
});

const via = (doc: Doc, vid: string, x: number, y: number, span?: { from: CuLayer; to: CuLayer }): ViaItem => ({
  id: vid,
  kind: 'via',
  layer: id(doc, 'top'),
  x: mm(x),
  y: mm(y),
  diameter: mm(0.8),
  drill: mm(0.4),
  ...span,
});

const with_ = (doc: Doc, items: Item[]): Doc => ({ ...doc, items: [...doc.items, ...items] });

function islandOf(doc: Doc, key: string): number {
  const conn = computePcbConnectivity(doc);
  const i = conn.objects.findIndex((o) => o.key === key);
  expect(i).toBeGreaterThanOrEqual(0);
  return conn.island[i];
}

describe('layer stack', () => {
  it('adds inner layers between the top and bottom copper', () => {
    const doc = board(4);
    expect(copperStack(doc)).toEqual(['top', 'in1', 'in2', 'bottom']);
    expect(doc.layers.map((l) => l.name)).toEqual(['Top Silk', 'Top', 'In1', 'In2', 'Bottom', 'Bottom Silk', 'Board']);
    const in2 = doc.layers.find((l) => l.name === 'In2')!;
    expect(in2).toMatchObject({ role: 'inner-copper', inner: 2 });
    expect(cuLayerOf(doc, in2.id)).toBe('in2');
    expect(copperStack(board(16))).toHaveLength(16);
  });

  it('removes empty inner layers and refuses to drop layers with items', () => {
    const six = board(6);
    expect(copperStack({ layers: layersForCount(six, 4).layers })).toEqual(['top', 'in1', 'in2', 'bottom']);
    expect(layersForCount(six, 2).blocked).toEqual([]);
    const busy = with_(six, [track(six, 't', 'in3', 1, 1, 5, 1), via(six, 'v', 3, 3, { from: 'in4', to: 'bottom' })]);
    expect(layersForCount(busy, 4).blocked).toEqual([
      { name: 'In3', items: 1 },
      { name: 'In4', items: 1 },
    ]);
    // growing again keeps the existing inner layers and their ids
    const grown = layersForCount({ layers: layersForCount(six, 4).layers, items: [] }, 8).layers;
    expect(grown.filter((l) => l.role === 'inner-copper').map((l) => l.id)).toEqual(['In1', 'In2', 'In3', 'In4', 'In5', 'In6']);
  });

  it('only routes on the bottom of single sided boards', () => {
    expect(routingStack(board(1))).toEqual(['bottom']);
    expect(routingStack(board(4))).toEqual(['top', 'in1', 'in2', 'bottom']);
  });

  it('describes vias by the layers they connect', () => {
    const stack = copperStack(board(6));
    expect(viaLayers({}, stack)).toEqual(stack);
    expect(viaKind({}, stack)).toBe('through');
    expect(viaLayers({ from: 'top', to: 'in2' }, stack)).toEqual(['top', 'in1', 'in2']);
    expect(viaKind({ from: 'top', to: 'in2' }, stack)).toBe('blind');
    expect(viaKind({ from: 'in4', to: 'bottom' }, stack)).toBe('blind');
    expect(viaKind({ from: 'in1', to: 'in3' }, stack)).toBe('buried');
    expect(viaSpan(stack, 'bottom', 'in4')).toEqual({ from: 'in4', to: 'bottom' });
    expect(viaSpan(stack, 'top', 'bottom')).toBeUndefined();
    expect(pairedLayer(stack, 'top')).toBe('bottom');
    expect(pairedLayer(stack, 'in2')).toBe('top');
  });
});

describe('connectivity on inner layers', () => {
  it('connects plated pads through every layer, SMD pads only on their side', () => {
    const doc = board(4);
    const d = with_(doc, [
      fp(doc, 'J1', 5, 5, [tht('1')], { 1: 'A' }),
      fp(doc, 'J2', 25, 5, [tht('1')], { 1: 'A' }),
      fp(doc, 'U1', 25, 15, [smd('1')], { 1: 'B' }),
      fp(doc, 'U2', 5, 15, [smd('1')], { 1: 'B' }),
      track(doc, 'a', 'in1', 5, 5, 25, 5),
      track(doc, 'b', 'in2', 5, 15, 25, 15),
    ]);
    const objs = copperObjects(d);
    expect(objs.find((o) => o.key === 'J1:0')!.sides).toEqual(['top', 'in1', 'in2', 'bottom']);
    expect(islandOf(d, 'J1:0')).toBe(islandOf(d, 'J2:0'));
    expect(unroutedNets(d).map((u) => u.net)).toEqual(['B']);
    expect(computePcbConnectivity(d).netOfItem.get('a')).toBe('A');
  });

  it('joins only the layers a blind or buried via spans', () => {
    const doc = board(4);
    const d = with_(doc, [
      track(doc, 'top', 'top', 0, 10, 10, 10, 'N'),
      track(doc, 'in1', 'in1', 10, 10, 20, 10, 'N'),
      track(doc, 'bot', 'bottom', 10, 10, 10, 20, 'N'),
      via(doc, 'blind', 10, 10, { from: 'top', to: 'in1' }),
      track(doc, 'in1b', 'in1', 0, 20, 5, 20, 'M'),
      track(doc, 'in2b', 'in2', 5, 20, 5, 25, 'M'),
      track(doc, 'topb', 'top', 5, 20, 5, 15, 'M'),
      via(doc, 'buried', 5, 20, { from: 'in1', to: 'in2' }),
    ]);
    expect(islandOf(d, 'top')).toBe(islandOf(d, 'in1'));
    expect(islandOf(d, 'bot')).not.toBe(islandOf(d, 'top'));
    expect(islandOf(d, 'in1b')).toBe(islandOf(d, 'in2b'));
    expect(islandOf(d, 'topb')).not.toBe(islandOf(d, 'in1b'));
    expect(copperObjects(d).find((o) => o.key === 'buried')!.sides).toEqual(['in1', 'in2']);
  });

  it('fills a ground plane on an inner layer and connects the plated GND pads', () => {
    const doc = board(4);
    const plane: ZoneItem = {
      id: 'gnd',
      kind: 'zone',
      layer: id(doc, 'in1'),
      net: 'GND',
      points: [
        { x: 0, y: 0 },
        { x: doc.width, y: 0 },
        { x: doc.width, y: doc.height },
        { x: 0, y: doc.height },
      ],
    };
    const d = with_(doc, [
      fp(doc, 'J1', 5, 5, [tht('1'), tht('2', mm(2.54))], { 1: 'GND', 2: 'SIG' }),
      fp(doc, 'J2', 30, 20, [tht('1')], { 1: 'GND' }),
      fp(doc, 'U1', 20, 10, [smd('1')], { 1: 'GND' }),
      plane,
    ]);
    const fills = fillAllZones(d);
    expect(fills.get('gnd')!.length).toBeGreaterThan(0);
    const unrouted = unroutedNets(d, computePcbConnectivity(d, fills));
    // the SMD pad on top is not reached by the inner plane
    expect(unrouted).toEqual([{ net: 'GND', missing: 1 }]);
    const drc = runDrc(d, { zoneFills: fills }).filter((v) => v.kind === 'clearance' || v.kind === 'short');
    expect(drc).toEqual([]);
  });
});

describe('DRC on multilayer boards', () => {
  it('checks clearance per layer', () => {
    const doc = board(4);
    const d = with_(doc, [
      fp(doc, 'J1', 10, 10, [tht('1')], { 1: 'A' }),
      fp(doc, 'J2', 30, 10, [tht('1')], { 1: 'A' }),
      // passes 0.1 mm from J1 on In2: the plated pad is there too
      track(doc, 'near', 'in2', 11.05, 2, 11.05, 25, 'B'),
      // crosses a top track of another net on In1: different layers
      track(doc, 'topX', 'top', 20, 2, 20, 25, 'C'),
      track(doc, 'in1X', 'in1', 15, 15, 25, 15, 'D'),
    ]);
    const v = runDrc(d).filter((x) => x.kind === 'clearance');
    expect(v.map((x) => x.items.sort().join('+'))).toEqual(['J1+near']);
  });

  it('reports vias whose layers do not exist', () => {
    const doc = board(4);
    const d = with_(doc, [via(doc, 'v1', 10, 10, { from: 'in1', to: 'in5' }), via(doc, 'v2', 20, 10, { from: 'top', to: 'in2' })]);
    expect(runDrc(d).filter((x) => x.kind === 'viaLayers').map((x) => x.items[0])).toEqual(['v1']);
  });
});

describe('autorouter on inner layers', () => {
  /** Two pads separated by walls of foreign copper on the top and the bottom layer. */
  function walled(n: number): Doc {
    const doc = board(n, [], 20, 10);
    return with_(doc, [
      fp(doc, 'A', 4, 5, [tht('1')], { 1: 'S' }),
      fp(doc, 'B', 16, 5, [tht('1')], { 1: 'S' }),
      fp(doc, 'X', 10, 1.1, [smd('1')], { 1: 'X' }),
      fp(doc, 'Y', 11, 8.9, [smd('1')], { 1: 'Y' }, 'bottom'),
      track(doc, 'wallTop', 'top', 10, 0.9, 10, 9.5, 'X'),
      track(doc, 'wallBot', 'bottom', 11, 0.5, 11, 9.1, 'Y'),
    ]);
  }

  it('routes through an inner layer when both outer layers are blocked', () => {
    const doc = walled(4);
    const r = autoroute(doc, { timeLimitMs: 15000 });
    expect(r.failed).toEqual([]);
    const inner = new Set([id(doc, 'in1'), id(doc, 'in2')]);
    expect(r.tracks.some((t) => inner.has(t.layer))).toBe(true);
    const after = with_(doc, [...r.tracks, ...r.vias]);
    expect(unroutedNets(after)).toEqual([]);
    expect(runDrc(after).filter((v) => v.kind === 'clearance' || v.kind === 'short')).toEqual([]);
  });

  it('cannot route the same board with two layers', () => {
    const r = autoroute(walled(2), { timeLimitMs: 15000 });
    expect(r.failed.map((f) => f.net)).toEqual(['S']);
  });
});

describe('fabrication output of multilayer boards', () => {
  function fourLayer(): Doc {
    const doc = board(4);
    return with_(doc, [
      fp(doc, 'J1', 5, 5, [tht('1')], { 1: 'A' }),
      track(doc, 'in1', 'in1', 5, 5, 20, 5, 'A'),
      via(doc, 'thru', 20, 5),
      via(doc, 'blind', 20, 10, { from: 'top', to: 'in1' }),
      via(doc, 'buried', 20, 15, { from: 'in1', to: 'in2' }),
    ]);
  }

  it('writes one Gerber per copper layer with its position in the stack', () => {
    const files = gerberFiles(fourLayer(), { project: 'p' });
    const cu = files.filter((f) => /_Cu\./.test(f.name));
    expect(cu.map((f) => f.name)).toEqual(['p-F_Cu.gtl', 'p-In1_Cu.g2', 'p-In2_Cu.g3', 'p-B_Cu.gbl']);
    expect(cu.map((f) => /%TF\.FileFunction,([^*]+)\*%/.exec(f.content)![1])).toEqual(['Copper,L1,Top', 'Copper,L2,Inr', 'Copper,L3,Inr', 'Copper,L4,Bot']);
    // the inner track only on In1: one stroke (D01) there, none on In2
    const strokes = (name: string) => (cu.find((f) => f.name === name)!.content.match(/D01\*/g) ?? []).length;
    expect(strokes('p-In1_Cu.g2')).toBe(1);
    expect(strokes('p-In2_Cu.g3')).toBe(0);
    // the via pads: through on all, blind top+In1, buried In1+In2
    const flashes = (name: string) => (cu.find((f) => f.name === name)!.content.match(/D03\*/g) ?? []).length;
    expect(['p-F_Cu.gtl', 'p-In1_Cu.g2', 'p-In2_Cu.g3', 'p-B_Cu.gbl'].map(flashes)).toEqual([3, 4, 3, 2]);
  });

  it('writes the blind and buried vias into drill files of their own', () => {
    const files = drillFiles(fourLayer(), 'p');
    expect(files.map((f) => f.name)).toEqual(['p-PTH.drl', 'p-NPTH.drl', 'p-L1-L2.drl', 'p-L2-L3.drl']);
    const fn = (name: string) => /TF\.FileFunction,(\S+)/.exec(files.find((f) => f.name === name)!.content)![1];
    expect(fn('p-PTH.drl')).toBe('Plated,1,4,PTH');
    expect(fn('p-L1-L2.drl')).toBe('Plated,1,2,Blind');
    expect(fn('p-L2-L3.drl')).toBe('Plated,2,3,Buried');
    // pad and through via in the PTH file
    expect(files[0].content.match(/^X/gm)).toHaveLength(2);
  });

  it('describes the stack in the README', () => {
    const readme = fabricationFiles(fourLayer(), { project: 'p' }).find((f) => f.name === 'README.txt')!.content;
    expect(readme).toContain('4 copper layers, 1.60 mm thick');
    expect(readme).toContain('Layer stack (top to bottom):');
    expect(readme).toMatch(/L1 F\.Cu +copper 35\.0 um\n +prepreg +0\.200 mm, er 4\.4, 7628\n +L2 In1\.Cu +copper 17\.5 um\n +core +1\.095 mm/);
    expect(readme).toContain('L4 B.Cu');
    expect(readme).toMatch(/p-In2_Cu\.g3 +Inner copper In2 \(L3\)/);
    expect(readme).toMatch(/p-B_Cu\.gbl +Bottom copper \(L4\)/);
    expect(readme).toMatch(/p-L2-L3\.drl +Blind\/buried vias from L2 to L3/);
  });
});
