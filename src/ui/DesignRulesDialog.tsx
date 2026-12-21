import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { DesignRules, Dielectric, NetClass, Stackup } from '../model/types.ts';
import { activeDoc, toast, updatePcbSettings, useStore } from '../store/store.ts';
import { useT, type I18nKey } from '../i18n/i18n.ts';
import { defaultRules } from '../pcb/defaults.ts';
import { mm, toMm } from '../pcb/units.ts';
import { COPPER_LAYER_COUNTS, innerColor } from '../pcb/stack.ts';
import { DEFAULT_MIN_SILK_TEXT, DEFAULT_MIN_SILK_WIDTH } from '../pcb/silk.ts';
import { DEFAULT_CLASS, netsByClass } from '../pcb/netclass.ts';
import { boardThickness, copperThickness, defaultStackup, differentialZ, stackupFor, traceGeometry, traceZ0, widthForImpedance } from '../pcb/stackup.ts';
import { Button, cx, Dialog, Field, IconButton, NumberInput, Select, TextInput } from './primitives.tsx';

type LengthRule = Exclude<keyof DesignRules, 'copperLayers' | 'netClasses'>;
type Tab = 'rules' | 'classes' | 'stackup';

/** optional rules and their defaults */
const DEFAULTS: Partial<Record<LengthRule, number>> = { minSilkWidth: DEFAULT_MIN_SILK_WIDTH, minSilkText: DEFAULT_MIN_SILK_TEXT };

const FIELDS: { key: LengthRule; label: I18nKey; min: number }[] = [
  { key: 'clearance', label: 'rules.clearance', min: 0.05 },
  { key: 'trackWidth', label: 'rules.trackWidth', min: 0.05 },
  { key: 'powerTrackWidth', label: 'rules.powerTrackWidth', min: 0.05 },
  { key: 'viaDiameter', label: 'rules.viaDiameter', min: 0.2 },
  { key: 'viaDrill', label: 'rules.viaDrill', min: 0.1 },
  { key: 'minTrackWidth', label: 'rules.minTrackWidth', min: 0.05 },
  { key: 'minDrill', label: 'rules.minDrill', min: 0.1 },
  { key: 'minAnnularRing', label: 'rules.minAnnularRing', min: 0.05 },
  { key: 'edgeClearance', label: 'rules.edgeClearance', min: 0 },
  { key: 'minSilkWidth', label: 'rules.minSilkWidth', min: 0.05 },
  { key: 'minSilkText', label: 'rules.minSilkText', min: 0.3 },
];

/** Home etching needs wide tracks and gaps (toner transfer, hand drilling). */
export function homeEtchingRules(): DesignRules {
  return {
    clearance: mm(0.5),
    trackWidth: mm(0.8),
    powerTrackWidth: mm(1.2),
    viaDiameter: mm(1.8),
    viaDrill: mm(0.8),
    minTrackWidth: mm(0.5),
    minDrill: mm(0.6),
    minAnnularRing: mm(0.4),
    edgeClearance: mm(1),
    copperLayers: 1,
  };
}

const mm3 = (v: number) => parseFloat(toMm(v).toFixed(3));

/** Length input in millimetres for a value in board units. */
function MmField({ value, min = 0, step = 0.05, onCommit }: { value: number; min?: number; step?: number; onCommit: (units: number) => void }) {
  return <NumberInput value={mm3(value)} min={min} step={step} onCommit={(v) => onCommit(mm(v))} suffix="mm" />;
}

