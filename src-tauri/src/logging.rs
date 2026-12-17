//! Size-capped ring log: `~/.pet-agent/logs/pet.log`, 5 MB × 2 files.
//!
//! `tracing-appender` only rotates by date; the SLA wants hard size caps, so
//! this is a tiny custom writer that shifts `pet.log` → `pet.log.1` on
//! overflow and never keeps more than two files.

use std::fs::{File, OpenOptions};
use std::io::Write as IoWrite;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const MAX_BYTES: u64 = 5 * 1024 * 1024;

struct RingFile {
    path: PathBuf,
    file: Option<File>,
    written: u64,
}

impl RingFile {
    fn new(path: PathBuf) -> Self {
        Self { path, file: None, written: 0 }
    }

    fn roll(&mut self) {
        let first = &self.path;
        let second = self.path.with_extension("log.1");
        let _ = std::fs::rename(first, &second);
        self.file = None;
        self.written = 0;
    }
}

impl IoWrite for RingFile {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.file.is_none() {
            if self.path.exists() {
                self.written = self.path.metadata().map(|m| m.len()).unwrap_or(0);
                if self.written >= MAX_BYTES {
                    self.roll();
                }
            }
            self.file = Some(
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&self.path)?,
            );
        }
        let n = self.file.as_mut().unwrap().write(buf)?;
        self.written += n as u64;
        if self.written >= MAX_BYTES {
            // rotate *after* flushing this line out
            self.file = None;
            self.roll();
        }
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        if let Some(f) = self.file.as_mut() {
            f.flush()?;
        }
        Ok(())
    }
}

/// Install the global subscriber writing into `logs/pet.log`.
/// `RUST_LOG` overrides the default `info` level filter.
pub fn init(log_dir: &std::path::Path) {
    let _ = std::fs::create_dir_all(log_dir);
    let ring = Arc::new(Mutex::new(RingFile::new(log_dir.join("pet.log"))));
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(false)
        .with_writer(move || SharedWriter(ring.clone()))
        .try_init();
}

struct SharedWriter(Arc<Mutex<RingFile>>);

impl std::io::Write for SharedWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self.0.lock() {
            Ok(mut f) => f.write(buf),
            Err(_) => Ok(0),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        if let Ok(mut f) = self.0.lock() {
            f.flush()?;
        }
        Ok(())
    }
}
