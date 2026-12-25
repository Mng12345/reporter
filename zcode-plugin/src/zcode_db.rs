use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub fn resolve_zcode_database_path(
    data_dir: &Path,
    env: &HashMap<String, String>,
) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(override_path) = env
        .get("ZCODE_REPORTER_DB_PATH")
        .filter(|value| !value.is_empty())
    {
        candidates.push(PathBuf::from(override_path));
    }
    candidates.push(
        data_dir
            .join("..")
            .join("..")
            .join("..")
            .join("db")
            .join("db.sqlite"),
    );
    if let Some(home) = env.get("USERPROFILE").or_else(|| env.get("HOME")) {
        if !home.is_empty() {
            candidates.push(Path::new(home).join(".zcode/cli/db/db.sqlite"));
        }
    }
    candidates.into_iter().find(|path| path.is_file())
}

pub fn find_message_id_by_tool_call(
    db_path: &Path,
    session_id: &str,
    tool_call_id: &str,
    recent_limit: u32,
) -> Option<String> {
    try_find_message_id_by_tool_call(db_path, session_id, tool_call_id, recent_limit)
        .ok()
        .flatten()
}

pub fn try_find_message_id_by_tool_call(
    db_path: &Path,
    session_id: &str,
    tool_call_id: &str,
    recent_limit: u32,
) -> rusqlite::Result<Option<String>> {
    if session_id.is_empty() || tool_call_id.is_empty() || recent_limit == 0 {
        return Ok(None);
    }
    let connection = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    let _ = connection.busy_timeout(Duration::from_millis(250));
    let recent_ids: Vec<String> = {
        let mut statement = connection.prepare(
            "SELECT id FROM message WHERE session_id = ?1 ORDER BY time_created DESC LIMIT ?2",
        )?;
        let rows = statement.query_map(params![session_id, recent_limit], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<Vec<String>>>()?
    };
    let mut in_message = connection.prepare(
        "SELECT 1 AS found FROM part WHERE message_id = ?1 AND json_extract(data, '$.type') = 'tool' AND json_extract(data, '$.callID') = ?2 LIMIT 1",
    )?;
    for message_id in recent_ids {
        if in_message.exists(params![message_id, tool_call_id])? {
            return Ok(Some(message_id));
        }
    }
    let mut by_session = connection.prepare(
        "SELECT message_id FROM part WHERE session_id = ?1 AND json_extract(data, '$.type') = 'tool' AND json_extract(data, '$.callID') = ?2 LIMIT 1",
    )?;
    by_session
        .query_row(params![session_id, tool_call_id], |row| row.get(0))
        .optional()
}

/// Find the newest persisted assistant reply for one session. Stop uses this to
/// count a final reply that had no tool call and therefore reached no tool hook.
pub fn find_latest_assistant_message_id(db_path: &Path, session_id: &str) -> Option<String> {
    try_find_latest_assistant_message_id(db_path, session_id)
        .ok()
        .flatten()
}

pub fn try_find_latest_assistant_message_id(
    db_path: &Path,
    session_id: &str,
) -> rusqlite::Result<Option<String>> {
    if session_id.is_empty() {
        return Ok(None);
    }
    let connection = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    let _ = connection.busy_timeout(Duration::from_millis(250));
    connection
        .query_row(
            "SELECT id FROM message WHERE session_id = ?1 AND json_extract(data, '$.role') = 'assistant' ORDER BY time_created DESC, sequence DESC, id DESC LIMIT 1",
            params![session_id],
            |row| row.get(0),
        )
        .optional()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT_ID: AtomicUsize = AtomicUsize::new(0);

    fn fixture() -> (PathBuf, PathBuf) {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "zcode-reporter-db-test-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let cli_root = root.join("cli");
        let db_dir = cli_root.join("db");
        std::fs::create_dir_all(&db_dir).unwrap();
        let db_path = db_dir.join("db.sqlite");
        let connection = Connection::open(&db_path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL);
                 CREATE TABLE part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, data TEXT NOT NULL);",
            )
            .unwrap();
        let messages = [
            ("msg_old", "sess_db", 1),
            ("msg_parallel", "sess_db", 2),
            ("msg_later_text", "sess_db", 3),
            ("msg_other_session", "other", 4),
        ];
        for (id, session, time) in messages {
            connection
                .execute(
                    "INSERT INTO message(id, session_id, time_created) VALUES (?1, ?2, ?3)",
                    params![id, session, time],
                )
                .unwrap();
        }
        let parts = [
            (
                "msg_old",
                "sess_db",
                json!({"type":"tool","callID":"call_old"}),
            ),
            (
                "msg_parallel",
                "sess_db",
                json!({"type":"reasoning","text":"x"}),
            ),
            (
                "msg_parallel",
                "sess_db",
                json!({"type":"tool","callID":"call_a"}),
            ),
            (
                "msg_parallel",
                "sess_db",
                json!({"type":"tool","callID":"call_b"}),
            ),
            (
                "msg_later_text",
                "sess_db",
                json!({"type":"text","text":"done"}),
            ),
            (
                "msg_other_session",
                "other",
                json!({"type":"tool","callID":"call_other"}),
            ),
        ];
        for (message, session, data) in parts {
            connection
                .execute(
                    "INSERT INTO part(message_id, session_id, data) VALUES (?1, ?2, ?3)",
                    params![message, session, data.to_string()],
                )
                .unwrap();
        }
        let data_dir = cli_root.join("plugins/data/reporter-reminder@test");
        (root, data_dir)
    }

    #[test]
    fn maps_a_tool_call_to_its_owning_message_even_for_parallel_tools() {
        let (root, data_dir) = fixture();
        let db = root.join("cli/db/db.sqlite");
        assert_eq!(
            find_message_id_by_tool_call(&db, "sess_db", "call_a", 80).as_deref(),
            Some("msg_parallel")
        );
        assert_eq!(
            find_message_id_by_tool_call(&db, "sess_db", "call_b", 80).as_deref(),
            Some("msg_parallel")
        );
        assert_eq!(
            find_message_id_by_tool_call(&db, "sess_db", "call_old", 1).as_deref(),
            Some("msg_old")
        );
        assert_eq!(
            find_message_id_by_tool_call(&db, "sess_db", "missing", 80),
            None
        );
        assert_eq!(
            find_message_id_by_tool_call(&db, "sess_db", "call_other", 80),
            None
        );
        let resolved = resolve_zcode_database_path(&data_dir, &HashMap::new()).unwrap();
        assert_eq!(
            std::fs::canonicalize(resolved).unwrap(),
            std::fs::canonicalize(db).unwrap()
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn finds_only_the_latest_assistant_message_for_the_requested_session() {
        let root = std::env::temp_dir().join(format!(
            "zcode-reporter-latest-assistant-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let db = root.join("db.sqlite");
        let connection = Connection::open(&db).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, sequence INTEGER, data TEXT NOT NULL);",
            )
            .unwrap();
        let rows = [
            ("msg_old_assistant", "sess_a", 1, 1, "assistant"),
            ("msg_new_assistant", "sess_a", 2, 2, "assistant"),
            ("msg_latest_user", "sess_a", 3, 3, "user"),
            ("msg_b_assistant", "sess_b", 9, 9, "assistant"),
        ];
        for (id, session, time, sequence, role) in rows {
            connection
                .execute(
                    "INSERT INTO message(id, session_id, time_created, sequence, data) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, session, time, sequence, json!({ "role": role }).to_string()],
                )
                .unwrap();
        }
        assert_eq!(
            try_find_latest_assistant_message_id(&db, "sess_a")
                .unwrap()
                .as_deref(),
            Some("msg_new_assistant")
        );
        assert_eq!(
            try_find_latest_assistant_message_id(&db, "sess_missing").unwrap(),
            None
        );
        assert_eq!(try_find_latest_assistant_message_id(&db, "").unwrap(), None);
        assert_eq!(
            try_find_latest_assistant_message_id(&root.join("missing.sqlite"), "sess_a").ok(),
            None
        );
        let _ = std::fs::remove_dir_all(root);
    }
}