export function DesignRulesDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const ds = useStore((s) => activeDoc(s));
  const [tab, setTab] = useState<Tab>('rules');
  const [rules, setRules] = useState<DesignRules>(ds?.doc.pcb?.rules ?? defaultRules());
  const [stackup, setStackup] = useState<Stackup | undefined>(ds?.doc.pcb?.stackup);
  const [stackTouched, setStackTouched] = useState(false);
  if (!ds?.doc.pcb) return null;
  const set = (patch: Partial<DesignRules>) => setRules((r) => ({ ...r, ...patch }));
  const stack = stackupFor(rules.copperLayers, stackup);
  const editStack = (s: Stackup) => {
    setStackup(s);
    setStackTouched(true);
  };
  const apply = () => {
    const classes = rules.netClasses ?? [];
    const names = classes.map((c) => c.name.trim().toLowerCase());
    const reserved = [DEFAULT_CLASS.toLowerCase(), t('netclass.default').toLowerCase()];
    if (names.some((n, i) => !n || reserved.includes(n) || names.indexOf(n) !== i)) {
      setTab('classes');
      toast(t('netclass.invalidName'), 'error');
      return;
    }
    const clean: DesignRules = { ...rules, netClasses: classes.map((c) => ({ ...c, name: c.name.trim(), nets: c.nets.map((n) => n.trim()).filter(Boolean) })) };
    if (!clean.netClasses!.length) delete clean.netClasses;
    const blocked = updatePcbSettings(stackTouched ? { rules: clean, stackup: stack } : { rules: clean });
    if (blocked.length) {
      toast(blocked.map((b) => t('rules.layerBlocked', { layer: b.name, count: b.items })).join(' · '), 'error');
      return;
    }
    onClose();
  };
  const tabs: [Tab, I18nKey][] = [
    ['rules', 'rules.tabRules'],
    ['classes', 'rules.tabClasses'],
    ['stackup', 'rules.tabStackup'],
  ];
  return (
    <Dialog
      title={t('rules.title')}
      onClose={onClose}
      width={600}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" onClick={apply}>
            {t('common.apply')}
          </Button>
        </>
      }
    >
      <div className="mb-3 flex gap-1 rounded-lg bg-panel-2 p-0.5" role="tablist">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={cx('flex h-7 flex-1 items-center justify-center rounded-md text-[12px] font-medium', tab === id ? 'bg-panel text-fg shadow-sm' : 'text-muted hover:text-fg')}
            onClick={() => setTab(id)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {tab === 'rules' && (
        <div className="grid gap-2">
          <Field label={t('rules.preset')}>
            <div className="flex gap-2">
              <Button onClick={() => setRules({ ...defaultRules(), netClasses: rules.netClasses })}>{t('rules.presetFab')}</Button>
              <Button onClick={() => setRules({ ...homeEtchingRules(), netClasses: rules.netClasses })}>{t('rules.presetHome')}</Button>
            </div>
          </Field>
          <Field label={t('rules.copperLayers')}>
            <Select
              value={rules.copperLayers}
              options={COPPER_LAYER_COUNTS.map((n) => ({ value: n, label: n === 1 ? t('rules.singleSided') : n === 2 ? t('rules.doubleSided') : t('rules.multiLayer', { n }) }))}
              onChange={(v) => set({ copperLayers: Number(v) })}
            />
          </Field>
          {rules.copperLayers > 2 && <StackPreview count={rules.copperLayers} />}
          {FIELDS.map((f) => (
            <Field key={f.key} label={t(f.label)} wide>
              <NumberInput value={mm3(rules[f.key] ?? DEFAULTS[f.key] ?? 0)} min={f.min} step={0.05} onCommit={(v) => set({ [f.key]: mm(v) })} suffix="mm" />
            </Field>
          ))}
        </div>
      )}
      {tab === 'classes' && <NetClassesTab rules={rules} onChange={(netClasses) => set({ netClasses })} />}
      {tab === 'stackup' && <StackupTab count={rules.copperLayers} stack={stack} onChange={editStack} />}
    </Dialog>
  );
}

// ---- net classes ----------------------------------------------------------------------------

