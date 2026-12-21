// Copper layer stack: the outer sides and the inner layers of multilayer
// boards, their layer ids, the layers a via connects and changing the number
// of copper layers.

import type { CuLayer, Doc, Layer, ViaItem } from '../model/types.ts';
import { MAX_COPPER_LAYERS } from '../model/types.ts';

/** Copper layer of a document layer, undefined for non copper layers. */
export function cuLayerOf(doc: Pick<Doc, 'layers'>, layerId: string): CuLayer | undefined {
  const l = doc.layers.find((x) => x.id === layerId);
  return l ? cuOfLayer(l) : undefined;
}

export function cuOfLayer(l: Layer): CuLayer | undefined {
  if (l.role === 'top-copper') return 'top';
  if (l.role === 'bottom-copper') return 'bottom';
  if (l.role === 'inner-copper' && l.inner) return `in${l.inner}`;
  return undefined;
}

/** Copper layers of the board from top to bottom. */
export function copperStack(doc: Pick<Doc, 'layers'>): CuLayer[] {
  const inner = doc.layers
    .filter((l) => l.role === 'inner-copper' && l.inner)
    .map((l) => l.inner!)
    .sort((a, b) => a - b)
    .map((n): CuLayer => `in${n}`);
  const has = (role: string) => doc.layers.some((l) => l.role === role);
  return [...(has('top-copper') ? (['top'] as CuLayer[]) : []), ...inner, ...(has('bottom-copper') ? (['bottom'] as CuLayer[]) : [])];
}

/** Copper layers tracks may use: only the bottom on single sided boards. */
export function routingStack(doc: Pick<Doc, 'layers' | 'pcb'>): CuLayer[] {
  const stack = copperStack(doc);
  if (doc.pcb?.rules.copperLayers === 1) {
    if (stack.includes('bottom')) return ['bottom'];
    return stack.slice(0, 1);
  }
  return stack;
}

/** Document layer id of a copper layer. */
export function layerIdOf(doc: Pick<Doc, 'layers'>, cu: CuLayer): string | undefined {
  return doc.layers.find((l) => cuOfLayer(l) === cu)?.id;
}

export const isInner = (cu: CuLayer) => cu !== 'top' && cu !== 'bottom';

/** Copper layers a via exists on: the layers between from and to, or all of them. */
export function viaLayers(via: Pick<ViaItem, 'from' | 'to'>, stack: readonly CuLayer[]): CuLayer[] {
  if (!via.from || !via.to) return [...stack];
  const a = stack.indexOf(via.from);
  const b = stack.indexOf(via.to);
  // a span with a missing layer degrades to the layers that are left
  if (a < 0 && b < 0) return [];
  const i = a < 0 ? b : a;
  const j = b < 0 ? a : b;
  return stack.slice(Math.min(i, j), Math.max(i, j) + 1);
}

export type ViaKind = 'through' | 'blind' | 'buried';

/** Through: all layers; blind: from an outer layer into the board; buried: inner layers only. */
export function viaKind(via: Pick<ViaItem, 'from' | 'to'>, stack: readonly CuLayer[]): ViaKind {
  const span = viaLayers(via, stack);
  if (span.length >= stack.length) return 'through';
  const outer = span[0] === stack[0] || span[span.length - 1] === stack[stack.length - 1];
  return outer ? 'blind' : 'buried';
}

/** Normalised span: from is above to; undefined for through vias. */
export function viaSpan(stack: readonly CuLayer[], a: CuLayer, b: CuLayer): { from: CuLayer; to: CuLayer } | undefined {
  const i = stack.indexOf(a);
  const j = stack.indexOf(b);
  if (i < 0 || j < 0 || i === j) return undefined;
  const lo = Math.min(i, j);
  const hi = Math.max(i, j);
  if (lo === 0 && hi === stack.length - 1) return undefined;
  return { from: stack[lo], to: stack[hi] };
}

/** Next/previous routing layer (wraps around). */
export function adjacentLayer(stack: readonly CuLayer[], cu: CuLayer, dir: 1 | -1): CuLayer {
  const i = stack.indexOf(cu);
  if (i < 0) return stack[0];
  return stack[(i + dir + stack.length) % stack.length];
}

/**
 * The layer a via switches to: the opposite outer side from an outer layer,
 * the bottom from an inner one (like the layer pair of other EDA tools).
 */
export function pairedLayer(stack: readonly CuLayer[], cu: CuLayer): CuLayer {
  if (stack.length < 2) return cu;
  if (cu === stack[0]) return stack[stack.length - 1];
  return stack[0];
}

// ---- changing the layer count ------------------------------------------------------------------

/** Usual colours of inner layers in EDA tools, cycled. */
const INNER_COLORS = ['#c9b037', '#b54fc4', '#33b3a6', '#d17f36', '#6f8ee6', '#86c24a', '#e0679b', '#a1887f', '#4fc3f7', '#ce93d8', '#ffb74d', '#81c784', '#90a4ae', '#f06292'];

export const innerColor = (n: number) => INNER_COLORS[(n - 1) % INNER_COLORS.length];

/** Valid copper layer counts. */
export const COPPER_LAYER_COUNTS = [1, 2, ...Array.from({ length: MAX_COPPER_LAYERS / 2 - 1 }, (_, i) => 4 + 2 * i)];

export interface StackChange {
  layers: Layer[];
  /** inner layers that would be removed although items are on them */
  blocked: { name: string; items: number }[];
}

/**
 * The layer list for `count` copper layers: inner layers are added below the
 * top copper or removed from the bottom of the stack. Removing layers that
 * still carry items is refused (`blocked`).
 */
export function layersForCount(doc: Pick<Doc, 'layers' | 'items'>, count: number): StackChange {
  const want = Math.max(0, Math.min(MAX_COPPER_LAYERS, count) - 2);
  const inner = doc.layers.filter((l) => l.role === 'inner-copper');
  const keep = inner.filter((l) => (l.inner ?? 0) <= want);
  const drop = inner.filter((l) => (l.inner ?? 0) > want);
  const blocked = drop
    .map((l) => ({ name: l.name, items: doc.items.filter((i) => i.layer === l.id || (i.kind === 'via' && (i.from === `in${l.inner}` || i.to === `in${l.inner}`))).length }))
    .filter((b) => b.items > 0);
  const layers = doc.layers.filter((l) => !drop.includes(l));
  const have = new Set(keep.map((l) => l.inner));
  const ids = new Set(layers.map((l) => l.id));
  const added: Layer[] = [];
  for (let n = 1; n <= want; n++) {
    if (have.has(n)) continue;
    let id = `In${n}`;
    for (let k = 2; ids.has(id); k++) id = `In${n}_${k}`;
    ids.add(id);
    added.push({ id, name: `In${n}`, visible: true, locked: false, opacity: 1, color: innerColor(n), role: 'inner-copper', inner: n });
  }
  // inner layers sit between the top and the bottom copper, in stack order
  const all = [...layers, ...added];
  const innerSorted = all.filter((l) => l.role === 'inner-copper').sort((a, b) => a.inner! - b.inner!);
  const rest = all.filter((l) => l.role !== 'inner-copper');
  const topAt = rest.findIndex((l) => l.role === 'top-copper');
  const botAt = rest.findIndex((l) => l.role === 'bottom-copper');
  const at = topAt >= 0 ? topAt + 1 : botAt >= 0 ? botAt : rest.length;
  return { layers: [...rest.slice(0, at), ...innerSorted, ...rest.slice(at)], blocked };
}
