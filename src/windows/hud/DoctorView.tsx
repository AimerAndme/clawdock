/**
 * `/doctor` diagnostics view — compact mono report.
 */
import type { DoctorLine, DoctorSection } from '../../shared/types';

const STATUS_COLOR: Record<string, string> = {
  ok: 'text-[#7ee0a3]',
  warn: 'text-[#e5b567]',
  err: 'text-[#ef6a6a]',
  info: 'text-[#9aa7b4]',
};

const STATUS_GLYPH: Record<string, string> = {
  ok: '✓',
  warn: '!',
  err: '✗',
  info: '·',
};

function Line({ line }: { line: DoctorLine }) {
  return (
    <div class="flex items-start gap-2 py-[2px]">
      <span class={`${STATUS_COLOR[line.status] ?? STATUS_COLOR.info} w-3 shrink-0`}>
        {STATUS_GLYPH[line.status] ?? '·'}
      </span>
      <span class="w-[110px] shrink-0 text-[#5c6875]">{line.label}</span>
      <span class={`hud-selectable flex-1 whitespace-pre-wrap break-all ${STATUS_COLOR[line.status] ?? 'text-[#c9d5e1]'}`}>
        {line.value}
      </span>
    </div>
  );
}

export function DoctorView({ sections }: { sections: DoctorSection[] }) {
  return (
    <div class="hud-selectable flex-1 overflow-y-auto px-3 py-2 text-[12px]">
      {sections.map((s) => (
        <div key={s.title} class="mb-3">
          <div class="mb-1 border-b border-[#1a212b] pb-0.5 text-[11px] tracking-widest text-[#5c6875]">
            {s.title.toUpperCase()}
          </div>
          {s.lines.map((l, i) => (
            <Line key={i} line={l} />
          ))}
        </div>
      ))}
    </div>
  );
}
