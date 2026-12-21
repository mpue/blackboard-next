// Tests for net classes: matching, rules per net, DRC, zone fills and autorouter.

import { describe, expect, it } from 'vitest';
import type { DesignRules, Doc, FootprintItem, Item, PadDef, TrackItem, ZoneItem } from '../model/types.ts';
import { assignNetClass, DEFAULT_CLASS, globMatch, maxClearance, netClassOf, netRulesOf, netsByClass, pairClearance } from './netclass.ts';
import { createPcbDoc, defaultRules } from './defaults.ts';
import { trackWidthFor, viaSizeFor } from './route.ts';
import { runDrc } from './drc.ts';
import { fillAllZones } from './zones.ts';
import { autoroute } from './autoroute.ts';
import { mm } from './units.ts';

const tht = (num: string, x = 0, y = 0): PadDef => ({ num, x, y, shape: 'circle', w: mm(1.6), h: mm(1.6), drill: mm(0.8) });

function fp(id: string, x: number, y: number, pads: PadDef[], nets: Record<string, string>): FootprintItem {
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
    footprint: { id: 'test', name: 'test', description: '', category: 'test', pads, silk: [], courtyard: { x: 0, y: 0, w: 0, h: 0 } },
  };
}

const track = (id: string, x1: number, y1: number, x2: number, y2: number, net: string, width = mm(0.3), layer = 'L1'): TrackItem => ({
  id,
  kind: 'track',
  layer,
  x1: mm(x1),
  y1: mm(y1),
  x2: mm(x2),
  y2: mm(y2),
  width,
  net,
});

const HV = { name: 'HV', nets: ['MAINS*'], clearance: mm(1), trackWidth: mm(0.8), viaDiameter: mm(1.2), viaDrill: mm(0.6) };

function board(w: number, h: number, items: Item[], rules: Partial<DesignRules> = {}): Doc {
  const doc = createPcbDoc(mm(w), mm(h));
  return { ...doc, items, pcb: { ...doc.pcb!, rules: { ...doc.pcb!.rules, ...rules } } };
}

describe('net class matching', () => {
  it('matches names and patterns case insensitively', () => {
    expect(globMatch('USB_D*', 'usb_d+')).toBe(true);
    expect(globMatch('USB_D?', 'USB_D-')).toBe(true);
    expect(globMatch('USB_D?', 'USB_DP1')).toBe(false);
    expect(globMatch('V+', 'v+')).toBe(true);
    expect(globMatch('V+', 'VV')).toBe(false);
    expect(globMatch('', 'GND')).toBe(false);
  });

  it('prefers an exact name over a pattern, else the first matching class', () => {
    const rules: DesignRules = {
      ...defaultRules(),
      netClasses: [
        { name: 'A', nets: ['SIG*'] },
        { name: 'B', nets: ['SIG*', 'CLK'] },
        { name: 'C', nets: ['SIG3'] },
      ],
    };
    expect(netClassOf(rules, 'SIG1')?.name).toBe('A');
    expect(netClassOf(rules, 'sig3')?.name).toBe('C');
    expect(netClassOf(rules, 'CLK')?.name).toBe('B');
    expect(netClassOf(rules, 'GND')).toBeUndefined();
    expect(netClassOf(rules, undefined)).toBeUndefined();
  });

  it('resolves the rules of a net with the design rules as fallback', () => {
    const rules: DesignRules = { ...defaultRules(), netClasses: [{ name: 'Thin', nets: ['DATA'], trackWidth: mm(0.15) }, HV] };
    const of = netRulesOf(rules);
    expect(of('DATA')).toEqual({ className: 'Thin', trackWidth: mm(0.15), clearance: rules.clearance, viaDiameter: rules.viaDiameter, viaDrill: rules.viaDrill });
    expect(of('MAINS_L').trackWidth).toBe(mm(0.8));
    // without a class: supply nets get the power width
    expect(of('GND')).toMatchObject({ className: DEFAULT_CLASS, trackWidth: rules.powerTrackWidth });
    expect(of('X')).toMatchObject({ className: DEFAULT_CLASS, trackWidth: rules.trackWidth });
    expect(pairClearance(of, 'MAINS_L', 'X')).toBe(mm(1));
    expect(pairClearance(of, 'X', undefined)).toBe(rules.clearance);
    expect(maxClearance(rules)).toBe(mm(1));
  });

  it('moves a net between classes', () => {
    let rules: DesignRules = { ...defaultRules(), netClasses: [{ name: 'A', nets: ['N1', 'N2'] }, { name: 'B', nets: [] }] };
    rules = assignNetClass(rules, 'n1', 'B');
    expect(rules.netClasses!.map((c) => c.nets)).toEqual([['N2'], ['n1']]);
    rules = assignNetClass(rules, 'N1', DEFAULT_CLASS);
    expect(rules.netClasses!.map((c) => c.nets)).toEqual([['N2'], []]);
  });

  it('groups the nets of a board by class', () => {
    const rules: DesignRules = { ...defaultRules(), netClasses: [HV] };
    expect([...netsByClass(rules, ['MAINS_N', 'GND', 'MAINS_L'])]).toEqual([
      ['HV', ['MAINS_L', 'MAINS_N']],
      [DEFAULT_CLASS, ['GND']],
    ]);
  });

  it('gives routing the width and via size of the class', () => {
    const doc = board(30, 20, [], { netClasses: [HV] });
    expect(trackWidthFor(doc, 'MAINS_L')).toBe(mm(0.8));
    expect(trackWidthFor(doc, 'GND')).toBe(doc.pcb!.rules.powerTrackWidth);
    expect(viaSizeFor(doc, 'MAINS_N')).toEqual({ diameter: mm(1.2), drill: mm(0.6) });
    expect(viaSizeFor(doc, 'SIG')).toEqual({ diameter: doc.pcb!.rules.viaDiameter, drill: doc.pcb!.rules.viaDrill });
  });
});