function NetClassesTab({ rules, onChange }: { rules: DesignRules; onChange: (classes: NetClass[]) => void }) {
  const t = useT();
  const items = useStore((s) => activeDoc(s)?.doc.items);
  const boardNets = useMemo(() => [...new Set(items?.flatMap((i) => (i.kind === 'footprint' ? Object.values(i.nets) : [])) ?? [])].filter((n) => n && !n.startsWith('unconnected-')), [items]);
  const classes = rules.netClasses ?? [];
  const byClass = netsByClass(rules, boardNets);
  const update = (i: number, patch: Partial<NetClass>) => onChange(classes.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  const add = () => {
    let n = classes.length + 1;
    while (classes.some((c) => c.name === `Class${n}`)) n++;
    onChange([...classes, { name: `Class${n}`, nets: [], clearance: rules.clearance, trackWidth: rules.trackWidth, viaDiameter: rules.viaDiameter, viaDrill: rules.viaDrill }]);
  };
  const matched = (name: string) => {
    const list = byClass.get(name) ?? [];
    if (!list.length) return t('netclass.none');
    const shown = list.slice(0, 8).join(', ');
    return t('netclass.matched', { count: list.length, nets: list.length > 8 ? `${shown}, …` : shown });
  };
  const values = (c: Partial<NetClass>, edit?: (patch: Partial<NetClass>) => void) => (
    <div className="grid grid-cols-4 gap-2 text-[11px] text-muted">
      {(
        [
          ['trackWidth', 'rules.trackWidth', 0.05],
          ['clearance', 'rules.clearance', 0.05],
          ['viaDiameter', 'rules.viaDiameter', 0.2],
          ['viaDrill', 'rules.viaDrill', 0.1],
        ] as const
      ).map(([key, label, min]) => (
        <label key={key} className="grid gap-0.5">
          <span className="truncate">{t(label)}</span>
          {edit ? <MmField value={c[key] ?? rules[key]} min={min} onCommit={(v) => edit({ [key]: v })} /> : <span className="text-[12px] tabular-nums text-fg">{toMm(c[key] ?? 0).toFixed(2)} mm</span>}
        </label>
      ))}
    </div>
  );
  return (
    <div className="grid gap-2">
      <p className="text-[12px] text-muted">{t('netclass.intro')}</p>
      <div className="bb-scroll grid max-h-[52vh] gap-2 overflow-y-auto pr-1">
        {classes.map((c, i) => (
          <div key={i} className="grid gap-1.5 rounded-lg border border-line p-2">
            <div className="flex items-center gap-2">
              <div className="w-36">
                <TextInput value={c.name} onCommit={(name) => update(i, { name })} />
              </div>
              <div className="flex-1">
                <TextInput value={c.nets.join(', ')} placeholder={t('netclass.netsPlaceholder')} onCommit={(v) => update(i, { nets: v.split(',').map((n) => n.trim()).filter(Boolean) })} />
              </div>
              <IconButton icon={Trash2} label={t('netclass.remove')} onClick={() => onChange(classes.filter((_, k) => k !== i))} />
            </div>
            {values(c, (patch) => update(i, patch))}
            <p className="truncate text-[11px] text-muted" title={(byClass.get(c.name) ?? []).join(', ')}>
              {matched(c.name)}
            </p>
          </div>
        ))}
        <div className="grid gap-1.5 rounded-lg border border-dashed border-line p-2">
          <div className="flex items-baseline gap-2">
            <span className="text-[12px] font-medium">{t('netclass.default')}</span>
            <span className="text-[11px] text-muted">{t('netclass.defaultHint')}</span>
          </div>
          {values({ trackWidth: rules.trackWidth, clearance: rules.clearance, viaDiameter: rules.viaDiameter, viaDrill: rules.viaDrill })}
          <p className="truncate text-[11px] text-muted" title={(byClass.get(DEFAULT_CLASS) ?? []).join(', ')}>
            {matched(DEFAULT_CLASS)}
          </p>
        </div>
      </div>
      <div>
        <Button icon={Plus} onClick={add}>
          {t('netclass.add')}
        </Button>
      </div>
    </div>
  );
}

// ---- layer stack ----------------------------------------------------------------------------

function StackupTab({ count, stack, onChange }: { count: number; stack: Stackup; onChange: (s: Stackup) => void }) {
  const t = useT();
  const layers = useStore((s) => activeDoc(s)?.doc.layers);
  const total = boardThickness(stack, count);
  const nameOf = (i: number) => {
    if (i === 0) return layers?.find((l) => l.role === 'top-copper')?.name ?? 'Top';
    if (i === count - 1) return layers?.find((l) => l.role === 'bottom-copper')?.name ?? 'Bottom';
    return layers?.find((l) => l.role === 'inner-copper' && l.inner === i)?.name ?? `In${i}`;
  };
  const colorOf = (i: number) => (i === 0 ? (layers?.find((l) => l.role === 'top-copper')?.color ?? '#d6453d') : i === count - 1 ? (layers?.find((l) => l.role === 'bottom-copper')?.color ?? '#3d7fd6') : innerColor(i));
  const setDielectric = (i: number, patch: Partial<Dielectric>) => onChange({ ...stack, dielectrics: stack.dielectrics.map((d, k) => (k === i ? { ...d, ...patch } : d)) });
  /** scales the dielectrics so the board gets the thickness `want` */
  const scaleTo = (want: number) => {
    const copper = total - stack.dielectrics.reduce((s, d) => s + d.thickness, 0);
    const diel = total - copper;
    if (want <= copper || diel <= 0) return;
    const f = (want - copper) / diel;
    onChange({ ...stack, dielectrics: stack.dielectrics.map((d) => ({ ...d, thickness: d.thickness * f })) });
  };
  const um = (v: number) => Math.round(toMm(v) * 10000) / 10;
  return (
    <div className="grid gap-3">
      <p className="text-[12px] text-muted">{t('stackup.intro')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid w-32 gap-0.5 text-[11px] text-muted">
          {t('stackup.total')}
          <NumberInput value={mm3(total)} min={0.2} step={0.1} onCommit={(v) => scaleTo(mm(v))} suffix="mm" />
        </label>
        <label className="grid w-28 gap-0.5 text-[11px] text-muted">
          {t('stackup.outerCopper')}
          <NumberInput value={um(stack.outerCopper)} min={5} step={1} onCommit={(v) => onChange({ ...stack, outerCopper: mm(v / 1000) })} suffix="µm" />
        </label>
        {count > 2 && (
          <label className="grid w-28 gap-0.5 text-[11px] text-muted">
            {t('stackup.innerCopper')}
            <NumberInput value={um(stack.innerCopper)} min={5} step={1} onCommit={(v) => onChange({ ...stack, innerCopper: mm(v / 1000) })} suffix="µm" />
          </label>
        )}
        <span className="ml-auto" />
        <Button onClick={() => onChange(defaultStackup(count))}>{t('stackup.reset')}</Button>
      </div>
      <div className="bb-scroll grid max-h-[30vh] gap-1 overflow-y-auto pr-1 text-[12px]">
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="grid gap-1">
            <div className="flex items-center gap-2">
              <span className="h-2 w-10 rounded-sm" style={{ background: colorOf(i) }} />
              <span className="w-24 truncate">
                L{i + 1} {nameOf(i)}
              </span>
              <span className="text-muted tabular-nums">
                {t('stackup.copper')} {um(copperThickness(stack, count, i))} µm
              </span>
            </div>
            {i < count - 1 && stack.dielectrics[i] && (
              <div className="ml-12 grid grid-cols-[7rem_7rem_5rem_1fr] items-center gap-2">
                <Select
                  value={stack.dielectrics[i].kind}
                  options={[
                    { value: 'prepreg', label: t('rules.prepreg') },
                    { value: 'core', label: t('rules.core') },
                  ]}
                  onChange={(kind) => setDielectric(i, { kind })}
                />
                <MmField value={stack.dielectrics[i].thickness} min={0.02} step={0.01} onCommit={(thickness) => setDielectric(i, { thickness })} />
                <NumberInput value={stack.dielectrics[i].er} min={1} max={20} step={0.1} onCommit={(er) => setDielectric(i, { er })} suffix="εr" />
                <TextInput value={stack.dielectrics[i].material ?? ''} placeholder={t('stackup.material')} onCommit={(material) => setDielectric(i, { material: material || undefined })} />
              </div>
            )}
          </div>
        ))}
      </div>
      <ImpedanceCalculator count={count} stack={stack} nameOf={nameOf} />
    </div>
  );
}

