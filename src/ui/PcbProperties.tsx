// Property fields of PCB items (footprints, tracks, vias, zones, cut-outs,
// keep-outs), the net class of a net and the footprint assignment of
// schematic symbols.

import { useMemo } from 'react';
import type { Draft } from 'immer';
import type { CopperSide, CuLayer, CutoutItem, FootprintItem, Item, KeepoutItem, PcbItem, SymbolItem, TrackItem, ViaItem, ZoneItem } from '../model/types.ts';
import { activeDoc, commit, openDialog, updateItems, updatePcbSettings, useStore } from '../store/store.ts';
import { PenLine } from 'lucide-react';
import { useT } from '../i18n/i18n.ts';
import { FOOTPRINTS } from '../pcb/footprints/index.ts';
import { findFootprint } from '../editor/footprintLookup.ts';
import { guessFootprint } from '../pcb/fromSchematic.ts';
import { copperLayerFor } from '../pcb/place.ts';
import { copperStack, cuOfLayer, viaKind, viaLayers, viaSpan } from '../pcb/stack.ts';
import { mm, toMm } from '../pcb/units.ts';
import { Check, Field, NumberInput, Select, TextInput } from './primitives.tsx';
import { placeLabel, type LabelKind } from '../pcb/silk.ts';
import { assignNetClass, DEFAULT_CLASS, netRulesOf } from '../pcb/netclass.ts';
import { defaultRules } from '../pcb/defaults.ts';

function edit<T extends Item>(item: T, fn: (it: Draft<T>) => void) {
  updateItems([item.id], (i) => fn(i as Draft<T>));
}

/** Length input in millimetres for a value in board units. */
function MmInput({ value, min = 0, step = 0.05, onCommit }: { value: number; min?: number; step?: number; onCommit: (units: number) => void }) {
  return <NumberInput value={parseFloat(toMm(value).toFixed(3))} min={min} step={step} onCommit={(v) => onCommit(mm(v))} suffix="mm" />;
}

/** Text input with a datalist of all footprint ids. */
export function FootprintInput({ value, placeholder, onCommit }: { value: string; placeholder?: string; onCommit: (id: string) => void }) {
  const user = useStore((s) => s.library.userFootprints);
  const ids = useMemo(() => [...user.map((f) => f.id), ...FOOTPRINTS.map((f) => f.id)], [user]);
  return (
    <>
      <input
        className="bb-input"
        list="bb-footprint-ids"
        defaultValue={value}
        key={value}
        placeholder={placeholder}
        onBlur={(e) => e.target.value !== value && onCommit(e.target.value.trim())}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      <datalist id="bb-footprint-ids">
        {ids.map((id) => (
          <option key={id} value={id} />
        ))}
      </datalist>
    </>
  );
}

/** Footprint of a schematic symbol (stored in its properties, so .bb files keep it). */
export function SymbolFootprintField({ item }: { item: SymbolItem }) {
  const t = useT();
  const explicit = item.properties?.footprint ?? '';
  const guessed = useMemo(() => guessFootprint({ ...item, properties: { ...item.properties, footprint: '' } }), [item]);
  return (
    <Field label={t('props.footprint')}>
      <FootprintInput
        value={explicit}
        placeholder={guessed}
        onCommit={(id) =>
          edit(item, (s) => {
            const props = { ...(s.properties ?? {}) };
            if (id) props.footprint = id;
            else delete props.footprint;
            s.properties = Object.keys(props).length ? props : undefined;
          })
        }
      />
    </Field>
  );
}

/** Copper layers in stack order, for selects. */
function useCopperOptions(): { value: string; label: string; cu: CuLayer }[] {
  const layers = useStore((s) => activeDoc(s)!.doc.layers);
  return useMemo(() => copperStack({ layers }).flatMap((cu) => layers.filter((l) => cuOfLayer(l) === cu).map((l) => ({ value: l.id, label: l.name, cu }))), [layers]);
}

function CopperLayerField({ item }: { item: TrackItem | ZoneItem }) {
  const t = useT();
  const options = useCopperOptions();
  return (
    <Field label={t('props.layer')}>
      <Select value={item.layer} options={options} onChange={(v) => edit(item, (i) => (i.layer = v))} />
    </Field>
  );
}

