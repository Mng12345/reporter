use reporter_reminder_zcode::handler::handle_hook_event;
use reporter_reminder_zcode::state::state_file_path;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_ID: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "zcode-reporter-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn transcript(root: &Path, message_id: &str, tool_ids: &[&str]) -> PathBuf {
    let path = root.join("transcript.jsonl");
    let content: Vec<Value> = tool_ids
        .iter()
        .map(|id| json!({"type":"tool_use","id":id}))
        .collect();
    let line = json!({
        "type": "assistant",
        "message": {"id": message_id, "role": "assistant", "content": content}
    });
    fs::write(&path, format!("{line}\n")).unwrap();
    path
}

fn tool_payload(session: &str, transcript: &Path, tool_id: &str) -> Value {
    json!({
        "hook_event_name": "PreToolUse",
        "session_id": session,
        "transcript_path": transcript,
        "tool_use_id": tool_id,
        "tool_name": "Read",
        "tool_input": {}
    })
}

fn post_payload(session: &str, transcript: &Path, tool_id: &str) -> Value {
    json!({
        "hook_event_name": "PostToolUse",
        "session_id": session,
        "transcript_path": transcript,
        "tool_use_id": tool_id
    })
}

fn stop_payload(session: &str) -> Value {
    json!({"hook_event_name": "Stop", "session_id": session})
}

fn state(root: &Path, session: &str) -> Value {
    serde_json::from_str(&fs::read_to_string(state_file_path(root, session)).unwrap()).unwrap()
}

fn no_db_env() -> HashMap<String, String> {
    HashMap::new()
}

fn database_env(path: &Path) -> HashMap<String, String> {
    HashMap::from([(
        "ZCODE_REPORTER_DB_PATH".to_string(),
        path.to_string_lossy().to_string(),
    )])
}

fn create_database(path: &Path) {
    let connection = Connection::open(path).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE message (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                time_created INTEGER NOT NULL,
                sequence INTEGER,
                data TEXT NOT NULL
             );
             CREATE TABLE part (
                message_id TEXT NOT NULL,
                session_id TEXT NOT NULL,
                data TEXT NOT NULL
             );",
        )
        .unwrap();
}

fn add_message(
    connection: &Connection,
    id: &str,
    session: &str,
    time: i64,
    sequence: i64,
    role: &str,
) {
    connection
        .execute(
            "INSERT INTO message(id, session_id, time_created, sequence, data) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                id,
                session,
                time,
                sequence,
                json!({"role": role}).to_string()
            ],
        )
        .unwrap();
}

fn add_tool_part(connection: &Connection, message_id: &str, session: &str, call_id: &str) {
    connection
        .execute(
            "INSERT INTO part(message_id, session_id, data) VALUES (?1, ?2, ?3)",
            params![
                message_id,
                session,
                json!({"type": "tool", "callID": call_id}).to_string()
            ],
        )
        .unwrap();
}

