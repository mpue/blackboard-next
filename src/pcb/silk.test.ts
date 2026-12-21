// Tests for the silkscreen: designators and values (placement, moving,
// visibility), their Gerber output clipped at pads, and the silk DRC.

import { describe, expect, it } from 'vitest';
import type { Doc, FootprintItem, Item, LineItem, PadDef, SilkSettings, TextItem } from '../model/types.ts';
import { createPcbDoc } from './defaults.ts';
import { DEFAULT_TEXT_SIZE, labelAt, labelLocal, labelSegments, placeLabel, placedLabels } from './silk.ts';
import { gerberFiles } from './fab/gerber.ts';
import { runDrc, type DrcKind } from './drc.ts';
import { mm } from './units.ts';

const tht = (num: string, x = 0, y = 0): PadDef => ({ num, x, y, shape: 'circle', w: mm(1.6), h: mm(1.6), drill: mm(0.8) });

function fp(name: string, x: number, y: number, extra: Partial<FootprintItem> = {}): FootprintItem {
  return {
    id: name,
    kind: 'footprint',
    layer: 'L1',
    x: mm(x),
    y: mm(y),
    rotation: 0,
    side: 'top',
    name,
    value: '10k',
    nets: {},
    footprint: {
      id: 'R',
      name: 'R',
      description: '',
      category: 'Resistors',
      pads: [tht('1'), tht('2', mm(7.62))],
      silk: [],
      courtyard: { x: -mm(1), y: -mm(1), w: mm(9.62), h: mm(2) },
      refPos: { x: mm(3.81), y: -mm(2) },
    },
    ...extra,
  };
}

const board = (items: Item[], silk?: SilkSettings): Doc => {
  const doc = createPcbDoc(mm(40), mm(30));
  return { ...doc, items, pcb: { ...doc.pcb!, ...(silk ? { silk } : {}) } };
};

const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

const kinds = (doc: Doc, prefix = 'silk') => runDrc(doc).filter((v) => v.kind.startsWith(prefix)).map((v) => v.kind as DrcKind);

describe('labels', () => {
  it('places the designator at refPos and hides the value by default', () => {
    const r = fp('R1', 10, 10);
    const ref = placeLabel(r, 'ref');
    near(ref.at, { x: mm(13.81), y: mm(8) });
    expect(ref).toMatchObject({ text: 'R1', size: DEFAULT_TEXT_SIZE, visible: true, rotation: 0 });
    expect(ref.width).toBeCloseTo(mm(0.15), 9);
    const value = placeLabel(r, 'value');
    expect(value.visible).toBe(false);
    // below the courtyard
    near(value.at, { x: mm(13.81), y: mm(11.8) });
    expect(placeLabel(r, 'value', { showValues: true }).visible).toBe(true);
    expect(placeLabel({ ...r, valueLabel: { visible: true } }, 'value').visible).toBe(true);
    expect(placeLabel({ ...r, refLabel: { visible: false } }, 'ref').visible).toBe(false);
    expect(placedLabels(board([r])).map((l) => l.kind)).toEqual(['ref']);
  });

  it('keeps texts upright and mirrors them on the bottom side', () => {
    expect(placeLabel(fp('R1', 10, 10, { rotation: 180 }), 'ref').rotation).toBe(0);
    expect(placeLabel(fp('R1', 10, 10, { rotation: 90 }), 'ref').rotation).toBe(90);
    expect(placeLabel(fp('R1', 10, 10, { rotation: 0, refLabel: { rotation: 90 } }), 'ref').rotation).toBe(90);
    // mirrored footprint: +90° becomes -90°, which reads upright as 90°
    const bottom = fp('R1', 10, 10, { side: 'bottom', refLabel: { rotation: 90 } });
    expect(placeLabel(bottom, 'ref').rotation).toBe(90);
    expect(placeLabel({ ...bottom, rotation: 90 }, 'ref').rotation).toBe(0);
    // mirrored strokes: the first stroke of "R" starts right of the centre
    const segs = labelSegments(placeLabel(fp('R', 10, 10, { side: 'bottom' }), 'ref'));
    expect(segs[0].x1).toBeGreaterThan(placeLabel(fp('R', 10, 10, { side: 'bottom' }), 'ref').at.x);
  });

  it('moves with its footprint and is dragged in footprint coordinates', () => {
    const r = fp('R1', 10, 10, { rotation: 90 });
    const target = { x: mm(5), y: mm(20) };
    const local = labelLocal(r, target);
    const moved = { ...r, refLabel: { x: local.x, y: local.y } };
    near(placeLabel(moved, 'ref').at, target);
    // the footprint moves: the label goes along
    near(placeLabel({ ...moved, x: moved.x + mm(3) }, 'ref').at, { x: target.x + mm(3), y: target.y });
    // picked by its text block
    const doc = board([moved]);
    expect(labelAt(doc, target, ['top'])?.fp.id).toBe('R1');
    expect(labelAt(doc, target, ['bottom'])).toBeUndefined();
    expect(labelAt(doc, { x: target.x + mm(3), y: target.y + mm(3) }, ['top'])).toBeUndefined();
  });

  it('takes size and stroke from the board defaults unless set per label', () => {
    const r = fp('R1', 10, 10, { valueLabel: { visible: true, size: mm(0.8) } });
    expect(placeLabel(r, 'ref', { textSize: mm(1.5) })).toMatchObject({ size: mm(1.5) });
    expect(placeLabel(r, 'ref', { textSize: mm(1.5) }).width).toBeCloseTo(mm(0.225), 9);
    expect(placeLabel(r, 'ref', { textSize: mm(1.5), textWidth: mm(0.2) }).width).toBeCloseTo(mm(0.2), 9);
    expect(placeLabel(r, 'value', { textSize: mm(1.5) }).size).toBeCloseTo(mm(0.8), 9);
  });
});