/** Through, blind or buried; blind/buried vias get their first and last layer. */
function ViaSpanFields({ item }: { item: ViaItem }) {
  const t = useT();
  const options = useCopperOptions();
  const stack = options.map((o) => o.cu);
  if (stack.length < 3) return null;
  const kind = viaKind(item, stack);
  const span = viaLayers(item, stack);
  const setSpan = (a: CuLayer, b: CuLayer) =>
    edit(item, (i) => {
      delete i.from;
      delete i.to;
      Object.assign(i, viaSpan(stack, a, b));
    });
  const layerSelect = (value: CuLayer, onChange: (cu: CuLayer) => void) => (
    <Select value={value} options={options.map((o) => ({ value: o.cu, label: o.label }))} onChange={(v) => onChange(v as CuLayer)} />
  );
  return (
    <>
      <Field label={t('props.viaType')}>
        <Select
          value={kind === 'through' ? 'through' : 'span'}
          options={[
            { value: 'through', label: t('via.through') },
            { value: 'span', label: t('via.blindBuried') },
          ]}
          onChange={(v) => (v === 'through' ? setSpan(stack[0], stack[stack.length - 1]) : setSpan(stack[0], stack[1]))}
        />
      </Field>
      {kind !== 'through' && (
        <>
          <Field label={t('props.viaFrom')}>{layerSelect(span[0], (cu) => setSpan(cu, cu === span[span.length - 1] ? span[0] : span[span.length - 1]))}</Field>
          <Field label={t('props.viaTo')}>{layerSelect(span[span.length - 1], (cu) => setSpan(cu === span[0] ? span[span.length - 1] : span[0], cu))}</Field>
          <div className="text-right text-[11px] text-muted">{t(kind === 'blind' ? 'via.blindHint' : 'via.buriedHint')}</div>
        </>
      )}
    </>
  );
}

function FootprintFields({ item }: { item: FootprintItem }) {
  const t = useT();
  const nets = Object.entries(item.nets);
  return (
    <>
      <Field label={t('props.value')}>
        <TextInput value={item.value} onCommit={(v) => edit(item, (i) => (i.value = v))} />
      </Field>
      <div className="flex justify-end">
        <button className="flex items-center gap-1 text-[12px] text-accent hover:underline" onClick={() => openDialog({ kind: 'footprintEditor', itemId: item.id, def: item.footprint })}>
          <PenLine size={12} /> {t('fpe.editFootprint')}
        </button>
      </div>
      <Field label={t('props.footprint')}>
        <FootprintInput
          value={item.footprint.id}
          onCommit={(id) => {
            const def = findFootprint(id);
            if (def) edit(item, (i) => (i.footprint = structuredClone(def)));
          }}
        />
      </Field>
      <Field label={t('props.side')}>
        <Select
          value={item.side}
          options={(['top', 'bottom'] as CopperSide[]).map((v) => ({ value: v, label: t(`side.${v}`) }))}
          onChange={(side) => {
            const doc = activeDoc()?.doc;
            if (!doc || side === item.side) return;
            const layer = copperLayerFor(doc, side);
            edit(item, (i) => {
              i.side = side;
              i.layer = layer;
              i.rotation = -i.rotation;
            });
          }}
        />
      </Field>
      <Field label={t('props.rotation')}>
        <NumberInput value={item.rotation} step={90} onCommit={(v) => edit(item, (i) => (i.rotation = ((((v + 180) % 360) + 360) % 360) - 180))} suffix="°" />
      </Field>
      <Field label={t('props.position')}>
        <MmInput value={item.x} step={0.635} onCommit={(v) => edit(item, (i) => (i.x = v))} />
        <MmInput value={item.y} step={0.635} onCommit={(v) => edit(item, (i) => (i.y = v))} />
      </Field>
      <LabelFields item={item} kind="ref" />
      <LabelFields item={item} kind="value" />
      <div className="grid gap-1 rounded-md bg-panel-2 p-2 text-[11.5px]">
        <div className="font-medium">{item.footprint.name}</div>
        <div className="text-muted">{item.footprint.description}</div>
        {nets.length > 0 && (
          <div className="bb-scroll mt-1 grid max-h-36 grid-cols-[auto_1fr] gap-x-3 overflow-auto font-mono text-[11px]">
            {nets
              .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
              .map(([pad, net]) => (
                <span key={pad} className="contents">
                  <span className="text-muted">{pad}</span>
                  <span className="truncate">{net}</span>
                </span>
              ))}
          </div>
        )}
      </div>
    </>
  );
}

