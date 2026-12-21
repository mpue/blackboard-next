// Board outline as a table of corners (mm) with a corner radius each: for
// exact dimensions, where dragging the corners on the board is too coarse.

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Doc, OutlineVertex } from '../model/types.ts';
import { activeDoc, commit, toast, useStore } from '../store/store.ts';
import { useT } from '../i18n/i18n.ts';
import { mm, toMm } from '../pcb/units.ts';
import { boardVertices } from '../pcb/outline.ts';
import { applyOutline, isSimpleOutline } from '../pcb/cut.ts';
import { Button, Dialog, IconButton, NumberInput } from './primitives.tsx';

/** One corner in millimetres. */
interface Row {
  x: number;
  y: number;
  r: number;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

export function OutlineDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const ds = useStore((s) => activeDoc(s));
  const [rows, setRows] = useState<Row[]>(() => (ds ? boardVertices(ds.doc).map((v) => ({ x: round(toMm(v.x)), y: round(toMm(v.y)), r: round(toMm(v.r ?? 0)) })) : []));
  const [radius, setRadius] = useState(2);
  if (!ds?.doc.pcb) return null;
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const apply = () => {
    if (rows.length < 3) {
      toast(t('outline.tooFew'), 'error');
      return;
    }
    const vs: OutlineVertex[] = rows.map((r) => (r.r > 0 ? { x: mm(r.x), y: mm(r.y), r: mm(r.r) } : { x: mm(r.x), y: mm(r.y) }));
    if (!isSimpleOutline(vs)) {
      toast(t('outline.invalid'), 'error');
      return;
    }
    commit((doc) => void applyOutline(doc as Doc, vs));
    window.dispatchEvent(new Event('bb:fit'));
    onClose();
  };
  return (
    <Dialog
      title={t('outline.title')}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" onClick={apply}>
            {t('common.apply')}
          </Button>
        </>
      }
    >
      <div className="grid gap-2">
        <p className="text-[12px] text-muted">{t('outline.intro')}</p>
        <div className="bb-scroll grid max-h-[46vh] grid-cols-[1.5rem_1fr_1fr_1fr_2rem] items-center gap-x-2 gap-y-1 overflow-auto pr-1 text-[12px]">
          <span />
          <span className="text-muted">X</span>
          <span className="text-muted">Y</span>
          <span className="text-muted">{t('outline.radius')}</span>
          <span />
          {rows.map((r, i) => (
            <div key={i} className="contents">
              <span className="text-right tabular-nums text-muted">{i + 1}</span>
              <NumberInput value={r.x} step={0.5} onCommit={(v) => set(i, { x: v })} suffix="mm" />
              <NumberInput value={r.y} step={0.5} onCommit={(v) => set(i, { y: v })} suffix="mm" />
              <NumberInput value={r.r} min={0} step={0.5} onCommit={(v) => set(i, { r: v })} suffix="mm" />
              <IconButton icon={Trash2} label={t('outline.remove')} disabled={rows.length <= 3} onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))} />
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            icon={Plus}
            onClick={() =>
              setRows((rs) => {
                // halfway between the last and the first corner
                const a = rs[rs.length - 1];
                const b = rs[0];
                return [...rs, { x: round((a.x + b.x) / 2), y: round((a.y + b.y) / 2), r: 0 }];
              })
            }
          >
            {t('outline.add')}
          </Button>
          <span className="ml-auto" />
          <div className="w-28">
            <NumberInput value={radius} min={0} step={0.5} onCommit={setRadius} suffix="mm" />
          </div>
          <Button onClick={() => setRows((rs) => rs.map((r) => ({ ...r, r: radius })))}>{t('outline.roundAll')}</Button>
        </div>
      </div>
    </Dialog>
  );
}
