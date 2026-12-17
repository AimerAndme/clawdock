/**
 * `/doctor` diagnostics view — ledger-style aligned report.
 */
import type { DoctorLine, DoctorSection, DoctorStatus } from '../../shared/types';
import { IconAlert, IconCheck, IconInfo, IconX } from './icons';

const STATUS_ICON: Record<DoctorStatus, (p: { size?: number }) => preact.VNode> = {
  ok: IconCheck,
  warn: IconAlert,
  err: IconX,
  info: IconInfo,
};

function Line({ line }: { line: DoctorLine }) {
  const StatusIcon = STATUS_ICON[line.status] ?? IconInfo;
  return (
    <div class={`doc-line is-${line.status}`}>
      <span class="doc-status">
        <StatusIcon size={13} />
      </span>
      <span class="doc-label">{line.label}</span>
      <span class="doc-value hud-selectable">{line.value}</span>
    </div>
  );
}

export function DoctorView({ sections }: { sections: DoctorSection[] }) {
  return (
    <div class="doc-scroll">
      {sections.map((s) => (
        <section key={s.title} class="doc-section">
          <h3 class="doc-title">{s.title}</h3>
          {s.lines.map((l, i) => (
            <Line key={i} line={l} />
          ))}
        </section>
      ))}
    </div>
  );
}
