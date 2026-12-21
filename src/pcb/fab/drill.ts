// Excellon drill files (metric, decimal coordinates) for plated and non plated
// holes. Same origin and orientation as the Gerber files (Y flipped).

import type { Doc } from '../../model/types.ts';
import { toMm } from '../units.ts';
import { holes, type Hole } from './layers.ts';
import { copperStack } from '../stack.ts';
import { GENERATOR, VERSION, safeProjectName, type FabFile } from './types.ts';

const mm3 = (u: number) => {
  const v = toMm(u);
  return (Math.abs(v) < 5e-4 ? 0 : v).toFixed(3);
};

export function excellon(doc: Doc, hs: Hole[], fileFunction: string): string {
  const sizes = [...new Set(hs.map((h) => mm3(h.d)))].sort((a, b) => parseFloat(a) - parseFloat(b));
  const out = [
    'M48',
    `; DRILL file {BlackBoard Next ${VERSION}}`,
    '; FORMAT={-:-/ absolute / metric / decimal}',
    `; #@! TF.GenerationSoftware,${GENERATOR}`,
    `; #@! TF.FileFunction,${fileFunction}`,
    'FMAT,2',
    'METRIC,TZ',
    ...sizes.map((s, i) => `T${i + 1}C${s}`),
    '%',
    'G90',
    'G05',
  ];
  sizes.forEach((s, i) => {
    out.push(`T${i + 1}`);
    for (const h of hs) if (mm3(h.d) === s) out.push(`X${mm3(h.x)}Y${mm3(doc.height - h.y)}`);
  });
  out.push('M30');
  return out.join('\n') + '\n';
}

/**
 * `<project>-PTH.drl` (plated pads and through vias), `<project>-NPTH.drl`
 * and one file per layer pair of blind/buried vias (`<project>-L1-L2.drl`).
 */
export function drillFiles(doc: Doc, project: string): FabFile[] {
  const p = safeProjectName(project);
  const hs = holes(doc);
  const layers = Math.max(2, copperStack(doc).length);
  const pairs = new Map<string, Hole[]>();
  for (const h of hs) if (h.span) (pairs.get(h.span.join('-')) ?? pairs.set(h.span.join('-'), []).get(h.span.join('-'))!).push(h);
  const spans = [...pairs.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return [
    { name: `${p}-PTH.drl`, content: excellon(doc, hs.filter((h) => h.plated && !h.span), `Plated,1,${layers},PTH`) },
    { name: `${p}-NPTH.drl`, content: excellon(doc, hs.filter((h) => !h.plated), `NonPlated,1,${layers},NPTH`) },
    ...spans.map((k) => {
      const [a, b] = k.split('-').map(Number);
      const kind = a === 1 || b === layers ? 'Blind' : 'Buried';
      return { name: `${p}-L${a}-L${b}.drl`, content: excellon(doc, pairs.get(k)!, `Plated,${a},${b},${kind}`) };
    }),
  ];
}
