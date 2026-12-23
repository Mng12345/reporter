pub mod config;
pub mod handler;
pub mod state;
pub mod transcript;
pub mod zcode_db;

pub const DEFAULT_INTERVAL: u64 = 5;

pub fn is_reminder_due(round: u64, last_reminded_round: u64, interval: u64) -> bool {
    round > 0 && round.saturating_sub(last_reminded_round) >= interval.max(1)
}

pub fn build_reminder_text(round: u64) -> String {
    [
        format!("汇报提醒：自最近一条用户消息以来，已完成 {round} 轮含工具调用的回复。"),
        "请先回查用户原始要求和已核实的进展，然后在下一条回复开头写出三行检查点：".to_string(),
        "累计进展：已完成什么、依据是什么、还差什么".to_string(),
        "判断：对照用户要求，有无遗漏、偏差或未核实项".to_string(),
        "下一步：紧接着做什么、要验证什么".to_string(),
        "写完照常继续，不需要等待用户确认。".to_string(),
    ]
    .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reminder_text_is_the_six_line_reporter_contract() {
        assert_eq!(
            build_reminder_text(5),
            "汇报提醒：自最近一条用户消息以来，已完成 5 轮含工具调用的回复。\n\
             请先回查用户原始要求和已核实的进展，然后在下一条回复开头写出三行检查点：\n\
             累计进展：已完成什么、依据是什么、还差什么\n\
             判断：对照用户要求，有无遗漏、偏差或未核实项\n\
             下一步：紧接着做什么、要验证什么\n\
             写完照常继续，不需要等待用户确认。"
        );
    }
}
