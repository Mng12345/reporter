use reporter_reminder_zcode::config::{resolve_data_dir, resolve_interval};
use reporter_reminder_zcode::handler::handle_hook_event;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{self, Read, Write};

fn main() {
    if let Err(error) = run() {
        eprintln!("[reporter-reminder] {error}");
    }
}

fn run() -> Result<(), String> {
    let mut raw = String::new();
    io::stdin()
        .read_to_string(&mut raw)
        .map_err(|error| format!("could not read hook stdin: {error}"))?;
    if raw.trim().is_empty() {
        return Ok(());
    }
    let payload: Value =
        serde_json::from_str(&raw).map_err(|_| "hook stdin was not valid JSON".to_string())?;
    let env: HashMap<String, String> = std::env::vars().collect();
    let data_dir = resolve_data_dir(&env);
    let args: Vec<String> = std::env::args().skip(1).collect();
    let interval = resolve_interval(&args, &env, &data_dir);
    let outcome = handle_hook_event(&payload, &data_dir, interval, &env)?;
    if let Some(warning) = outcome.warning {
        eprintln!("[reporter-reminder] {warning}");
    }
    if let Some(output) = outcome.output {
        let text = serde_json::to_string(&output).map_err(|error| error.to_string())?;
        let mut stdout = io::stdout().lock();
        writeln!(stdout, "{text}").map_err(|error| error.to_string())?;
        stdout.flush().map_err(|error| error.to_string())?;
    }
    Ok(())
}