/** Designator or value on the silkscreen: shown, height, angle, position. */
function LabelFields({ item, kind }: { item: FootprintItem; kind: LabelKind }) {
  const t = useT();
  const silk = useStore((s) => activeDoc(s)?.doc.pcb?.silk);
  const placed = placeLabel(item, kind, silk);
  const key = kind === 'ref' ? 'refLabel' : 'valueLabel';
  const label = item[key];
  const set = (patch: Partial<NonNullable<FootprintItem['refLabel']>>) => edit(item, (i) => (i[key] = { ...i[key], ...patch }));
  const moved = label?.x !== undefined || (kind === 'ref' && !!item.refOffset);
  return (
    <div className="grid gap-1.5 border-t border-line pt-2">
      <Check checked={placed.visible} onChange={(v) => set({ visible: v })} label={t(kind === 'ref' ? 'silk.showRef' : 'silk.showValue')} />
      {placed.visible && (
        <>
          <Field label={t('silk.textSize')}>
            <MmInput value={placed.size} min={0.3} step={0.1} onCommit={(v) => set({ size: v })} />
          </Field>
          <Field label={t('silk.textWidth')}>
            <MmInput value={placed.width} min={0.05} step={0.01} onCommit={(v) => set({ width: v })} />
          </Field>
          <Field label={t('silk.textAngle')}>
            <Select value={label?.rotation ?? 0} options={[0, 90, 180, 270].map((v) => ({ value: v, label: `${v}°` }))} onChange={(v) => set({ rotation: Number(v) })} />
          </Field>
          {moved && (
            <div className="flex justify-end">
              <button
                className="text-[12px] text-accent hover:underline"
                onClick={() =>
                  edit(item, (i) => {
                    if (i[key]) {
                      delete i[key]!.x;
                      delete i[key]!.y;
                    }
                    if (kind === 'ref') delete i.refOffset;
                  })
                }
              >
                {t('silk.resetPos')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function NetField({ item }: { item: TrackItem | ViaItem }) {
  const t = useT();
  return (
    <>
      <Field label={t('props.net')}>
        <span className="truncate text-[12px]">{item.net ?? t('pcb.netNone')}</span>
      </Field>
      {item.net && <NetClassField net={item.net} />}
    </>
  );
}

/** Net class of a net, and applying its track width and via size to the copper of the net. */
function NetClassField({ net }: { net: string }) {
  const t = useT();
  const rules = useStore((s) => activeDoc(s)?.doc.pcb?.rules) ?? defaultRules();
  const nr = netRulesOf(rules)(net);
  const options = [...(rules.netClasses ?? []).map((c) => ({ value: c.name, label: c.name })), { value: DEFAULT_CLASS, label: t('netclass.default') }];
  const apply = () =>
    commit((d) => {
      for (const it of d.items) {
        if (it.kind === 'track' && it.net === net) it.width = nr.trackWidth;
        else if (it.kind === 'via' && it.net === net) {
          it.diameter = nr.viaDiameter;
          it.drill = nr.viaDrill;
        }
      }
    });
  return (
    <>
      <Field label={t('props.netClass')}>
        <Select value={nr.className} options={options} onChange={(v) => updatePcbSettings({ rules: assignNetClass(rules, net, v) })} />
      </Field>
      <Field label="">
        <button className="text-left text-[11.5px] text-accent hover:underline" onClick={apply} title={t('netclass.applyHint')}>
          {t('netclass.apply', { w: toMm(nr.trackWidth).toFixed(2), clr: toMm(nr.clearance).toFixed(2) })}
        </button>
      </Field>
    </>
  );
}

/** What a keep-out area keeps out, and on which layers. */
function KeepoutFields({ item }: { item: KeepoutItem }) {
  const t = useT();
  const options = useCopperOptions();
  return (
    <>
      <Check checked={item.allLayers === true} onChange={(v) => edit(item, (i) => (i.allLayers = v || undefined))} label={t('keepout.allLayers')} />
      {!item.allLayers && (
        <Field label={t('props.layer')}>
          <Select value={item.layer} options={options} onChange={(v) => edit(item, (i) => (i.layer = v))} />
        </Field>
      )}
      {(['tracks', 'vias', 'pours', 'pads'] as const).map((k) => (
        <Check key={k} checked={item[k] !== false} onChange={(v) => edit(item, (i) => (v ? delete i[k] : (i[k] = false)))} label={t(`keepout.${k}`)} />
      ))}
    </>
  );
}

function ZoneFields({ item }: { item: ZoneItem }) {
  const t = useT();
  const doc = useStore((s) => activeDoc(s)?.doc);
  const nets = useMemo(() => [...new Set(doc?.items.flatMap((i) => (i.kind === 'footprint' ? Object.values(i.nets) : [])) ?? [])].filter((n) => !n.startsWith('unconnected-')).sort(), [doc?.items]);
  const rules = doc?.pcb?.rules;
  return (
    <>
      <Field label={t('props.net')}>
        <Select value={item.net} options={[{ value: '', label: t('pcb.netNone') }, ...nets.map((n) => ({ value: n, label: n }))]} onChange={(v) => edit(item, (i) => (i.net = v))} />
      </Field>
      <CopperLayerField item={item} />
      <Field label={t('props.clearance')}>
        <MmInput value={item.clearance ?? rules?.clearance ?? mm(0.2)} min={0.05} onCommit={(v) => edit(item, (i) => (i.clearance = v))} />
      </Field>
      <Field label={t('props.connect')}>
        <Select
          value={item.connect ?? 'thermal'}
          options={(['thermal', 'solid'] as const).map((v) => ({ value: v, label: t(`connect.${v}`) }))}
          onChange={(v) => edit(item, (i) => (i.connect = v))}
        />
      </Field>
      <Field label={t('props.priority')}>
        <NumberInput value={item.priority ?? 0} min={0} max={99} onCommit={(v) => edit(item, (i) => (i.priority = v))} />
      </Field>
    </>
  );
}

export function PcbItemFields({ item }: { item: PcbItem }) {
  const t = useT();
  switch (item.kind) {
    case 'footprint':
      return <FootprintFields item={item} />;
    case 'track':
      return (
        <>
          <Field label={t('props.width')}>
            <MmInput value={item.width} min={0.05} onCommit={(v) => edit(item, (i) => (i.width = v))} />
          </Field>
          <CopperLayerField item={item} />
          <NetField item={item} />
          <Field label={t('props.length')}>
            <span className="text-[12px] tabular-nums">{toMm(Math.hypot(item.x2 - item.x1, item.y2 - item.y1)).toFixed(2)} mm</span>
          </Field>
        </>
      );
    case 'via':
      return (
        <>
          <Field label={t('props.diameter')}>
            <MmInput value={item.diameter} min={0.2} onCommit={(v) => edit(item, (i) => (i.diameter = v))} />
          </Field>
          <Field label={t('props.drill')}>
            <MmInput value={item.drill} min={0.1} onCommit={(v) => edit(item, (i) => (i.drill = v))} />
          </Field>
          <ViaSpanFields item={item} />
          <NetField item={item} />
        </>
      );
    case 'zone':
      return <ZoneFields item={item} />;
    case 'cutout':
      return <CutoutFields item={item} />;
    case 'keepout':
      return <KeepoutFields item={item} />;
  }
}

/** Polygon cut-outs, milled slots and round cut-outs. */
function CutoutFields({ item }: { item: CutoutItem }) {
  const t = useT();
  const kind = item.width === undefined ? 'polygon' : item.points.length > 1 ? 'slot' : 'round';
  const [a, b] = item.points;
  return (
    <>
      <Field label={t('props.cutoutKind')}>
        <span className="text-[12px]">{t(`cutout.${kind}`)}</span>
      </Field>
      {item.width !== undefined && (
        <Field label={t(kind === 'round' ? 'props.diameter' : 'props.slotWidth')}>
          <MmInput value={item.width} min={0.3} step={0.1} onCommit={(v) => edit(item, (i) => (i.width = v))} />
        </Field>
      )}
      {kind === 'slot' && (
        <Field label={t('props.slotLength')}>
          <MmInput
            value={Math.hypot(b.x - a.x, b.y - a.y)}
            min={0.1}
            step={0.5}
            onCommit={(len) =>
              edit(item, (i) => {
                // longer or shorter around the first end, in the same direction
                const [p, q] = i.points;
                const l = Math.hypot(q.x - p.x, q.y - p.y) || 1;
                i.points[1] = { x: p.x + ((q.x - p.x) / l) * len, y: p.y + ((q.y - p.y) / l) * len };
              })
            }
          />
        </Field>
      )}
    </>
  );
}

/** Width of several selected tracks at once. */
export function TrackWidthField({ tracks }: { tracks: Item[] }) {
  const t = useT();
  const widths = new Set(tracks.map((i) => (i.kind === 'track' ? i.width : 0)));
  const first = tracks[0];
  return (
    <Field label={t('props.width')}>
      <MmInput
        value={widths.size === 1 && first.kind === 'track' ? first.width : 0}
        min={0.05}
        onCommit={(v) =>
          updateItems(
            tracks.map((i) => i.id),
            (i) => {
              if (i.kind === 'track') i.width = v;
            },
          )
        }
      />
    </Field>
  );
}
