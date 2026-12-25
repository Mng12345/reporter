pub mod config;
pub mod handler;
pub mod state;
pub mod transcript;
pub mod zcode_db;

pub const DEFAULT_INTERVAL: u64 = 5;
pub const MIN_INTERVAL: u64 = 2;

pub fn is_reminder_due(round: u64, last_reminded_round: u64, interval: u64) -> bool {
    let interval = if interval >= MIN_INTERVAL {
        interval
    } else {
        DEFAULT_INTERVAL
    };
    round > 0 && round.saturating_sub(last_reminded_round) >= interval
}

pub fn build_reminder_text(round: u64) -> String {
    [
        format!("汇报提醒：自最近一条用户消息以来，已完成 {round} 轮思考（每条助手回复计 1 轮，无论是否调用工具）。"),
        "请在下一条回复开头先写出三行检查点，再继续原来的任务：".to_string(),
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
            "汇报提醒：自最近一条用户消息以来，已完成 5 轮思考（每条助手回复计 1 轮，无论是否调用工具）。\n\
             请在下一条回复开头先写出三行检查点，再继续原来的任务：\n\
             累计进展：已完成什么、依据是什么、还差什么\n\
             判断：对照用户要求，有无遗漏、偏差或未核实项\n\
             下一步：紧接着做什么、要验证什么\n\
             写完照常继续，不需要等待用户确认。"
        );
    }

    #[test]
    fn invalid_intervals_fall_back_to_five() {
        assert!(!is_reminder_due(4, 0, 1));
        assert!(is_reminder_due(5, 0, 1));
        assert!(!is_reminder_due(1, 0, 0));
        assert!(is_reminder_due(2, 0, 2));
        assert!(!is_reminder_due(6, 5, 2));
        assert!(is_reminder_due(7, 5, 2));
    }
}