#[test]
fn fifth_tool_reply_reminds_and_parallel_tools_in_one_message_count_once() {
    let temp = TempDir::new("rounds");
    let dir = temp.0.join("data");
    let first_transcript = transcript(&temp.0, "msg_1", &["tool_1a", "tool_1b", "tool_1c"]);

    for tool_id in ["tool_1a", "tool_1b", "tool_1c"] {
        let outcome = handle_hook_event(
            &tool_payload("session-1", &first_transcript, tool_id),
            &dir,
            5,
            &no_db_env(),
        )
        .unwrap();
        assert!(outcome.output.is_none());
        assert_eq!(state(&dir, "session-1")["round"], 1);
    }

    let mut last = None;
    let mut last_transcript = None;
    for index in 2..=5 {
        let message_id = format!("msg_{index}");
        let tool_id = format!("tool_{index}");
        let next_transcript = transcript(&temp.0, &message_id, &[&tool_id]);
        last = Some(
            handle_hook_event(
                &tool_payload("session-1", &next_transcript, &tool_id),
                &dir,
                5,
                &no_db_env(),
            )
            .unwrap(),
        );
        last_transcript = Some(next_transcript);
    }
    let output = last.unwrap().output.unwrap();
    assert_eq!(output["hookSpecificOutput"]["hookEventName"], "PreToolUse");
    let context = output["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap();
    assert!(context.contains("已完成 5 轮思考"));
    assert!(context.contains("每条助手回复计 1 轮，无论是否调用工具"));
    assert!(context.contains("累计进展："));
    let saved = state(&dir, "session-1");
    assert_eq!(saved["version"], 2);
    assert_eq!(saved["round"], 5);
    assert_eq!(saved["lastRemindedRound"], 5);
    assert_eq!(saved["lastCountedMessageKey"], "zcode-db:msg_5");

    let last_transcript = last_transcript.unwrap();
    let duplicate = handle_hook_event(
        &tool_payload("session-1", &last_transcript, "tool_5"),
        &dir,
        5,
        &no_db_env(),
    )
    .unwrap();
    assert!(duplicate.output.is_none());
    assert_eq!(state(&dir, "session-1")["round"], 5);
}

#[test]
fn user_prompt_resets_only_its_session_and_post_falls_back_after_missing_pre() {
    let temp = TempDir::new("reset");
    let dir = temp.0.join("data");
    let transcript = transcript(&temp.0, "msg_a", &["tool_a"]);
    let payload = tool_payload("session-1", &transcript, "tool_a");
    handle_hook_event(&payload, &dir, 2, &no_db_env()).unwrap();
    handle_hook_event(
        &tool_payload("session-2", &transcript, "tool_a"),
        &dir,
        2,
        &no_db_env(),
    )
    .unwrap();
    handle_hook_event(
        &json!({"hook_event_name": "UserPromptSubmit", "session_id": "session-1", "prompt": "next"}),
        &dir,
        2,
        &no_db_env(),
    )
    .unwrap();
    assert_eq!(state(&dir, "session-1")["round"], 0);
    assert_eq!(state(&dir, "session-2")["round"], 1);

    let missing = temp.0.join("missing.jsonl");
    let early = handle_hook_event(
        &tool_payload("session-1", &missing, "tool_a"),
        &dir,
        2,
        &no_db_env(),
    )
    .unwrap();
    assert!(early.output.is_none());
    assert!(early.warning.unwrap().contains("could not resolve"));
    assert_eq!(state(&dir, "session-1")["round"], 0);
    let post = post_payload("session-1", &transcript, "tool_a");
    let outcome = handle_hook_event(&post, &dir, 2, &no_db_env()).unwrap();
    assert!(outcome.output.is_none());
    assert_eq!(state(&dir, "session-1")["round"], 1);
    assert_eq!(
        state(&dir, "session-1")["lastCountedMessageKey"],
        "zcode-db:msg_a"
    );
}

#[test]
fn stop_counts_a_final_text_only_reply_from_db_and_does_not_count_it_again() {
    let temp = TempDir::new("stop-final-text");
    let dir = temp.0.join("data");
    let db = temp.0.join("db.sqlite");
    create_database(&db);
    let connection = Connection::open(&db).unwrap();
    let empty = temp.0.join("empty.jsonl");
    fs::write(&empty, "").unwrap();
    let env = database_env(&db);

    for index in 1..=4 {
        let message_id = format!("msg_{index}");
        let call_id = format!("call_{index}");
        add_message(
            &connection,
            &message_id,
            "sess_stop",
            index,
            index,
            "assistant",
        );
        add_tool_part(&connection, &message_id, "sess_stop", &call_id);
        let outcome =
            handle_hook_event(&tool_payload("sess_stop", &empty, &call_id), &dir, 5, &env).unwrap();
        assert!(outcome.output.is_none());
        assert_eq!(state(&dir, "sess_stop")["round"], index);
    }

    // The fifth reply is only plain text: no tool hook can observe it.
    add_message(&connection, "msg_5", "sess_stop", 5, 5, "assistant");
    let first = handle_hook_event(&stop_payload("sess_stop"), &dir, 5, &env).unwrap();
    let output = first.output.unwrap();
    assert_eq!(output["decision"], "block");
    assert!(output["reason"]
        .as_str()
        .unwrap()
        .contains("已完成 5 轮思考"));
    let saved = state(&dir, "sess_stop");
    assert_eq!(saved["round"], 5);
    assert_eq!(saved["lastRemindedRound"], 5);
    assert_eq!(saved["lastCountedMessageKey"], "zcode-db:msg_5");

    let duplicate = handle_hook_event(&stop_payload("sess_stop"), &dir, 5, &env).unwrap();
    assert!(duplicate.output.is_none());
    assert_eq!(state(&dir, "sess_stop")["round"], 5);
}

#[test]
fn report_replies_count_once_and_reminders_return_at_five_and_ten() {
    let temp = TempDir::new("stop-cadence");
    let dir = temp.0.join("data");
    let db = temp.0.join("db.sqlite");
    create_database(&db);
    let connection = Connection::open(&db).unwrap();
    let env = database_env(&db);
    let mut blocked_at = Vec::new();
    for index in 1..=10 {
        let message_id = format!("msg_{index}");
        add_message(
            &connection,
            &message_id,
            "sess_cadence",
            index,
            index,
            "assistant",
        );
        let outcome = handle_hook_event(&stop_payload("sess_cadence"), &dir, 5, &env).unwrap();
        if let Some(output) = outcome.output {
            assert_eq!(output["decision"], "block");
            assert!(output["reason"]
                .as_str()
                .unwrap()
                .contains(&format!("{index} 轮思考")));
            blocked_at.push(index);
        }
        assert_eq!(state(&dir, "sess_cadence")["round"], index);
    }
    assert_eq!(blocked_at, vec![5, 10]);
    let saved = state(&dir, "sess_cadence");
    assert_eq!(saved["lastRemindedRound"], 10);
    assert_eq!(saved["lastCountedMessageKey"], "zcode-db:msg_10");
}

#[test]
fn interval_two_counts_the_report_reply_but_does_not_retrigger_on_it() {
    let temp = TempDir::new("stop-interval-two");
    let dir = temp.0.join("data");
    let db = temp.0.join("db.sqlite");
    create_database(&db);
    let connection = Connection::open(&db).unwrap();
    let env = database_env(&db);
    let mut blocked_at = Vec::new();
    for index in 1..=6 {
        let message_id = format!("msg_{index}");
        add_message(
            &connection,
            &message_id,
            "sess_two",
            index,
            index,
            "assistant",
        );
        let outcome = handle_hook_event(&stop_payload("sess_two"), &dir, 2, &env).unwrap();
        if outcome.output.is_some() {
            blocked_at.push(index);
        }
    }
    assert_eq!(blocked_at, vec![2, 4, 6]);
}

#[test]
fn invalid_interval_one_behaves_like_default_five() {
    let temp = TempDir::new("stop-invalid-one");
    let dir = temp.0.join("data");
    let db = temp.0.join("db.sqlite");
    create_database(&db);
    let connection = Connection::open(&db).unwrap();
    let env = database_env(&db);
    let mut blocked_at = Vec::new();
    for index in 1..=5 {
        let message_id = format!("msg_{index}");
        add_message(
            &connection,
            &message_id,
            "sess_one",
            index,
            index,
            "assistant",
        );
        let outcome = handle_hook_event(&stop_payload("sess_one"), &dir, 1, &env).unwrap();
        if outcome.output.is_some() {
            blocked_at.push(index);
        }
    }
    assert_eq!(blocked_at, vec![5]);
}

#[test]
fn pre_tool_and_stop_do_not_double_count_the_same_tool_reply() {
    let temp = TempDir::new("pre-stop-dedupe");
    let dir = temp.0.join("data");
    let db = temp.0.join("db.sqlite");
    create_database(&db);
    let connection = Connection::open(&db).unwrap();
    let empty = temp.0.join("empty.jsonl");
    fs::write(&empty, "").unwrap();
    let env = database_env(&db);
    add_message(&connection, "msg_tool", "sess_dedupe", 1, 1, "assistant");
    add_tool_part(&connection, "msg_tool", "sess_dedupe", "call_1");
    let first = handle_hook_event(
        &tool_payload("sess_dedupe", &empty, "call_1"),
        &dir,
        2,
        &env,
    )
    .unwrap();
    assert!(first.output.is_none());
    assert_eq!(state(&dir, "sess_dedupe")["round"], 1);

    // Stop sees the same persisted tool reply. It must not become round 2.
    let stop_same = handle_hook_event(&stop_payload("sess_dedupe"), &dir, 2, &env).unwrap();
    assert!(stop_same.output.is_none());
    assert_eq!(state(&dir, "sess_dedupe")["round"], 1);

    add_message(&connection, "msg_final", "sess_dedupe", 2, 2, "assistant");
    let stop_final = handle_hook_event(&stop_payload("sess_dedupe"), &dir, 2, &env).unwrap();
    let reason = stop_final.output.unwrap()["reason"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(reason.contains("已完成 2 轮思考"));
    assert_eq!(state(&dir, "sess_dedupe")["round"], 2);
}

#[test]
fn stop_still_reminds_for_existing_counts_when_no_database_is_available() {
    let temp = TempDir::new("stop-no-db");
    let dir = temp.0.join("data");
    for index in 1..=2 {
        let message_id = format!("msg_{index}");
        let tool_id = format!("tool_{index}");
        let current = transcript(&temp.0, &message_id, &[&tool_id]);
        let counted = handle_hook_event(
            &tool_payload("session-stop", &current, &tool_id),
            &dir,
            10,
            &no_db_env(),
        )
        .unwrap();
        assert!(counted.output.is_none());
    }
    let outcome = handle_hook_event(&stop_payload("session-stop"), &dir, 2, &no_db_env()).unwrap();
    let output = outcome.output.unwrap();
    assert_eq!(output["decision"], "block");
    assert!(output["reason"].as_str().unwrap().contains("已完成 2 轮"));
    assert_eq!(state(&dir, "session-stop")["lastRemindedRound"], 2);
    assert!(
        handle_hook_event(&stop_payload("session-stop"), &dir, 2, &no_db_env())
            .unwrap()
            .output
            .is_none()
    );
}

#[test]
fn empty_transcript_falls_back_to_zcode_sqlite_and_deduplicates_by_message_id() {
    let temp = TempDir::new("sqlite-fallback");
    let dir = temp.0.join("data");
    let db_path = temp.0.join("db.sqlite");
    let connection = Connection::open(&db_path).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL);
             CREATE TABLE part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, data TEXT NOT NULL);",
        )
        .unwrap();
    let insert_message =
        "INSERT INTO message(id, session_id, time_created) VALUES (?1, 'sess_db', ?2)";
    connection
        .execute(insert_message, params!["msg_parallel", 1])
        .unwrap();
    connection
        .execute(insert_message, params!["msg_next", 2])
        .unwrap();
    let insert_part = "INSERT INTO part(message_id, session_id, data) VALUES (?1, 'sess_db', ?2)";
    let part = json!({"type":"tool","callID":"call_a"}).to_string();
    connection
        .execute(insert_part, params!["msg_parallel", part])
        .unwrap();
    let part = json!({"type":"tool","callID":"call_b"}).to_string();
    connection
        .execute(insert_part, params!["msg_parallel", part])
        .unwrap();
    let part = json!({"type":"tool","callID":"call_next"}).to_string();
    connection
        .execute(insert_part, params!["msg_next", part])
        .unwrap();

    let empty = temp.0.join("empty.jsonl");
    fs::write(&empty, "").unwrap();
    let env = database_env(&db_path);
    for tool_id in ["call_a", "call_b"] {
        let outcome =
            handle_hook_event(&tool_payload("sess_db", &empty, tool_id), &dir, 2, &env).unwrap();
        assert!(outcome.output.is_none());
        assert_eq!(state(&dir, "sess_db")["round"], 1);
    }
    assert_eq!(
        state(&dir, "sess_db")["lastCountedMessageKey"],
        "zcode-db:msg_parallel"
    );
    let outcome =
        handle_hook_event(&tool_payload("sess_db", &empty, "call_next"), &dir, 2, &env).unwrap();
    let context = outcome.output.unwrap()["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(context.contains("已完成 2 轮思考"));
}

