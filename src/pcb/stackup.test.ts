// Tests for the layer stack, the impedance formulas and the Gerber job file.

import { describe, expect, it } from 'vitest';
import type { Doc } from '../model/types.ts';
import { boardThickness, defaultStackup, differentialZ, microstripZ0, offsetStriplineZ0, stackupFor, stackupOf, striplineZ0, traceGeometry, traceZ0, widthForImpedance } from './stackup.ts';
import { createPcbDoc } from './defaults.ts';
import { layersForCount } from './stack.ts';
import { fabricationFiles } from './fab/index.ts';
import { mm, toMm } from './units.ts';

/** complete elliptic integral of the first kind (arithmetic-geometric mean) */
function ellipticK(k: number): number {
  let a = 1;
  let b = Math.sqrt(1 - k * k);
  for (let i = 0; i < 30; i++) [a, b] = [(a + b) / 2, Math.sqrt(a * b)];
  return Math.PI / (2 * a);
}

function multilayer(count: number): Doc {
  const doc = createPcbDoc(mm(50), mm(40));
  doc.pcb!.rules.copperLayers = count;
  doc.layers = layersForCount(doc, count).layers;
  return doc;
}

describe('default stack', () => {
  it('has one dielectric per gap and the usual thickness', () => {
    for (const [n, total] of [
      [2, 1.6],
      [4, 1.6],
      [8, 1.6],
      [12, 2.0],
      [16, 2.4],
    ]) {
      const s = defaultStackup(n);
      expect(s.dielectrics).toHaveLength(n - 1);
      expect(toMm(boardThickness(s, n))).toBeCloseTo(total, 6);
      expect(s.dielectrics.every((d) => d.thickness > mm(0.05))).toBe(true);
    }
    const four = defaultStackup(4);
    expect(four.dielectrics.map((d) => d.kind)).toEqual(['prepreg', 'core', 'prepreg']);
    expect(toMm(four.dielectrics[0].thickness)).toBeCloseTo(0.2, 6);
    // single sided: no dielectric between copper, the board is still 1.6 mm
    expect(defaultStackup(1).dielectrics).toEqual([]);
    expect(toMm(boardThickness(defaultStackup(1), 1))).toBeCloseTo(1.6, 6);
  });

  it('uses a stored stack only when it fits the layer count', () => {
    const stored = { ...defaultStackup(4), outerCopper: mm(0.07) };
    expect(stackupFor(4, stored)).toBe(stored);
    expect(stackupFor(6, stored).dielectrics).toHaveLength(5);
    const doc = multilayer(4);
    doc.pcb!.stackup = stored;
    expect(stackupOf(doc).outerCopper).toBe(mm(0.07));
  });
});

