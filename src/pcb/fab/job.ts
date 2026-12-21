// Gerber job file (.gbrjob, Ucamco 2022): board size and thickness, the
// material stack from top to bottom, the design rules and the function of
// every Gerber file, so the board house needs no separate drawing.

import type { Doc } from '../../model/types.ts';
import { toMm } from '../units.ts';
import { outlineBounds, boardVertices } from '../outline.ts';
import { copperStack } from '../stack.ts';
import { boardThickness, copperThickness, stackupOf } from '../stackup.ts';
import type { FabFile } from './types.ts';

const r4 = (units: number) => Math.round(toMm(units) * 10000) / 10000;

/** KiCad style copper layer names, top to bottom. */
export function copperLayerNames(count: number): string[] {
  return Array.from({ length: count }, (_, i) => (i === 0 ? 'F.Cu' : i === count - 1 ? 'B.Cu' : `In${i}.Cu`));
}

/** Deterministic RFC 4122 style id from the project name. */
function projectGuid(name: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < name.length; i++) {
    h1 = Math.imul(h1 ^ name.charCodeAt(i), 16777619) >>> 0;
    h2 = Math.imul(h2 + name.charCodeAt(i), 2246822519) >>> 0;
  }
  const hex = (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(2);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function gerberJob(doc: Doc, project: string, gerbers: FabFile[], version: string, now = new Date()): FabFile {
  const count = copperStack(doc).length;
  const s = stackupOf(doc);
  const rules = doc.pcb?.rules;
  const b = outlineBounds(boardVertices(doc));
  const names = copperLayerNames(count);
  const mask = s.mask ?? 0;
  const material: Record<string, unknown>[] = [{ Type: 'Legend', Color: 'White', Name: 'Top Silk Screen' }];
  if (mask) material.push({ Type: 'SolderMask', Color: 'Green', Thickness: r4(mask), Name: 'Top Solder Mask' });
  for (let i = 0; i < count; i++) {
    material.push({ Type: 'Copper', Thickness: r4(copperThickness(s, count, i)), Name: names[i] });
    const d = s.dielectrics[i];
    if (i < count - 1 && d) {
      material.push({
        Type: 'Dielectric',
        Thickness: r4(d.thickness),
        Material: 'FR4',
        DielectricConstant: d.er,
        Name: `${names[i]}/${names[i + 1]}`,
        Notes: `${d.kind === 'core' ? 'Core' : 'Prepreg'}${d.material ? ` ${d.material}` : ''}`,
      });
    }
  }
  if (mask) material.push({ Type: 'SolderMask', Color: 'Green', Thickness: r4(mask), Name: 'Bottom Solder Mask' });
  material.push({ Type: 'Legend', Color: 'White', Name: 'Bottom Silk Screen' });

  const attr = (content: string, key: string) => new RegExp(`%TF\\.${key},([^*]*)\\*%`).exec(content)?.[1];
  const files = gerbers.flatMap((f) => {
    const fn = attr(f.content, 'FileFunction');
    return fn ? [{ Path: f.name, FileFunction: fn, FilePolarity: attr(f.content, 'FilePolarity') ?? 'Positive' }] : [];
  });
  const clearance = rules ? r4(rules.clearance) : undefined;
  const ruleSet = (layers: string) =>
    rules ? { Layers: layers, PadToPad: clearance, PadToTrack: clearance, TrackToTrack: clearance, MinLineWidth: r4(rules.minTrackWidth), TrackToRegion: clearance, RegionToRegion: clearance } : undefined;
  const job = {
    Header: {
      GenerationSoftware: { Vendor: 'pueski.de', Application: 'BlackBoard Next', Version: version },
      CreationDate: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    },
    GeneralSpecs: {
      ProjectId: { Name: project, GUID: projectGuid(project), Revision: 'rev?' },
      Size: { X: r4(b.w), Y: r4(b.h) },
      LayerNumber: count,
      BoardThickness: r4(boardThickness(s, count)),
    },
    DesignRules: [ruleSet('Outer'), ...(count > 2 ? [ruleSet('Inner')] : [])].filter(Boolean),
    FilesAttributes: files,
    MaterialStackup: material,
  };
  return { name: `${project}-job.gbrjob`, content: `${JSON.stringify(job, null, 2)}\n` };
}
