import { useState } from 'react';
import type { DesignRules } from '../model/types.ts';
import { activeDoc, toast, updatePcbSettings, useStore } from '../store/store.ts';
import { useT, type I18nKey } from '../i18n/i18n.ts';
import { defaultRules } from '../pcb/defaults.ts';
import { mm, toMm } from '../pcb/units.ts';
import { COPPER_LAYER_COUNTS, innerColor } from '../pcb/stack.ts';
import { DEFAULT_MIN_SILK_TEXT, DEFAULT_MIN_SILK_WIDTH } from '../pcb/silk.ts';
import { Button, Dialog, Field, NumberInput, Select } from './primitives.tsx';

type LengthRule = Exclude<keyof DesignRules, 'copperLayers'>;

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

export function DesignRulesDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const ds = useStore((s) => activeDoc(s));
  const [rules, setRules] = useState<DesignRules>(ds?.doc.pcb?.rules ?? defaultRules());
  if (!ds?.doc.pcb) return null;
  const set = (patch: Partial<DesignRules>) => setRules((r) => ({ ...r, ...patch }));
  return (
    <Dialog
      title={t('rules.title')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            onClick={() => {
              const blocked = updatePcbSettings({ rules });
              if (blocked.length) {
                toast(blocked.map((b) => t('rules.layerBlocked', { layer: b.name, count: b.items })).join(' · '), 'error');
                return;
              }
              onClose();
            }}
          >
            {t('common.apply')}
          </Button>
        </>
      }
    >
      <div className="grid gap-2">
        <Field label={t('rules.preset')}>
          <div className="flex gap-2">
            <Button onClick={() => setRules(defaultRules())}>{t('rules.presetFab')}</Button>
            <Button onClick={() => setRules(homeEtchingRules())}>{t('rules.presetHome')}</Button>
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
            <NumberInput value={parseFloat(toMm(rules[f.key] ?? DEFAULTS[f.key] ?? 0).toFixed(3))} min={f.min} step={0.05} onCommit={(v) => set({ [f.key]: mm(v) })} suffix="mm" />
          </Field>
        ))}
      </div>
    </Dialog>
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