/** Impedance of a track (single and as an edge coupled pair) and the width for a target impedance. */
function ImpedanceCalculator({ count, stack, nameOf }: { count: number; stack: Stackup; nameOf: (i: number) => string }) {
  const t = useT();
  const [layer, setLayer] = useState(0);
  const [width, setWidth] = useState(0.3);
  const [gap, setGap] = useState(0.2);
  const [target, setTarget] = useState(50);
  const [targetDiff, setTargetDiff] = useState(90);
  const li = Math.min(layer, count - 1);
  const g = traceGeometry(stack, count, li);
  const fmtW = (w: number | undefined) => (w === undefined ? '–' : toMm(w).toFixed(3));
  return (
    <div className="grid gap-2 rounded-lg border border-line p-2">
      <div className="text-[12px] font-medium">{t('stackup.impedance')}</div>
      {!g ? (
        <p className="text-[12px] text-muted">{t('stackup.noRef')}</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 text-[11px] text-muted">
            <label className="grid gap-0.5">
              {t('stackup.layer')}
              <Select value={li} options={Array.from({ length: count }, (_, i) => ({ value: i, label: `L${i + 1} ${nameOf(i)}` }))} onChange={(v) => setLayer(Number(v))} />
            </label>
            <label className="grid gap-0.5">
              {t('stackup.width')}
              <NumberInput value={width} min={0.02} step={0.01} onCommit={setWidth} suffix="mm" />
            </label>
            <label className="grid gap-0.5">
              {t('stackup.gap')}
              <NumberInput value={gap} min={0.02} step={0.01} onCommit={setGap} suffix="mm" />
            </label>
          </div>
          <p className="text-[12px] tabular-nums">
            {t('stackup.z0', { z: traceZ0(g, mm(width)).toFixed(1), model: t(`stackup.${g.model}`) })} · {t('stackup.zdiff', { z: differentialZ(g, mm(width), mm(gap)).toFixed(1) })}
          </p>
          <div className="grid grid-cols-[1fr_6rem_1fr_6rem] items-center gap-2 text-[12px]">
            <span className="text-muted">{t('stackup.target')}</span>
            <NumberInput value={target} min={10} max={200} step={1} onCommit={setTarget} suffix="Ω" />
            <span className="tabular-nums">{fmtW(widthForImpedance(g, target))} mm</span>
            <span />
            <span className="text-muted">{t('stackup.targetDiff')}</span>
            <NumberInput value={targetDiff} min={20} max={300} step={1} onCommit={setTargetDiff} suffix="Ω" />
            <span className="tabular-nums">{fmtW(widthForImpedance(g, targetDiff, mm(gap)))} mm</span>
            <span />
          </div>
          <p className="text-[11px] text-muted">{t('stackup.assume')}</p>
        </>
      )}
    </div>
  );
}

