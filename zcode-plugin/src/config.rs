use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::DEFAULT_INTERVAL;

pub fn parse_interval_str(value: &str) -> Option<u64> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let number: f64 = trimmed.parse().ok()?;
    if !number.is_finite()
        || number < crate::MIN_INTERVAL as f64
        || number.fract() != 0.0
        || number > u64::MAX as f64
    {
        return None;
    }
    Some(number as u64)
}

pub fn parse_interval_value(value: &Value) -> Option<u64> {
    match value {
        Value::String(text) => parse_interval_str(text),
        Value::Number(number) => {
            if let Some(integer) = number.as_u64() {
                return (integer >= crate::MIN_INTERVAL).then_some(integer);
            }
            let float = number.as_f64()?;
            if float.is_finite()
                && float >= crate::MIN_INTERVAL as f64
                && float.fract() == 0.0
                && float <= u64::MAX as f64
            {
                Some(float as u64)
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn resolve_data_dir(env: &HashMap<String, String>) -> PathBuf {
    if let Some(value) = env
        .get("ZCODE_PLUGIN_DATA")
        .filter(|value| !value.is_empty())
    {
        return PathBuf::from(value);
    }
    if let Some(value) = env
        .get("CLAUDE_PLUGIN_DATA")
        .filter(|value| !value.is_empty())
    {
        return PathBuf::from(value);
    }
    std::env::temp_dir().join("zcode-reporter-reminder-data")
}

/// Priority: --interval argument, ZCode-injected option env vars, explicit
/// REPORTER_REMINDER_INTERVAL, then an optional settings.json in the plugin
/// data directory. Invalid/unsubstituted values are ignored.
pub fn resolve_interval(args: &[String], env: &HashMap<String, String>, data_dir: &Path) -> u64 {
    let mut arg_value: Option<&str> = None;
    for pair in args.windows(2) {
        if pair[0] == "--interval" {
            arg_value = Some(&pair[1]);
        }
    }
    let candidates = [
        arg_value,
        env.get("CLAUDE_PLUGIN_OPTION_INTERVAL").map(String::as_str),
        env.get("ZCODE_PLUGIN_OPTION_INTERVAL").map(String::as_str),
        env.get("REPORTER_REMINDER_INTERVAL").map(String::as_str),
    ];
    for candidate in candidates.into_iter().flatten() {
        if let Some(value) = parse_interval_str(candidate) {
            return value;
        }
    }
    if let Ok(text) = fs::read_to_string(data_dir.join("settings.json")) {
        if let Ok(settings) = serde_json::from_str::<Value>(&text) {
            if let Some(value) = settings.get("interval").and_then(parse_interval_value) {
                return value;
            }
        }
    }
    DEFAULT_INTERVAL
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT_ID: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "zcode-reporter-config-test-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn interval_values_and_priority_work() {
        assert_eq!(parse_interval_str("${user_config.interval}"), None);
        assert_eq!(parse_interval_str("3"), Some(3));
        assert_eq!(parse_interval_str("2"), Some(2));
        assert_eq!(parse_interval_str("1"), None);
        assert_eq!(parse_interval_str("0"), None);
        assert_eq!(parse_interval_str("1.5"), None);
        assert_eq!(parse_interval_value(&json!(0)), None);
        assert_eq!(parse_interval_value(&json!(1)), None);
        assert_eq!(parse_interval_value(&json!(2)), Some(2));
        assert_eq!(parse_interval_value(&json!(true)), None);
        assert_eq!(parse_interval_value(&json!("4")), Some(4));

        let dir = temp_dir("priority");
        let env = HashMap::from([("CLAUDE_PLUGIN_OPTION_INTERVAL".to_string(), "8".to_string())]);
        assert_eq!(
            resolve_interval(&["--interval".into(), "7".into()], &env, &dir),
            7
        );
        assert_eq!(
            resolve_interval(
                &["--interval".into(), "${user_config.interval}".into()],
                &env,
                &dir
            ),
            8
        );
        assert_eq!(
            resolve_interval(
                &[],
                &HashMap::from([("REPORTER_REMINDER_INTERVAL".to_string(), "6".to_string())]),
                &dir
            ),
            6
        );
        fs::write(dir.join("settings.json"), r#"{ "interval": 4 }"#).unwrap();
        assert_eq!(resolve_interval(&[], &HashMap::new(), &dir), 4);
        fs::write(dir.join("settings.json"), r#"{ "interval": 1 }"#).unwrap();
        assert_eq!(resolve_interval(&[], &HashMap::new(), &dir), 5);
        assert_eq!(
            resolve_interval(&[], &HashMap::new(), Path::new("missing-dir")),
            5
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn data_dir_prefers_zcode_then_claude_then_temp() {
        let zcode = HashMap::from([
            ("ZCODE_PLUGIN_DATA".to_string(), "z".to_string()),
            ("CLAUDE_PLUGIN_DATA".to_string(), "c".to_string()),
        ]);
        assert_eq!(resolve_data_dir(&zcode), PathBuf::from("z"));
        let claude = HashMap::from([("CLAUDE_PLUGIN_DATA".to_string(), "c".to_string())]);
        assert_eq!(resolve_data_dir(&claude), PathBuf::from("c"));
        assert!(resolve_data_dir(&HashMap::new()).ends_with("zcode-reporter-reminder-data"));
    }
}
