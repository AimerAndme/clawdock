/**
 * Task view: `/t` checklist + `/r` reminders with countdowns.
 * Keys (view focused): ↑/↓ select · Space toggle · D delete · Enter dismiss
 * reminder · S snooze 10m. Rows also expose the same actions on hover.
 * A 30s tick keeps "剩 xx" countdowns live while the page stays open.
 */
import { useEffect, useState } from 'preact/hooks';
import type { Reminder, Todo } from '../../shared/types';
import { IconCheck, IconClock, IconX } from './icons';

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
  onToggleTodo,
  onDeleteTodo,
  onDismissReminder,
  onSnoozeReminder,
  onClearDone,
}: {
  todos: Todo[];
  reminders: Reminder[];
  selectedTodo: number | null;
  selectedReminder: number | null;
  onSelectTodo: (id: number) => void;
  onSelectReminder: (id: number) => void;
  onToggleTodo: (id: number) => void;
  onDeleteTodo: (id: number) => void;
  onDismissReminder: (id: number) => void;
  onSnoozeReminder: (id: number) => void;
  onClearDone: () => void;
}) {
  // countdown refresh: re-render every 30s so "剩 xx" never goes stale
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div class="task-scroll">
      {/* todos */}
      <div class="list-head">
        <span class="list-title">待办</span>
        <span class="list-hint">
          <kbd>Space</kbd> 勾选
          <kbd>D</kbd> 删除
        </span>
        {todos.some((t) => t.done) && (
          <button class="link-btn" onClick={onClearDone}>
            清除已完成
          </button>
        )}
      </div>
      <div class="task-list">
        {todos.length === 0 && (
          <div class="empty-inline">
            暂无待办，输入 <code>/t 内容</code> 快速添加
          </div>
        )}
        {todos.map((t) => (
          <div
            key={t.id}
            class={`task-row ${selectedTodo === t.id ? 'is-selected' : ''} ${t.done ? 'is-done' : ''}`}
            onClick={() => onSelectTodo(t.id)}
          >
            <button
              class={`checkbox ${t.done ? 'is-done' : ''}`}
              role="checkbox"
              aria-checked={t.done}
              aria-label={t.done ? `取消完成：${t.content}` : `完成：${t.content}`}
              title={t.done ? '取消完成' : '标记完成'}
              onClick={(e) => {
                e.stopPropagation();
                onToggleTodo(t.id);
              }}
            >
              <IconCheck size={10} />
            </button>
            <span class="task-content" title={t.context_path ?? undefined}>
              {t.content}
            </span>
            {t.context_path && (
              <span class="task-ctx">{t.context_path.split('/').pop()}</span>
            )}
            <button
              class="row-del"
              title="删除"
              aria-label={`删除待办：${t.content}`}
              onClick={(e) => {
                e.stopPropagation();
                onDeleteTodo(t.id);
              }}
            >
              <IconX size={11} />
            </button>
          </div>
        ))}
      </div>

      {/* reminders */}
      <div class="section-gap" />
      <div class="list-head">
        <span class="list-title">提醒</span>
        <span class="list-hint">
          <kbd>Enter</kbd> 知道了
          <kbd>S</kbd> 延后 10 分钟
        </span>
      </div>
      <div class="task-list">
        {reminders.length === 0 && (
          <div class="empty-inline">
            暂无提醒，输入 <code>/r 25m 内容</code> 设置
          </div>
        )}
        {reminders.map((r) => (
          <div
            key={r.id}
            class={`task-row ${selectedReminder === r.id ? 'is-selected' : ''}`}
            onClick={() => onSelectReminder(r.id)}
          >
            <span class="remind-kind">
              <IconClock size={13} />
            </span>
            <span class="task-content">{r.message}</span>
            {r.cron_expr && <span class="remind-cron">{r.cron_expr}</span>}
            <span class="remind-time">
              <span>{timeLabel(r.trigger_at)}</span>
              <span>剩 {countdown(r.trigger_at)}</span>
            </span>
            <button
              class="row-del"
              title="知道了"
              aria-label={`关闭提醒：${r.message}`}
              onClick={(e) => {
                e.stopPropagation();
                onDismissReminder(r.id);
              }}
            >
              <IconCheck size={11} />
            </button>
            <button
              class="row-del"
              title="延后 10 分钟"
              aria-label={`延后提醒：${r.message}`}
              onClick={(e) => {
                e.stopPropagation();
                onSnoozeReminder(r.id);
              }}
            >
              <IconClock size={11} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