/** Cross section of the copper stack: outer layers, inner layers and the cores in between. */
function StackPreview({ count }: { count: number }) {
  const t = useT();
  const doc = useStore((s) => activeDoc(s)?.doc);
  const color = (role: string, fallback: string) => doc?.layers.find((l) => l.role === role)?.color ?? fallback;
  const rows = [
    { name: 'Top', color: color('top-copper', '#d6453d') },
    ...Array.from({ length: count - 2 }, (_, i) => ({ name: doc?.layers.find((l) => l.role === 'inner-copper' && l.inner === i + 1)?.name ?? `In${i + 1}`, color: innerColor(i + 1) })),
    { name: 'Bottom', color: color('bottom-copper', '#3d7fd6') },
  ];
  return (
    <div className="ml-auto grid w-full max-w-[260px] gap-px rounded-md bg-panel-2 p-2 text-[11px]" aria-label={t('rules.stack')}>
      {rows.map((r, i) => (
        <div key={i} className="grid gap-px">
          <div className="flex items-center gap-2">
            <span className="h-1.5 flex-1 rounded-sm" style={{ background: r.color }} />
            <span className="w-16 text-right tabular-nums text-muted">
              L{i + 1} {r.name}
            </span>
          </div>
          {i < rows.length - 1 && <div className="mr-[4.5rem] h-2 rounded-sm bg-[#b5a46a]/40" title={t(i % 2 === 0 ? 'rules.prepreg' : 'rules.core')} />}
        </div>
      ))}
    </div>
  );
}
