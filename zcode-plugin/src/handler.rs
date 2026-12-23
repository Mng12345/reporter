use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::Path;

use crate::state::with_reporter_state;
use crate::transcript::find_tool_message_key;
use crate::zcode_db::{find_message_id_by_tool_call, resolve_zcode_database_path};
use crate::{build_reminder_text, is_reminder_due};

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

    if TOOL_EVENTS.contains(&event) {
        let (Some(tool_use_id), Some(transcript_path)) = (input.tool_use_id, input.transcript_path)
        else {
            return Ok(Outcome {
                output: None,
                warning: Some("tool hook input has no transcript_path or tool_use_id".to_string()),
            });
        };
        let outcome = with_reporter_state(data_dir, session_id, |mut state| {
            let mut message_key = find_tool_message_key(Path::new(transcript_path), tool_use_id);
            if message_key.is_none() {
                if let Some(database_path) = resolve_zcode_database_path(data_dir, env) {
                    if let Some(message_id) =
                        find_message_id_by_tool_call(&database_path, session_id, tool_use_id, 80)
                    {
                        message_key = Some(format!("zcode-db:{message_id}"));
                    }
                }
            }
            let Some(message_key) = message_key else {
                return (
                    state,
                    None,
                    Some("could not resolve the assistant message for this tool call from transcript or the ZCode database".to_string()),
                );
            };
            if state.last_counted_message_key.as_deref() != Some(message_key.as_str()) {
                state.round = state.round.saturating_add(1);
                state.last_counted_message_key = Some(message_key);
            }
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
