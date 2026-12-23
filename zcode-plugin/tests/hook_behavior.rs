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

fn state(root: &Path, session: &str) -> Value {
    serde_json::from_str(&fs::read_to_string(state_file_path(root, session)).unwrap()).unwrap()
}

fn no_db_env() -> HashMap<String, String> {
    HashMap::new()
}

#[test]
fn fifth_tool_round_reminds_and_parallel_tools_in_one_message_count_once() {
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
    assert!(context.contains("已完成 5 轮"));
    assert!(context.contains("累计进展："));
    let saved = state(&dir, "session-1");
    assert_eq!(saved["round"], 5);
    assert_eq!(saved["lastRemindedRound"], 5);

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
    let post = json!({
        "hook_event_name": "PostToolUse",
        "session_id": "session-1",
        "transcript_path": transcript,
        "tool_use_id": "tool_a"
    });
    let outcome = handle_hook_event(&post, &dir, 2, &no_db_env()).unwrap();
    assert!(outcome.output.is_none());
    assert_eq!(state(&dir, "session-1")["round"], 1);
}

#[test]
fn stop_can_remind_for_a_changed_interval_without_repeating() {
    let temp = TempDir::new("stop");
    let dir = temp.0.join("data");
    let transcript = transcript(&temp.0, "msg_1", &["tool_1"]);
    handle_hook_event(
        &tool_payload("session-stop", &transcript, "tool_1"),
        &dir,
        10,
        &no_db_env(),
    )
    .unwrap();
    let stop = json!({"hook_event_name": "Stop", "session_id": "session-stop"});
    let outcome = handle_hook_event(&stop, &dir, 1, &no_db_env()).unwrap();
    let output = outcome.output.unwrap();
    assert_eq!(output["decision"], "block");
    assert!(output["reason"].as_str().unwrap().contains("已完成 1 轮"));
    assert_eq!(state(&dir, "session-stop")["lastRemindedRound"], 1);
    assert!(handle_hook_event(&stop, &dir, 1, &no_db_env())
        .unwrap()
        .output
        .is_none());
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
    let env = HashMap::from([(
        "ZCODE_REPORTER_DB_PATH".to_string(),
        db_path.to_string_lossy().to_string(),
    )]);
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
    assert!(context.contains("已完成 2 轮"));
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
    let transcript = transcript(&temp.0, "msg_cli", &["tool_cli"]);
    let payload = tool_payload("session-cli", &transcript, "tool_cli").to_string();
    let result = run_cli(&["--interval", "1"], &payload, &data_dir);
    assert_eq!(result.status.code(), Some(0));
    assert!(result.stderr.is_empty());
    let output: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(output["hookSpecificOutput"]["hookEventName"], "PreToolUse");
    assert!(output["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap()
        .contains("已完成 1 轮"));

    let malformed = run_cli(&[], "not valid json", &data_dir);
    assert_eq!(malformed.status.code(), Some(0));
    assert!(malformed.stdout.is_empty());
    assert!(String::from_utf8_lossy(&malformed.stderr).contains("not valid JSON"));

    let empty = run_cli(&[], "  \n", &data_dir);
    assert_eq!(empty.status.code(), Some(0));
    assert!(empty.stdout.is_empty());
    assert!(empty.stderr.is_empty());
}