describe('net classes in the DRC', () => {
  // two parallel tracks 0.5 mm apart (edge to edge)
  const items = (): Item[] => [
    fp('A', 5, 5, [tht('1')], { 1: 'MAINS_L' }),
    fp('B', 25, 5, [tht('1')], { 1: 'MAINS_L' }),
    fp('C', 5, 15, [tht('1')], { 1: 'SIG' }),
    fp('D', 25, 15, [tht('1')], { 1: 'SIG' }),
    track('t1', 5, 5, 25, 5, 'MAINS_L'),
    track('t2', 5, 15, 25, 15, 'SIG'),
    track('t3', 8, 5.8, 22, 5.8, 'OTHER'),
  ];

  it('needs the larger clearance of both classes', () => {
    const plain = runDrc(board(30, 20, items())).filter((v) => v.kind === 'clearance');
    expect(plain).toEqual([]);
    const classed = runDrc(board(30, 20, items(), { netClasses: [HV] })).filter((v) => v.kind === 'clearance');
    expect(classed).toHaveLength(1);
    expect(classed[0].nets).toEqual(['MAINS_L', 'OTHER']);
    expect(classed[0].required).toBe(mm(1));
    expect(classed[0].actual).toBeCloseTo(mm(0.5), 6);
  });
});

describe('net classes in zone fills', () => {
  it('keeps the clearance of the class of the other net', () => {
    const zone: ZoneItem = {
      id: 'z',
      kind: 'zone',
      layer: 'L1',
      net: 'GND',
      points: [
        { x: 0, y: 0 },
        { x: mm(30), y: 0 },
        { x: mm(30), y: mm(20) },
        { x: 0, y: mm(20) },
      ],
    };
    const doc = board(30, 20, [fp('A', 5, 10, [tht('1')], { 1: 'MAINS_L' }), fp('B', 25, 10, [tht('1')], { 1: 'MAINS_L' }), track('t', 5, 10, 25, 10, 'MAINS_L'), fp('G', 15, 3, [tht('1')], { 1: 'GND' }), zone], {
      netClasses: [HV],
    });
    const fills = fillAllZones(doc);
    // nearest fill point to the track centre line: clearance + half the width
    let near = Infinity;
    for (const poly of fills.get('z')!) for (const ring of poly) for (const p of ring) if (p.x > mm(6) && p.x < mm(24)) near = Math.min(near, Math.abs(p.y - mm(10)));
    expect(near).toBeGreaterThan(mm(1) + mm(0.15) - mm(0.02));
    expect(runDrc(doc, { zoneFills: fills }).filter((v) => v.kind === 'clearance')).toEqual([]);
  });
});

describe('net classes in the autorouter', () => {
  it('routes with the width, clearance and vias of the class', () => {
    const items: Item[] = [
      fp('A', 5, 10, [tht('1')], { 1: 'MAINS_L' }),
      fp('B', 35, 10, [tht('1')], { 1: 'MAINS_L' }),
      fp('C', 5, 13, [tht('1')], { 1: 'SIG' }),
      fp('D', 35, 13, [tht('1')], { 1: 'SIG' }),
    ];
    const doc = board(40, 25, items, { netClasses: [HV] });
    const r = autoroute(doc);
    expect(r.failed).toEqual([]);
    const mains = r.tracks.filter((t) => t.net === 'MAINS_L');
    expect(mains.length).toBeGreaterThan(0);
    expect(mains.every((t) => t.width === mm(0.8))).toBe(true);
    expect(r.tracks.filter((t) => t.net === 'SIG').every((t) => t.width === doc.pcb!.rules.trackWidth)).toBe(true);
    for (const v of r.vias.filter((v) => v.net === 'MAINS_L')) expect(v).toMatchObject({ diameter: mm(1.2), drill: mm(0.6) });
    const after = { ...doc, items: [...doc.items, ...r.tracks, ...r.vias] };
    expect(runDrc(after).filter((v) => v.kind === 'clearance' || v.kind === 'short')).toEqual([]);
  });
});