describe('silkscreen Gerber', () => {
  const silkTop = (doc: Doc) => gerberFiles(doc, { project: 'p' }).find((f) => f.name === 'p-F_Silkscreen.gto')!.content;

  it('writes designators, visible values and clears the pads', () => {
    const plain = silkTop(board([fp('R1', 10, 10)]));
    const withValue = silkTop(board([fp('R1', 10, 10, { valueLabel: { visible: true } })]));
    const strokes = (s: string) => (s.match(/D01\*/g) ?? []).length;
    expect(strokes(withValue)).toBeGreaterThan(strokes(plain));
    // clear polarity flashes for the two pad openings
    expect(plain).toContain('%LPC*%');
    expect(plain.slice(plain.indexOf('%LPC*%')).match(/D03\*/g)).toHaveLength(2);
    const unclipped = silkTop(board([fp('R1', 10, 10)], { clipPads: false }));
    expect(unclipped).not.toContain('%LPC*%');
  });
});

describe('silkscreen DRC', () => {
  const line = (id: string, x1: number, y1: number, x2: number, y2: number, thickness = mm(0.15), layer = 'L0'): LineItem => ({
    id,
    kind: 'line',
    layer,
    x1: mm(x1),
    y1: mm(y1),
    x2: mm(x2),
    y2: mm(y2),
    color: '#fff',
    thickness,
    startType: 'STRAIGHT',
    endType: 'STRAIGHT',
  });

  it('is quiet for a tidy board', () => {
    expect(kinds(board([fp('R1', 10, 10), fp('R2', 10, 20)]))).toEqual([]);
  });

  it('finds silkscreen on pads, thin lines, small and overlapping texts and print beyond the edge', () => {
    expect(kinds(board([fp('R1', 10, 10, { refLabel: { x: 0, y: 0 } })]))).toEqual(['silkOverPad']);
    expect(kinds(board([fp('R1', 10, 10), line('l', 20, 20, 30, 20, mm(0.08))]))).toEqual(['silkWidth']);
    expect(kinds(board([fp('R1', 10, 10, { refLabel: { size: mm(0.5) } })]))).toEqual(['silkTextSize']);
    const text: TextItem = { id: 't', kind: 'text', layer: 'L0', x: mm(20), y: mm(25), text: 'tiny', font: 'Arial', fontSize: mm(0.6), rotation: 0, textType: 'TEXT', color: '#fff' };
    expect(kinds(board([text]))).toEqual(['silkTextSize']);
    expect(kinds(board([fp('R1', 10, 10), fp('R2', 10.5, 10.3)]))).toContain('silkOverlap');
    expect(kinds(board([fp('R1', 10, 1.5)]))).toEqual(['silkOutsideBoard']);
  });

  it('checks the bottom silkscreen against the pads of the bottom side', () => {
    const r = fp('R1', 10, 10, { side: 'bottom', layer: 'L2', refLabel: { x: 0, y: 0 } });
    expect(runDrc(board([r])).filter((v) => v.kind === 'silkOverPad').map((v) => v.items)).toEqual([['R1']]);
  });
});