describe('impedance', () => {
  it('gives 50 ohm for a 3 mm microstrip on 1.6 mm FR-4', () => {
    const z = microstripZ0(mm(3.0), mm(1.6), mm(0.035), 4.5);
    expect(z).toBeGreaterThan(48);
    expect(z).toBeLessThan(52);
  });

  it('falls with the width and rises with the height', () => {
    const h = mm(0.2);
    expect(microstripZ0(mm(0.2), h, mm(0.035), 4.4)).toBeGreaterThan(microstripZ0(mm(0.4), h, mm(0.035), 4.4));
    expect(microstripZ0(mm(0.3), mm(0.3), mm(0.035), 4.4)).toBeGreaterThan(microstripZ0(mm(0.3), mm(0.2), mm(0.035), 4.4));
  });

  it('matches the exact stripline formula for thin copper', () => {
    for (const [w, b, er] of [
      [0.15, 0.5, 4.4],
      [0.3, 0.8, 4.2],
      [0.1, 0.4, 3.7],
    ]) {
      const k = 1 / Math.cosh((Math.PI * w) / (2 * b));
      const exact = ((30 * Math.PI) / Math.sqrt(er)) * (ellipticK(k) / ellipticK(Math.sqrt(1 - k * k)));
      expect(striplineZ0(mm(w), mm(b), 0, er) / exact).toBeCloseTo(1, 2);
    }
    // thicker copper: lower impedance
    expect(striplineZ0(mm(0.15), mm(0.5), mm(0.035), 4.4)).toBeLessThan(striplineZ0(mm(0.15), mm(0.5), 0, 4.4));
  });

  it('treats a centred trace like a stripline and an offset one in between', () => {
    const t = mm(0.0175);
    const centred = offsetStriplineZ0(mm(0.15), mm(0.2), mm(0.2), t, 4.4);
    expect(centred).toBeCloseTo(striplineZ0(mm(0.15), mm(0.4) + t, t, 4.4), 6);
    const offset = offsetStriplineZ0(mm(0.15), mm(0.2), mm(1), t, 4.4);
    expect(offset).toBeGreaterThan(centred);
    expect(offset).toBeLessThan(striplineZ0(mm(0.15), mm(2) + t, t, 4.4));
  });

  it('couples pairs: below twice the single impedance, closer for a wide gap', () => {
    const g = traceGeometry(defaultStackup(4), 4, 0)!;
    const z0 = traceZ0(g, mm(0.2));
    const tight = differentialZ(g, mm(0.2), mm(0.15));
    const wide = differentialZ(g, mm(0.2), mm(2));
    expect(tight).toBeLessThan(wide);
    expect(wide).toBeLessThan(2 * z0);
    expect(wide).toBeGreaterThan(1.95 * z0);
  });

  it('describes outer and inner layers against their neighbours', () => {
    const s = defaultStackup(4);
    expect(traceGeometry(s, 4, 0)).toMatchObject({ model: 'microstrip', h1: s.dielectrics[0].thickness });
    expect(traceGeometry(s, 4, 3)).toMatchObject({ model: 'microstrip', h1: s.dielectrics[2].thickness });
    expect(traceGeometry(s, 4, 1)).toMatchObject({ model: 'stripline', h1: s.dielectrics[0].thickness, h2: s.dielectrics[1].thickness });
    expect(traceGeometry(defaultStackup(1), 1, 0)).toBeUndefined();
  });

  it('finds the width for a target impedance', () => {
    const g = traceGeometry(defaultStackup(4), 4, 0)!;
    const w = widthForImpedance(g, 50)!;
    expect(traceZ0(g, w)).toBeCloseTo(50, 3);
    // a 0.2 mm prepreg needs roughly 0.35 mm for 50 ohm
    expect(toMm(w)).toBeGreaterThan(0.3);
    expect(toMm(w)).toBeLessThan(0.42);
    const wd = widthForImpedance(g, 90, mm(0.2))!;
    expect(differentialZ(g, wd, mm(0.2))).toBeCloseTo(90, 3);
    // narrower than 0.02 mm would be needed
    expect(widthForImpedance(g, 500)).toBeUndefined();
  });
});

describe('Gerber job file', () => {
  it('lists the board, the material stack and every Gerber file', () => {
    const doc = multilayer(4);
    const files = fabricationFiles(doc, { project: 'p' });
    const job = JSON.parse(files.find((f) => f.name === 'p-job.gbrjob')!.content);
    expect(job.GeneralSpecs).toMatchObject({ LayerNumber: 4, BoardThickness: 1.6, Size: { X: 50, Y: 40 } });
    expect(job.GeneralSpecs.ProjectId.GUID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    const copper = job.MaterialStackup.filter((m: { Type: string }) => m.Type === 'Copper');
    expect(copper.map((m: { Name: string }) => m.Name)).toEqual(['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu']);
    expect(job.MaterialStackup.filter((m: { Type: string }) => m.Type === 'Dielectric')).toHaveLength(3);
    const gerbers = files.filter((f) => /\.g(tl|bl|\d+|ts|bs|tp|bp|to|bo|m1)$/.test(f.name));
    expect(job.FilesAttributes.map((f: { Path: string }) => f.Path)).toEqual(gerbers.map((f) => f.name));
    expect(job.FilesAttributes.find((f: { Path: string }) => f.Path === 'p-In1_Cu.g2').FileFunction).toBe('Copper,L2,Inr');
    expect(job.DesignRules.map((r: { Layers: string }) => r.Layers)).toEqual(['Outer', 'Inner']);
  });

  it('takes an edited stack into the job file and the README', () => {
    const doc = multilayer(2);
    doc.pcb!.stackup = { outerCopper: mm(0.07), innerCopper: mm(0.035), dielectrics: [{ kind: 'core', thickness: mm(0.8), er: 4.3, material: 'FR-4' }] };
    const files = fabricationFiles(doc, { project: 'p' });
    const job = JSON.parse(files.find((f) => f.name === 'p-job.gbrjob')!.content);
    expect(job.GeneralSpecs.BoardThickness).toBeCloseTo(0.94, 6);
    expect(job.MaterialStackup.find((m: { Type: string }) => m.Type === 'Dielectric')).toMatchObject({ Thickness: 0.8, DielectricConstant: 4.3 });
    const readme = files.find((f) => f.name === 'README.txt')!.content;
    expect(readme).toContain('2 copper layers, 0.94 mm thick');
    expect(readme).toMatch(/L1 F\.Cu +copper 70\.0 um/);
  });
});
