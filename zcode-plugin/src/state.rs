use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const REPORTER_STATE_VERSION: u32 = 2;
const LOCK_WAIT: Duration = Duration::from_secs(3);
const STALE_LOCK: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReporterState {
    pub version: u32,
    pub round: u64,
    pub last_reminded_round: u64,
    #[serde(default)]
    pub last_counted_message_key: Option<String>,
}

impl Default for ReporterState {
    fn default() -> Self {
        Self {
            version: REPORTER_STATE_VERSION,
            round: 0,
            last_reminded_round: 0,
            last_counted_message_key: None,
        }
    }
}

#[derive(Debug, Default)]
pub struct StateOutcome {
    pub output: Option<Value>,
    pub warning: Option<String>,
}

pub fn state_file_path(data_dir: &Path, session_id: &str) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(session_id.as_bytes());
    data_dir
        .join("sessions")
        .join(format!("{}.json", hex::encode(hasher.finalize())))
}

fn lock_path_for(file_path: &Path) -> PathBuf {
    let mut lock = file_path.as_os_str().to_os_string();
    lock.push(".lock");
    PathBuf::from(lock)
}

fn parse_state(value: &Value) -> Option<ReporterState> {
    let object = value.as_object()?;
    let version = object.get("version")?.as_u64()?;
    if version != u64::from(REPORTER_STATE_VERSION) {
        return None;
    }
    let round = object.get("round")?.as_u64()?;
    let last_reminded_round = object.get("lastRemindedRound")?.as_u64()?;
    if last_reminded_round > round {
        return None;
    }
    let last_counted_message_key = match object.get("lastCountedMessageKey") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) if !text.is_empty() => Some(text.clone()),
        _ => return None,
    };
    Some(ReporterState {
        version: REPORTER_STATE_VERSION,
        round,
        last_reminded_round,
        last_counted_message_key,
    })
}

fn load_state(path: &Path) -> (ReporterState, Option<String>) {
    match fs::read_to_string(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => (ReporterState::default(), None),
        Err(_) => (
            ReporterState::default(),
            Some("unreadable reporter state; starting a fresh count".to_string()),
        ),
        Ok(text) => match serde_json::from_str::<Value>(&text) {
            Err(_) => (
                ReporterState::default(),
                Some("unreadable reporter state; starting a fresh count".to_string()),
            ),
            Ok(value) => match parse_state(&value) {
                Some(state) => (state, None),
                None => (
                    ReporterState::default(),
                    Some("invalid reporter state; starting a fresh count".to_string()),
                ),
            },
        },
    }
}

struct LockGuard {
    file: Option<File>,
    path: PathBuf,
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        self.file.take();
        let _ = fs::remove_file(&self.path);
    }
}

fn acquire_lock(lock_path: &Path) -> Result<LockGuard, String> {
    let started = Instant::now();
    loop {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(lock_path)
        {
            Ok(file) => {
                return Ok(LockGuard {
                    file: Some(file),
                    path: lock_path.to_path_buf(),
                });
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                if let Ok(metadata) = fs::metadata(lock_path) {
                    if let Ok(modified) = metadata.modified() {
                        if modified.elapsed().unwrap_or_default() > STALE_LOCK {
                            let _ = fs::remove_file(lock_path);
                            continue;
                        }
                    }
                }
                if started.elapsed() > LOCK_WAIT {
                    return Err("Timed out waiting for the reporter state lock".to_string());
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                return Err(format!("could not create reporter state lock: {error}"));
            }
        }
    }
}

fn write_state(file_path: &Path, state: &ReporterState) -> Result<(), String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut temporary = file_path.as_os_str().to_os_string();
    temporary.push(format!(".{}.{}.tmp", std::process::id(), timestamp));
    let temporary_path = PathBuf::from(temporary);
    let text = serde_json::to_string(state).map_err(|error| error.to_string())?;
    if let Err(error) = fs::write(&temporary_path, text) {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("could not write reporter state: {error}"));
    }
    if let Err(error) = fs::rename(&temporary_path, file_path) {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("could not replace reporter state: {error}"));
    }
    Ok(())
}

/// Lock one session, load/sanitize its state, let `mutate` return the next
/// state plus optional Hook output/warning, then persist the state.
pub fn with_reporter_state<F>(
    data_dir: &Path,
    session_id: &str,
    mutate: F,
) -> Result<StateOutcome, String>
where
    F: FnOnce(ReporterState) -> (ReporterState, Option<Value>, Option<String>),
{
    let file_path = state_file_path(data_dir, session_id);
    if let Some(parent) = file_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("could not create reporter state directory: {error}"))?;
    }
    let lock_path = lock_path_for(&file_path);
    let _lock = acquire_lock(&lock_path)?;
    let (state, load_warning) = load_state(&file_path);
    let (next_state, output, mutation_warning) = mutate(state);
    write_state(&file_path, &next_state)?;
    let warning = match (load_warning, mutation_warning) {
        (Some(first), Some(second)) => Some(format!("{first}; {second}")),
        (Some(first), None) => Some(first),
        (None, Some(second)) => Some(second),
        (None, None) => None,
    };
    Ok(StateOutcome { output, warning })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT_ID: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir() -> PathBuf {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "zcode-reporter-state-test-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn keeps_compatible_file_name_and_roundtrips_state() {
        let dir = temp_dir();
        let session = "session-test";
        assert_eq!(
            state_file_path(&dir, session)
                .file_name()
                .unwrap()
                .to_string_lossy(),
            format!("{}.json", hex::encode(Sha256::digest(session.as_bytes())))
        );
        let outcome = with_reporter_state(&dir, session, |mut state| {
            state.round = 1;
            state.last_counted_message_key = Some("zcode-db:msg".to_string());
            (state, None, Some("probe".to_string()))
        })
        .unwrap();
        assert_eq!(outcome.warning.as_deref(), Some("probe"));
        let text = fs::read_to_string(state_file_path(&dir, session)).unwrap();
        assert_eq!(
            text,
            r#"{"version":2,"round":1,"lastRemindedRound":0,"lastCountedMessageKey":"zcode-db:msg"}"#
        );
        let outcome = with_reporter_state(&dir, session, |state| (state, None, None)).unwrap();
        assert_eq!(outcome.warning, None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_state_starts_fresh_with_warning() {
        let dir = temp_dir();
        let path = state_file_path(&dir, "s");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "{not-json").unwrap();
        let outcome = with_reporter_state(&dir, "s", |state| {
            assert_eq!(state.round, 0);
            (state, None, None)
        })
        .unwrap();
        assert!(outcome
            .warning
            .unwrap()
            .contains("unreadable reporter state"));
        let outcome = with_reporter_state(&dir, "s", |state| {
            assert_eq!(state.round, 0);
            (state, None, None)
        })
        .unwrap();
        assert_eq!(outcome.warning, None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn version_one_state_is_incompatible_and_starts_from_zero() {
        let dir = temp_dir();
        let path = state_file_path(&dir, "s");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, r#"{"version":1,"round":5,"lastRemindedRound":5,"lastCountedMessageKey":"zcode-db:old"}"#).unwrap();
        let outcome = with_reporter_state(&dir, "s", |state| {
            assert_eq!(state.round, 0);
            assert_eq!(state.last_reminded_round, 0);
            assert_eq!(state.last_counted_message_key, None);
            (state, None, None)
        })
        .unwrap();
        assert!(outcome.warning.unwrap().contains("invalid reporter state"));
        let _ = fs::remove_dir_all(&dir);
    }
}
