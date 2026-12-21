// Net classes: track width, clearance and via size per group of nets. A net
// belongs to the first class with a matching name or pattern; nets without a
// class use the design rules (supply nets the power track width).

import type { DesignRules, NetClass } from '../model/types.ts';
import { isPowerNet } from './geometry.ts';

/** Name of the implicit class of nets that no class matches. */
export const DEFAULT_CLASS = 'Default';

export interface NetRules {
  /** class name, DEFAULT_CLASS when no class matches */
  className: string;
  trackWidth: number;
  clearance: number;
  viaDiameter: number;
  viaDrill: number;
}

/** `*` any characters, `?` one character, case insensitive. */
export function globMatch(pattern: string, name: string): boolean {
  const p = pattern.trim();
  if (!p) return false;
  if (!/[*?]/.test(p)) return p.toLowerCase() === name.toLowerCase();
  const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  return re.test(name);
}

/** The class naming the net exactly, else the first class with a matching pattern. */
export function netClassOf(rules: DesignRules, net: string | undefined): NetClass | undefined {
  if (!net) return undefined;
  const classes = rules.netClasses ?? [];
  const lower = net.toLowerCase();
  return classes.find((c) => c.nets.some((p) => p.trim().toLowerCase() === lower)) ?? classes.find((c) => c.nets.some((p) => globMatch(p, net)));
}

/** Rules with the net moved into the class `name` (DEFAULT_CLASS: out of every class that names it). */
export function assignNetClass(rules: DesignRules, net: string, name: string): DesignRules {
  const lower = net.toLowerCase();
  const netClasses = (rules.netClasses ?? []).map((c) => {
    const nets = c.nets.filter((p) => p.trim().toLowerCase() !== lower);
    if (c.name === name) nets.push(net);
    return { ...c, nets };
  });
  return { ...rules, netClasses };
}

/** Rules of a net; memoized per rules object. */
export function netRulesOf(rules: DesignRules): (net: string | undefined) => NetRules {
  const cache = new Map<string, NetRules>();
  const base = (net: string | undefined): NetRules => ({
    className: DEFAULT_CLASS,
    trackWidth: isPowerNet(net) ? rules.powerTrackWidth : rules.trackWidth,
    clearance: rules.clearance,
    viaDiameter: rules.viaDiameter,
    viaDrill: rules.viaDrill,
  });
  return (net) => {
    const key = net ?? '';
    let r = cache.get(key);
    if (r) return r;
    const c = netClassOf(rules, net);
    const b = base(net);
    r = c
      ? { className: c.name, trackWidth: c.trackWidth ?? b.trackWidth, clearance: c.clearance ?? b.clearance, viaDiameter: c.viaDiameter ?? b.viaDiameter, viaDrill: c.viaDrill ?? b.viaDrill }
      : b;
    cache.set(key, r);
    return r;
  };
}

/** Clearance between copper of two nets: the larger of both. */
export function pairClearance(of: (net: string | undefined) => NetRules, a: string | undefined, b: string | undefined): number {
  return Math.max(of(a).clearance, of(b).clearance);
}

/** Largest clearance any pair of nets can need. */
export function maxClearance(rules: DesignRules): number {
  return Math.max(rules.clearance, ...(rules.netClasses ?? []).map((c) => c.clearance ?? 0));
}

/** Nets of the board per class name (in class order, DEFAULT_CLASS last). */
export function netsByClass(rules: DesignRules, nets: Iterable<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const c of rules.netClasses ?? []) out.set(c.name, []);
  out.set(DEFAULT_CLASS, []);
  for (const n of nets) {
    const c = netClassOf(rules, n);
    out.get(c ? c.name : DEFAULT_CLASS)!.push(n);
  }
  for (const list of out.values()) list.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return out;
}
