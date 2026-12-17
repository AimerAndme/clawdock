/**
 * Task view: `/t` checklist + `/r` reminders with countdowns.
 * Keys (view focused): ↑/↓ select · Space toggle · D delete · Enter dismiss
 * reminder · S snooze 10m.
 */
import type { Reminder, Todo } from '../../shared/types';

function countdown(triggerAt: number): string {
  const delta = triggerAt - Date.now();
  if (delta <= 0) return 'now';
  const m = Math.floor(delta / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${m % 60}m`;
  return `${Math.floor(h / 24)}d${h % 24}h`;
}

function timeLabel(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function TaskView({
  todos,
  reminders,
  selectedTodo,
  selectedReminder,
  onSelectTodo,
  onSelectReminder,
  onClearDone,
}: {
  todos: Todo[];
  reminders: Reminder[];
  selectedTodo: number | null;
  selectedReminder: number | null;
  onSelectTodo: (id: number) => void;
  onSelectReminder: (id: number) => void;
  onClearDone: () => void;
}) {
  return (
    <div class="flex-1 overflow-y-auto px-3 py-2 text-[12.5px] text-[#e6edf3]">
      {/* todos */}
      <div class="mb-1 flex items-center justify-between text-[11px] text-[#5c6875]">
        <span>todos · Space 勾选 · D 删除</span>
        {todos.some((t) => t.done) && (
          <button class="rounded px-1 hover:bg-[#232b36] hover:text-[#e6edf3]" onClick={onClearDone}>
            clear done
          </button>
        )}
      </div>
      {todos.length === 0 && <div class="py-1 text-[#5c6875]">（空 — 输入 /t 〈内容〉 快速添加）</div>}
      {todos.map((t) => (
        <div
          key={t.id}
          class={`flex cursor-default items-center gap-2 rounded px-1.5 py-[3px] ${
            selectedTodo === t.id ? 'bg-[#161b23]' : ''
          } ${t.done ? 'text-[#5c6875]' : ''}`}
          onClick={() => onSelectTodo(t.id)}
        >
          <span class={`inline-block w-3 text-center ${t.done ? 'text-[#7ee0a3]' : 'text-[#5c6875]'}`}>
            {t.done ? '☑' : '☐'}
          </span>
          <span class={`flex-1 truncate ${t.done ? 'line-through' : ''}`} title={t.context_path ?? undefined}>
            {t.content}
          </span>
          {t.context_path && (
            <span class="max-w-[130px] truncate text-[10px] text-[#4a5560]">{t.context_path.split('/').pop()}</span>
          )}
        </div>
      ))}

      {/* reminders */}
      <div class="mb-1 mt-4 text-[11px] text-[#5c6875]">reminders · Enter 知道了 · S 延后10m</div>
      {reminders.length === 0 && <div class="py-1 text-[#5c6875]">（空 — /r 25m 〈内容〉 设置提醒）</div>}
      {reminders.map((r) => (
        <div
          key={r.id}
          class={`flex cursor-default items-center gap-2 rounded px-1.5 py-[3px] ${
            selectedReminder === r.id ? 'bg-[#161b23]' : ''
          }`}
          onClick={() => onSelectReminder(r.id)}
        >
          <span class="text-[#e5b567]">⏰</span>
          <span class="flex-1 truncate">{r.message}</span>
          {r.cron_expr && <span class="text-[10px] text-[#9ecbff]">{r.cron_expr}</span>}
          <span class="text-[10px] text-[#5c6875]">
            {timeLabel(r.trigger_at)} · in {countdown(r.trigger_at)}
          </span>
        </div>
      ))}
    </div>
  );
}
