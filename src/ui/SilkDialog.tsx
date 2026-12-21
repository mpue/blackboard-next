// Silkscreen (component legend) settings of a board: size of designators and
// values, values on or off, clipping at pads, and resetting what was moved.

import { useState } from 'react';
import type { SilkSettings } from '../model/types.ts';
import { activeDoc, commit, updatePcbSettings, useStore } from '../store/store.ts';
import { useT } from '../i18n/i18n.ts';
import { mm, toMm } from '../pcb/units.ts';
import { DEFAULT_MIN_SILK_WIDTH, DEFAULT_TEXT_SIZE } from '../pcb/silk.ts';
import { Button, Check, Dialog, Field, NumberInput } from './primitives.tsx';

/** Every footprint label back to the board defaults (position, size, angle; visibility stays). */
export function resetAllLabels() {
  commit((d) => {
    for (const it of d.items) {
      if (it.kind !== 'footprint') continue;
      delete it.refOffset;
      for (const key of ['refLabel', 'valueLabel'] as const) {
        const l = it[key];
        if (!l) continue;
        it[key] = l.visible === undefined ? undefined : { visible: l.visible };
        if (!it[key]) delete it[key];
      }
    }
  });
}

export function SilkDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const ds = useStore((s) => activeDoc(s));
  const [silk, setSilk] = useState<SilkSettings>(ds?.doc.pcb?.silk ?? {});
  if (!ds?.doc.pcb) return null;
  const size = silk.textSize ?? DEFAULT_TEXT_SIZE;
  const set = (patch: Partial<SilkSettings>) => setSilk((s) => ({ ...s, ...patch }));
  return (
    <Dialog
      title={t('silk.title')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            onClick={() => {
              updatePcbSettings({ silk });
              onClose();
            }}
          >
            {t('common.apply')}
          </Button>
        </>
      }
    >
      <div className="grid gap-2">
        <p className="text-[12px] text-muted">{t('silk.intro')}</p>
        <Field label={t('silk.textSize')} wide>
          <NumberInput value={parseFloat(toMm(size).toFixed(3))} min={0.3} step={0.1} onCommit={(v) => set({ textSize: mm(v) })} suffix="mm" />
        </Field>
        <Field label={t('silk.textWidth')} wide>
          <NumberInput value={parseFloat(toMm(silk.textWidth ?? Math.max(size * 0.15, DEFAULT_MIN_SILK_WIDTH)).toFixed(3))} min={0.05} step={0.01} onCommit={(v) => set({ textWidth: mm(v) })} suffix="mm" />
        </Field>
        <Check checked={!!silk.showValues} onChange={(v) => set({ showValues: v })} label={t('silk.showValues')} />
        <Check checked={silk.clipPads !== false} onChange={(v) => set({ clipPads: v })} label={t('silk.clipPads')} />
        <div className="flex justify-end pt-1">
          <Button
            onClick={() => {
              resetAllLabels();
              onClose();
            }}
          >
            {t('silk.resetAll')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
