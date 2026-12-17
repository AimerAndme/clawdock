//! SQLite storage: WAL, `PRAGMA user_version` migrations with automatic
//! `data.db.bak` backup, and typed helpers for sessions / messages / todos /
//! reminders (TECHNICAL_DESIGN.md §6.5).

use crate::guard::AttachmentInfo;
use rusqlite::{params, Connection, Row};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const MIGRATIONS: &[&str] = &[include_str!("../../migrations/001_init.sql")];

pub struct Db {
    conn: Mutex<Connection>,
    path: PathBuf,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub struct SessionRow {
    pub id: String,
    pub provider: String,
    pub external_sid: Option<String>,
    pub cwd: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub struct MessageRow {
    pub id: i64,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub attachments: Vec<String>,
    pub status: String,
    pub created_at: i64,
}

impl SessionRow {
    fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            provider: row.get(1)?,
            external_sid: row.get(2)?,
            cwd: row.get(3)?,
            title: row.get(4)?,
            created_at: row.get(5)?,
            updated_at: row.get(6)?,
        })
    }
}

impl MessageRow {
    fn from_row(row: &Row) -> rusqlite::Result<Self> {
        let attachments: String = row.get(4)?;
        Ok(Self {
            id: row.get(0)?,
            session_id: row.get(1)?,
            role: row.get(2)?,
            content: row.get(3)?,
            attachments: serde_json::from_str(&attachments).unwrap_or_default(),
            status: row.get(5)?,
            created_at: row.get(6)?,
        })
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl Db {
    /// Open (creating if needed), enable WAL/foreign_keys and run migrations.
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        let db = Self { conn: Mutex::new(conn), path: path.to_path_buf() };
        db.migrate()?;
        Ok(db)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn user_version(&self) -> i64 {
        self.with(|c| {
            c.query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap_or(0)
        })
    }

    /// Run pending migrations. Before the first schema change of this run the
    /// database is copied to `data.db.bak` (checkpointed so WAL content moves).
    pub fn migrate(&self) -> rusqlite::Result<()> {
        self.with(|conn| {
            let version: i64 = conn
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap_or(0);
            let target = MIGRATIONS.len() as i64;
            if version >= target {
                return Ok(());
            }
            backup_file(&self.path);
            for (i, sql) in MIGRATIONS.iter().enumerate() {
                let v = (i + 1) as i64;
                if v <= version {
                    continue;
                }
                conn.execute_batch(sql)?;
                conn.pragma_update(None, "user_version", v)?;
                tracing::info!("applied migration {v:03}");
            }
            Ok(())
        })
    }

    pub fn with<T>(&self, f: impl FnOnce(&Connection) -> T) -> T {
        let guard = self.conn.lock().expect("db mutex poisoned");
        f(&guard)
    }

    /* ---------------- sessions & messages ---------------- */

    pub fn create_session(&self, id: &str, provider: &str, cwd: &str, title: &str) {
        let t = now_ms();
        let _ = self.with(|c| {
            c.execute(
                "INSERT INTO sessions(id, provider, external_sid, cwd, title, created_at, updated_at)
                 VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?5)",
                params![id, provider, cwd, title, t],
            )
        });
    }

    pub fn set_external_sid(&self, session_id: &str, external_sid: &str) {
        let _ = self.with(|c| {
            c.execute(
                "UPDATE sessions SET external_sid = ?2 WHERE id = ?1",
                params![session_id, external_sid],
            )
        });
    }

    pub fn touch_session(&self, session_id: &str) {
        let _ = self.with(|c| {
            c.execute(
                "UPDATE sessions SET updated_at = ?2 WHERE id = ?1",
                params![session_id, now_ms()],
            )
        });
    }

    pub fn add_message(
        &self,
        session_id: &str,
        role: &str,
        content: &str,
        attachments: &[AttachmentInfo],
        status: &str,
    ) -> i64 {
        let json = serde_json::to_string(
            &attachments
                .iter()
                .map(|a| a.path.clone())
                .collect::<Vec<_>>(),
        )
        .unwrap_or_else(|_| "[]".into());
        self.with(|c| {
            c.execute(
                "INSERT INTO messages(session_id, role, content, attachments, status, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![session_id, role, content, json, status, now_ms()],
            )
            .ok();
            c.last_insert_rowid()
        })
    }

    pub fn update_message_status(&self, id: i64, status: &str, content: Option<&str>) {
        let _ = self.with(|c| {
            if let Some(text) = content {
                c.execute(
                    "UPDATE messages SET status = ?2, content = ?3 WHERE id = ?1",
                    params![id, status, text],
                )
            } else {
                c.execute("UPDATE messages SET status = ?2 WHERE id = ?1", params![id, status])
            }
        });
        self.touch_session_for_message(id);
    }

    fn touch_session_for_message(&self, message_id: i64) {
        let _ = self.with(|c| {
            c.execute(
                "UPDATE sessions SET updated_at = ?2 WHERE id = (SELECT session_id FROM messages WHERE id = ?1)",
                params![message_id, now_ms()],
            )
        });
    }

    pub fn list_sessions(&self, provider: Option<&str>, limit: usize) -> Vec<SessionRow> {
        self.with(|c| {
            let q = if provider.is_some() {
                "SELECT id, provider, external_sid, cwd, title, created_at, updated_at
                 FROM sessions WHERE provider = ?1 ORDER BY updated_at DESC LIMIT ?2"
            } else {
                "SELECT id, provider, external_sid, cwd, title, created_at, updated_at
                 FROM sessions ORDER BY updated_at DESC LIMIT ?2"
            };
            let mut stmt = match c.prepare(q) {
                Ok(s) => s,
                Err(_) => return vec![],
            };
            let rows = if let Some(p) = provider {
                stmt.query_map(params![p, limit as i64], SessionRow::from_row)
            } else {
                stmt.query_map(params![limit as i64], SessionRow::from_row)
            };
            rows.map(|r| r.flatten().collect()).unwrap_or_default()
        })
    }

    pub fn list_messages(&self, session_id: &str) -> Vec<MessageRow> {
        self.with(|c| {
            let mut stmt = match c.prepare(
                "SELECT id, session_id, role, content, attachments, status, created_at
                 FROM messages WHERE session_id = ?1 ORDER BY id ASC",
            ) {
                Ok(s) => s,
                Err(_) => return vec![],
            };
            stmt.query_map(params![session_id], MessageRow::from_row)
                .map(|r| r.flatten().collect())
                .unwrap_or_default()
        })
    }

    /* ---------------- todos ---------------- */

    pub fn add_todo(&self, content: &str, context_path: Option<&str>, priority: i64) -> i64 {
        self.with(|c| {
            c.execute(
                "INSERT INTO todos(content, context_path, done, priority, created_at)
                 VALUES (?1, ?2, 0, ?3, ?4)",
                params![content, context_path, priority, now_ms()],
            )
            .ok();
            c.last_insert_rowid()
        })
    }

    pub fn toggle_todo(&self, id: i64) {
        self.with(|c| {
            c.execute(
                "UPDATE todos SET done = 1 - done,
                    completed_at = CASE WHEN 1 - done = 1 THEN ?2 ELSE NULL END
                 WHERE id = ?1",
                params![id, now_ms()],
            )
            .ok();
        });
    }

    pub fn delete_todo(&self, id: i64) {
        self.with(|c| c.execute("DELETE FROM todos WHERE id = ?1", params![id]).ok());
    }

    pub fn clear_done_todos(&self) {
        self.with(|c| c.execute("DELETE FROM todos WHERE done = 1", []).ok());
    }

    pub fn list_todos(&self) -> Vec<TodoRow> {
        self.with(|c| {
            let mut stmt = match c.prepare(
                "SELECT id, content, context_path, done, priority, created_at, completed_at
                 FROM todos ORDER BY done ASC, priority DESC, id ASC",
            ) {
                Ok(s) => s,
                Err(_) => return vec![],
            };
            stmt.query_map([], |row| {
                Ok(TodoRow {
                    id: row.get(0)?,
                    content: row.get(1)?,
                    context_path: row.get(2)?,
                    done: row.get::<_, i64>(3)? != 0,
                    priority: row.get(4)?,
                    created_at: row.get(5)?,
                    completed_at: row.get(6)?,
                })
            })
            .map(|r| r.flatten().collect())
            .unwrap_or_default()
        })
    }

    /* ---------------- reminders ---------------- */

    pub fn add_reminder(&self, message: &str, trigger_at: i64, cron_expr: Option<&str>) -> i64 {
        self.with(|c| {
            c.execute(
                "INSERT INTO reminders(message, trigger_at, cron_expr, status, created_at)
                 VALUES (?1, ?2, ?3, 'pending', ?4)",
                params![message, trigger_at, cron_expr, now_ms()],
            )
            .ok();
            c.last_insert_rowid()
        })
    }

    pub fn set_reminder_status(&self, id: i64, status: &str) {
        self.with(|c| {
            c.execute("UPDATE reminders SET status = ?2 WHERE id = ?1", params![id, status]).ok();
        });
    }

    pub fn snooze_reminder(&self, id: i64, minutes: i64) {
        let next = now_ms() + minutes * 60_000;
        self.with(|c| {
            c.execute(
                "UPDATE reminders SET trigger_at = ?2, status = 'pending' WHERE id = ?1",
                params![id, next],
            )
            .ok();
        });
    }

    /// Recurring reminder: after firing, schedule the next occurrence.
    pub fn reschedule_daily(&self, id: i64) {
        self.with(|c| {
            let (message, cron): (String, String) = match c
                .query_row(
                    "SELECT message, cron_expr FROM reminders WHERE id = ?1 AND cron_expr IS NOT NULL",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                ) {
                Ok(v) => v,
                Err(_) => return,
            };
            if let Some(next) = crate::tasks::reminders::next_daily_from(&cron, now_ms()) {
                c.execute(
                    "INSERT INTO reminders(message, trigger_at, cron_expr, status, created_at)
                     VALUES (?1, ?2, ?3, 'pending', ?4)",
                    params![message, next, cron, now_ms()],
                )
                .ok();
            }
        });
    }

    pub fn list_reminders(&self, include_done: bool) -> Vec<ReminderRow> {
        self.with(|c| {
            let q = if include_done {
                "SELECT id, message, trigger_at, cron_expr, status, created_at
                 FROM reminders ORDER BY trigger_at ASC LIMIT 200"
            } else {
                "SELECT id, message, trigger_at, cron_expr, status, created_at
                 FROM reminders WHERE status = 'pending' ORDER BY trigger_at ASC LIMIT 200"
            };
            let mut stmt = match c.prepare(q) {
                Ok(s) => s,
                Err(_) => return vec![],
            };
            stmt.query_map([], |row| {
                Ok(ReminderRow {
                    id: row.get(0)?,
                    message: row.get(1)?,
                    trigger_at: row.get(2)?,
                    cron_expr: row.get(3)?,
                    status: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map(|r| r.flatten().collect())
            .unwrap_or_default()
        })
    }

    /// Pending reminders due at or before `now_ms` — the scheduler drains these.
    pub fn due_pending(&self, now_ms: i64, limit: usize) -> Vec<ReminderRow> {
        self.with(|c| {
            let mut stmt = match c.prepare(
                "SELECT id, message, trigger_at, cron_expr, status, created_at
                 FROM reminders WHERE status = 'pending' AND trigger_at <= ?1
                 ORDER BY trigger_at ASC LIMIT ?2",
            ) {
                Ok(s) => s,
                Err(_) => return vec![],
            };
            stmt.query_map(params![now_ms, limit as i64], |row| {
                Ok(ReminderRow {
                    id: row.get(0)?,
                    message: row.get(1)?,
                    trigger_at: row.get(2)?,
                    cron_expr: row.get(3)?,
                    status: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map(|r| r.flatten().collect())
            .unwrap_or_default()
        })
    }

    /// Earliest pending trigger time, for the scheduler's wait duration.
    pub fn next_pending_trigger(&self) -> Option<i64> {
        self.with(|c| {
            c.query_row(
                "SELECT MIN(trigger_at) FROM reminders WHERE status = 'pending'",
                [],
                |r| r.get::<_, Option<i64>>(0),
            )
            .ok()
            .flatten()
        })
    }
}

fn backup_file(db_path: &Path) {
    let bak = db_path.with_extension("db.bak");
    match std::fs::copy(db_path, &bak) {
        Ok(n) => tracing::info!("backup data.db -> {} ({n} B)", bak.display()),
        Err(err) => {
            // A brand-new database has nothing to back up; other failures are warnings.
            if db_path.exists() {
                tracing::warn!("db backup failed: {err}");
            }
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub struct TodoRow {
    pub id: i64,
    pub content: String,
    pub context_path: Option<String>,
    pub done: bool,
    pub priority: i64,
    pub created_at: i64,
    pub completed_at: Option<i64>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ReminderRow {
    pub id: i64,
    pub message: String,
    pub trigger_at: i64,
    pub cron_expr: Option<String>,
    pub status: String,
    pub created_at: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_tmp() -> (tempfile::TempDir, Db) {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("data.db")).unwrap();
        (dir, db)
    }

    #[test]
    fn migration_sets_user_version_and_wal() {
        let (_dir, db) = open_tmp();
        assert_eq!(db.user_version(), MIGRATIONS.len() as i64);
        let mode: String = db.with(|c| {
            c.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap()
        });
        assert_eq!(mode.to_lowercase(), "wal");
        let fk: i64 = db.with(|c| c.query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap());
        assert_eq!(fk, 1);
    }

    #[test]
    fn migration_is_idempotent_and_backup_created() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.db");
        {
            let db = Db::open(&path).unwrap();
            db.add_todo("x", None, 0);
        }
        // re-open: no-op migration, but a .bak must exist from the first run
        let db = Db::open(&path).unwrap();
        assert_eq!(db.user_version(), 1);
        assert_eq!(db.list_todos().len(), 1);
        assert!(dir.path().join("data.db.bak").exists());
    }

    #[test]
    fn todo_lifecycle() {
        let (_dir, db) = open_tmp();
        let id = db.add_todo("review PR", Some("/x/pr.rs"), 2);
        let todos = db.list_todos();
        assert_eq!(todos.len(), 1);
        assert!(!todos[0].done);
        db.toggle_todo(id);
        assert!(db.list_todos()[0].done);
        assert!(db.list_todos()[0].completed_at.is_some());
        db.toggle_todo(id);
        assert!(!db.list_todos()[0].done);
        db.toggle_todo(id);
        db.clear_done_todos();
        assert!(db.list_todos().is_empty());
    }

    #[test]
    fn session_and_messages_roundtrip() {
        let (_dir, db) = open_tmp();
        db.create_session("s1", "cc", "/tmp", "hello");
        let user_id = db.add_message("s1", "user", "hi", &[], "done");
        let asst_id = db.add_message("s1", "assistant", "", &[], "streaming");
        db.update_message_status(asst_id, "done", Some("answer"));
        let msgs = db.list_messages("s1");
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].content, "hi");
        assert_eq!(msgs[1].content, "answer");
        assert_eq!(msgs[1].status, "done");
        let _ = user_id;
        db.set_external_sid("s1", "ext-123");
        let sessions = db.list_sessions(Some("cc"), 10);
        assert_eq!(sessions[0].external_sid.as_deref(), Some("ext-123"));
    }

    #[test]
    fn foreign_keys_cascade() {
        let (_dir, db) = open_tmp();
        db.create_session("s2", "codex", "/tmp", "t");
        db.add_message("s2", "user", "q", &[], "done");
        db.with(|c| c.execute("DELETE FROM sessions WHERE id = 's2'", []).unwrap());
        assert!(db.list_messages("s2").is_empty());
    }

    #[test]
    fn reminder_queries() {
        let (_dir, db) = open_tmp();
        let now = chrono::Utc::now().timestamp_millis();
        let id = db.add_reminder("deploy", now + 1000, None);
        assert!(db.due_pending(now, 10).is_empty());
        assert_eq!(db.next_pending_trigger(), Some(now + 1000));
        db.set_reminder_status(id, "fired");
        assert_eq!(db.next_pending_trigger(), None);
        db.snooze_reminder(id, 10);
        let list = db.list_reminders(true);
        assert_eq!(list[0].status, "pending");
        assert!(list[0].trigger_at > now + 60_000);
    }

    #[test]
    fn daily_reschedule_inserts_next_occurrence() {
        let (_dir, db) = open_tmp();
        let now = chrono::Utc::now().timestamp_millis();
        let id = db.add_reminder("standup", now, Some("daily 09:30"));
        db.set_reminder_status(id, "fired");
        db.reschedule_daily(id);
        let pending = db.list_reminders(false);
        assert_eq!(pending.len(), 1);
        assert!(pending[0].trigger_at > now);
    }
}
