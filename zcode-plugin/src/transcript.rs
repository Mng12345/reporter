use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

const TOOL_BLOCK_TYPES: [&str; 6] = [
    "tool_use",
    "tool-use",
    "tooluse",
    "tool_call",
    "tool-call",
    "toolcall",
];

fn tool_use_id_of_block(block: &Value) -> Option<&str> {
    let object = block.as_object()?;
    let block_type = object.get("type")?.as_str()?.to_lowercase();
    if !TOOL_BLOCK_TYPES.contains(&block_type.as_str()) {
        return None;
    }
    for key in [
        "id",
        "tool_use_id",
        "toolUseId",
        "toolCallId",
        "tool_call_id",
    ] {
        if let Some(value) = object.get(key) {
            if value.is_null() {
                continue;
            }
            return value.as_str().filter(|text| !text.is_empty());
        }
    }
    None
}

fn non_empty_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .as_object()?
        .get(key)?
        .as_str()
        .filter(|text| !text.is_empty())
}

fn key_for_message(message: &Value, entry: &Value) -> Option<String> {
    for key in ["id", "messageId", "uuid"] {
        if let Some(value) = non_empty_str(message, key) {
            return Some(format!("id:{value}"));
        }
    }
    for key in ["uuid", "messageId", "id"] {
        if let Some(value) = non_empty_str(entry, key) {
            return Some(format!("entry:{value}"));
        }
    }
    let mut tool_ids: Vec<&str> = message
        .get("content")?
        .as_array()?
        .iter()
        .filter_map(tool_use_id_of_block)
        .collect();
    if tool_ids.is_empty() {
        return None;
    }
    tool_ids.sort_unstable();
    let mut hasher = Sha256::new();
    hasher.update(tool_ids.join("|").as_bytes());
    let digest = hex::encode(hasher.finalize());
    Some(format!("content:{}", &digest[..24.min(digest.len())]))
}

fn visit(value: &Value, entry: &Value, tool_use_id: &str, depth: usize, keys: &mut Vec<String>) {
    if depth > 12 {
        return;
    }
    match value {
        Value::Array(items) => {
            for child in items {
                visit(child, entry, tool_use_id, depth + 1, keys);
            }
        }
        Value::Object(object) => {
            if let Some(content) = object.get("content").and_then(Value::as_array) {
                if content
                    .iter()
                    .any(|block| tool_use_id_of_block(block) == Some(tool_use_id))
                {
                    if let Some(key) = key_for_message(value, entry) {
                        keys.push(key);
                    }
                    return;
                }
            }
            for child in object.values() {
                visit(child, entry, tool_use_id, depth + 1, keys);
            }
        }
        _ => {}
    }
}

pub fn find_tool_message_key_in_entries(entries: &[Value], tool_use_id: &str) -> Option<String> {
    if tool_use_id.is_empty() {
        return None;
    }
    let mut keys = Vec::new();
    for entry in entries {
        visit(entry, entry, tool_use_id, 0, &mut keys);
    }
    keys.pop()
}

/// Read the temporary JSONL transcript and identify the message containing the
/// given tool call. Returns None when unavailable or not identifiable.
pub fn find_tool_message_key(transcript_path: &Path, tool_use_id: &str) -> Option<String> {
    if tool_use_id.is_empty() {
        return None;
    }
    let raw = fs::read_to_string(transcript_path).ok()?;
    let entries: Vec<Value> = raw
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
        .collect();
    find_tool_message_key_in_entries(&entries, tool_use_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn supports_message_ids_entry_uuids_and_computed_content_keys() {
        let entries = vec![
            json!({"type":"user","uuid":"user-entry","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"result-id"}]}}),
            json!({"type":"assistant","message":{"id":"msg-id","role":"assistant","content":[{"type":"tool_use","id":"with-id"}]}}),
            json!({"type":"assistant","uuid":"entry-uuid","message":{"role":"assistant","content":[{"type":"tool-call","toolCallId":"with-uuid"}]}}),
            json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"toolUse","id":"with-hash"}]}}),
        ];
        assert_eq!(
            find_tool_message_key_in_entries(&entries, "with-id").as_deref(),
            Some("id:msg-id")
        );
        assert_eq!(
            find_tool_message_key_in_entries(&entries, "with-uuid").as_deref(),
            Some("entry:entry-uuid")
        );
        assert!(find_tool_message_key_in_entries(&entries, "with-hash")
            .unwrap()
            .starts_with("content:"));
        assert_eq!(
            find_tool_message_key_in_entries(&entries, "result-id"),
            None
        );
        assert_eq!(find_tool_message_key_in_entries(&entries, "unknown"), None);
    }

    #[test]
    fn ignores_blank_or_invalid_json_lines() {
        let dir = std::env::temp_dir().join(format!(
            "zcode-report-transcript-test-{}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("transcript.jsonl");
        fs::write(
            &path,
            "not json\n\n{\"message\":{\"id\":\"m1\",\"content\":[{\"type\":\"tool_use\",\"id\":\"t1\"}]}}\n",
        )
        .unwrap();
        assert_eq!(find_tool_message_key(&path, "t1").as_deref(), Some("id:m1"));
        let _ = fs::remove_dir_all(&dir);
    }
}
