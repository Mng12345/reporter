use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::Path;

use crate::state::{with_reporter_state, ReporterState};
use crate::transcript::find_tool_message_key;
use crate::zcode_db::{
    find_latest_assistant_message_id, find_message_id_by_tool_call, resolve_zcode_database_path,
};
use crate::{build_reminder_text, is_reminder_due};

const DB_KEY_PREFIX: &str = "zcode-db:";
const TOOL_EVENTS: [&str; 3] = ["PreToolUse", "PostToolUse", "PostToolUseFailure"];

#[derive(Debug, Default)]
pub struct Outcome {
    pub output: Option<Value>,
    pub warning: Option<String>,
}

struct HookInput<'a> {
    event: Option<&'a str>,
    session_id: Option<&'a str>,
    transcript_path: Option<&'a str>,
    tool_use_id: Option<&'a str>,
}

fn non_empty_string<'a>(object: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|key| object.get(*key)?.as_str().filter(|value| !value.is_empty()))
}

fn normalize_hook_input(payload: &Value) -> HookInput<'_> {
    let Some(object) = payload.as_object() else {
        return HookInput {
            event: None,
            session_id: None,
            transcript_path: None,
            tool_use_id: None,
        };
    };
    HookInput {
        event: non_empty_string(object, &["hook_event_name", "hookEventName"]),
        session_id: non_empty_string(object, &["session_id", "sessionId"]),
        transcript_path: non_empty_string(object, &["transcript_path", "transcriptPath"]),
        tool_use_id: non_empty_string(object, &["tool_use_id", "toolUseId", "toolCallId"]),
    }
}

fn database_message_key(message_id: &str) -> String {
    format!("{DB_KEY_PREFIX}{message_id}")
}

/// Prefer the database id so the same reply has one identity at tool hooks and Stop.
fn normalized_transcript_key(key: String) -> String {
    match key.strip_prefix("id:") {
        Some(message_id) => database_message_key(message_id),
        None => key,
    }
}

fn resolve_tool_message_key(
    transcript_path: &Path,
    db_path: Option<&Path>,
    session_id: &str,
    tool_use_id: &str,
) -> Option<String> {
    if let Some(database_path) = db_path {
        if let Some(message_id) =
            find_message_id_by_tool_call(database_path, session_id, tool_use_id, 80)
        {
            return Some(database_message_key(&message_id));
        }
    }
    find_tool_message_key(transcript_path, tool_use_id).map(normalized_transcript_key)
}

/// Count a newly handled assistant message. Repeated hooks for that same message
/// keep both the round and the reminder state unchanged.
fn count_message_once(state: &mut ReporterState, message_key: &str) {
    if let Some(last) = state.last_counted_message_key.as_deref() {
        if last == message_key {
            return;
        }
        // A readable transcript may have produced "id:..." before a database key
        // was available. Treat both as the same message and upgrade the stored id.
        let same_last_id = last
            .strip_prefix("zcode-db:")
            .or_else(|| last.strip_prefix("id:"));
        let same_new_id = message_key
            .strip_prefix("zcode-db:")
            .or_else(|| message_key.strip_prefix("id:"));
        if same_last_id.is_some() && same_last_id == same_new_id {
            state.last_counted_message_key = Some(message_key.to_string());
            return;
        }
    }
    state.round = state.round.saturating_add(1);
    state.last_counted_message_key = Some(message_key.to_string());
}

fn tool_reminder_output(event: &str, round: u64) -> Value {
    json!({
        "hookSpecificOutput": {
            "hookEventName": event,
            "additionalContext": build_reminder_text(round)
        }
    })
}

fn stop_reminder_output(round: u64) -> Value {
    json!({
        "decision": "block",
        "reason": build_reminder_text(round)
    })
}

pub fn handle_hook_event(
    payload: &Value,
    data_dir: &Path,
    interval: u64,
    env: &HashMap<String, String>,
) -> Result<Outcome, String> {
    let input = normalize_hook_input(payload);
    let (Some(event), Some(session_id)) = (input.event, input.session_id) else {
        return Ok(Outcome::default());
    };

    if event == "UserPromptSubmit" {
        let outcome = with_reporter_state(data_dir, session_id, |mut state| {
            state.round = 0;
            state.last_reminded_round = 0;
            state.last_counted_message_key = None;
            (state, None, None)
        })?;
        return Ok(Outcome {
            output: None,
            warning: outcome.warning,
        });
    }

    let db_path = resolve_zcode_database_path(data_dir, env);

    if TOOL_EVENTS.contains(&event) {
        let (Some(tool_use_id), Some(transcript_path)) = (input.tool_use_id, input.transcript_path)
        else {
            return Ok(Outcome {
                output: None,
                warning: Some("tool hook input has no transcript_path or tool_use_id".to_string()),
            });
        };
        let outcome = with_reporter_state(data_dir, session_id, |mut state| {
            let Some(message_key) = resolve_tool_message_key(
                Path::new(transcript_path),
                db_path.as_deref(),
                session_id,
                tool_use_id,
            ) else {
                return (
                    state,
                    None,
                    Some("could not resolve the assistant message for this tool call from the ZCode database or transcript".to_string()),
                );
            };
            count_message_once(&mut state, &message_key);
            if !is_reminder_due(state.round, state.last_reminded_round, interval) {
                return (state, None, None);
            }
            let round = state.round;
            state.last_reminded_round = round;
            (state, Some(tool_reminder_output(event, round)), None)
        })?;
        return Ok(Outcome {
            output: outcome.output,
            warning: outcome.warning,
        });
    }

    if event == "Stop" {
        let outcome = with_reporter_state(data_dir, session_id, |mut state| {
            // A final text-only reply reaches no tool hook. Count the persisted
            // assistant message here before deciding whether a report is due.
            if let Some(database_path) = db_path.as_deref() {
                if let Some(message_id) =
                    find_latest_assistant_message_id(database_path, session_id)
                {
                    count_message_once(&mut state, &database_message_key(&message_id));
                }
            }
            if !is_reminder_due(state.round, state.last_reminded_round, interval) {
                return (state, None, None);
            }
            let round = state.round;
            state.last_reminded_round = round;
            (state, Some(stop_reminder_output(round)), None)
        })?;
        return Ok(Outcome {
            output: outcome.output,
            warning: outcome.warning,
        });
    }

    Ok(Outcome::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transcript_ids_normalize_but_distinct_fallback_keys_do_not_collide() {
        let mut state = ReporterState::default();
        count_message_once(&mut state, "entry:first");
        count_message_once(&mut state, "entry:second");
        assert_eq!(state.round, 2);
        count_message_once(&mut state, "entry:second");
        assert_eq!(state.round, 2);

        count_message_once(&mut state, "content:aaa");
        count_message_once(&mut state, "content:bbb");
        assert_eq!(state.round, 4);

        count_message_once(&mut state, "id:msg_same");
        assert_eq!(state.round, 5);
        count_message_once(&mut state, "zcode-db:msg_same");
        assert_eq!(state.round, 5);
        assert_eq!(
            state.last_counted_message_key.as_deref(),
            Some("zcode-db:msg_same")
        );
        count_message_once(&mut state, "zcode-db:msg_next");
        assert_eq!(state.round, 6);
    }
}