fn run_cli(args: &[&str], input: &str, data_dir: &Path) -> std::process::Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_reporter-hook"))
        .args(args)
        .env_clear()
        .env("ZCODE_PLUGIN_DATA", data_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn cli_writes_only_protocol_json_and_bad_input_is_fail_open() {
    let temp = TempDir::new("cli");
    let data_dir = temp.0.join("data");
    let first_transcript = transcript(&temp.0, "msg_cli_1", &["tool_cli_1"]);
    let first = tool_payload("session-cli", &first_transcript, "tool_cli_1").to_string();
    let no_reminder = run_cli(&["--interval", "2"], &first, &data_dir);
    assert_eq!(no_reminder.status.code(), Some(0));
    assert!(no_reminder.stdout.is_empty());
    assert!(no_reminder.stderr.is_empty());

    let second_transcript = transcript(&temp.0, "msg_cli_2", &["tool_cli_2"]);
    let second = tool_payload("session-cli", &second_transcript, "tool_cli_2").to_string();
    let result = run_cli(&["--interval", "2"], &second, &data_dir);
    assert_eq!(result.status.code(), Some(0));
    assert!(result.stderr.is_empty());
    let output: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(output["hookSpecificOutput"]["hookEventName"], "PreToolUse");
    assert!(output["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap()
        .contains("已完成 2 轮思考"));

    let malformed = run_cli(&[], "not valid JSON", &data_dir);
    assert_eq!(malformed.status.code(), Some(0));
    assert!(malformed.stdout.is_empty());
    assert!(String::from_utf8_lossy(&malformed.stderr).contains("not valid JSON"));

    let empty = run_cli(&[], "  \n", &data_dir);
    assert_eq!(empty.status.code(), Some(0));
    assert!(empty.stdout.is_empty());
    assert!(empty.stderr.is_empty());
}
