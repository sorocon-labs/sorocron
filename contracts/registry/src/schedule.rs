//! Pure schedule and fee arithmetic. No storage, no host calls beyond
//! plain integers, so every function here is easy to fuzz (see
//! `proptests.rs`). All time values are unix seconds in UTC.

use crate::types::{JobSpec, JobState, Schedule};

pub const DAY: u64 = 86_400;
pub const WEEK: u64 = 7 * DAY;

/// 1970-01-01 was a Thursday; Monday 1970-01-05 is 4 days in.
const FIRST_MONDAY_OFFSET_DAYS: u64 = 4;

/// Whether a calendar schedule's fields are in range. `Interval` is always valid.
pub fn schedule_is_valid(schedule: &Schedule) -> bool {
    match *schedule {
        Schedule::Interval => true,
        Schedule::Daily(hour, minute) => hour < 24 && minute < 60,
        Schedule::Weekly(weekday, hour, minute) => weekday < 7 && hour < 24 && minute < 60,
        Schedule::Monthly(day, hour, minute) => (1..=31).contains(&day) && hour < 24 && minute < 60,
    }
}

/// Seconds between runs of a calendar schedule: a day or a week. For
/// `Monthly` this is the shortest possible month (28 days), since the period
/// varies; `next_monthly_run_after` computes the real next run. `None` for
/// `Interval`, whose period is the job's own `interval`.
pub fn calendar_period(schedule: &Schedule) -> Option<u64> {
    match schedule {
        Schedule::Interval => None,
        Schedule::Daily(..) => Some(DAY),
        Schedule::Weekly(..) => Some(WEEK),
        Schedule::Monthly(..) => Some(28 * DAY),
    }
}

/// Next monthly run strictly after both `scheduled` and `now`, so a job that
/// is months late skips the missed runs. Saturates at `u64::MAX`.
pub fn next_monthly_run_after(day: u32, hour: u32, minute: u32, scheduled: u64, now: u64) -> u64 {
    first_monthly_run(day, hour, minute, scheduled.max(now).saturating_add(1))
}

/// Position of the calendar's time within its period, in seconds from the
/// start of a period (midnight UTC for daily, Thursday midnight for weekly,
/// because periods are counted from the unix epoch).
fn calendar_offset(schedule: &Schedule) -> u64 {
    match *schedule {
        Schedule::Interval => 0,
        Schedule::Daily(hour, minute) => hour as u64 * 3_600 + minute as u64 * 60,
        Schedule::Weekly(weekday, hour, minute) => {
            ((weekday as u64 + FIRST_MONDAY_OFFSET_DAYS) % 7) * DAY
                + hour as u64 * 3_600
                + minute as u64 * 60
        }
        // Unused: `first_calendar_run` handles Monthly separately.
        Schedule::Monthly(..) => 0,
    }
}

/// Days from 0000-03-01 to 1970-01-01. Counting years from March puts the
/// leap day last, so month lengths follow one formula.
const EPOCH_DAY: u64 = 719_468;

/// Days from 0000-03-01 to the first of `month`, counted in months since then.
fn month_start(month: u64) -> u64 {
    let year = month / 12;
    365 * year + year / 4 - year / 100 + year / 400 + (153 * (month % 12) + 2) / 5
}

/// First time at or after `from` on `day` (the month's last day when it's
/// shorter) at `hour:minute` UTC. Saturates at `u64::MAX`.
fn first_monthly_run(day: u32, hour: u32, minute: u32, from: u64) -> u64 {
    let time = hour as u64 * 3_600 + minute as u64 * 60;
    // 4,800 months take 146,097 days. The estimate is at most one month off,
    // so start one month before it and walk forward.
    let mut month = (from / DAY + EPOCH_DAY) * 4_800 / 146_097 - 1;
    loop {
        let start = month_start(month);
        month += 1;
        let last = month_start(month) - 1;
        // `None` for a month before 1970.
        if let Some(days) = (start + day as u64 - 1).min(last).checked_sub(EPOCH_DAY) {
            let run = days.saturating_mul(DAY).saturating_add(time);
            if run >= from {
                return run;
            }
        }
    }
}

/// The first time at or after `from` that matches a calendar schedule.
/// For `Interval` this is simply `from`.
pub fn first_calendar_run(schedule: &Schedule, from: u64) -> u64 {
    if let Schedule::Monthly(day, hour, minute) = *schedule {
        return first_monthly_run(day, hour, minute, from);
    }
    let Some(period) = calendar_period(schedule) else {
        return from;
    };
    let offset = calendar_offset(schedule);
    let into_period = from % period;
    let period_start = from - into_period;
    if into_period <= offset {
        period_start.saturating_add(offset)
    } else {
        period_start.saturating_add(period).saturating_add(offset)
    }
}

/// Next run after one at `scheduled` executes at `now`. Stays on the
/// original grid (`scheduled + k * interval`), so calendar jobs never drift
/// and missed runs are skipped instead of firing back-to-back: the result is
/// always after `now`. Saturates at `u64::MAX` instead of wrapping.
pub fn next_run_after(scheduled: u64, interval: u64, now: u64) -> u64 {
    if interval == 0 {
        return scheduled.max(now);
    }
    let elapsed = now.saturating_sub(scheduled);
    let steps = elapsed / interval + 1;
    match steps.checked_mul(interval) {
        Some(delta) => scheduled.saturating_add(delta),
        None => u64::MAX,
    }
}

/// Fee for a run executed at `now`. Flat when `max_fee_per_run` is `0`;
/// otherwise rises linearly from `fee_per_run` when the run is due to
/// `max_fee_per_run` once it is a full interval late. Never more than the
/// job's balance, which `ensure_due` guarantees covers `fee_per_run`.
pub fn ramped_fee(spec: &JobSpec, state: &JobState, now: u64) -> i128 {
    let base = spec.fee_per_run;
    let fee = if spec.max_fee_per_run <= base || spec.interval == 0 {
        base
    } else {
        let late = now.saturating_sub(state.next_run);
        let span = spec.max_fee_per_run - base;
        if late >= spec.interval {
            spec.max_fee_per_run
        } else {
            // late < interval, so this never exceeds span.
            let extra = span
                .checked_mul(late as i128)
                .map(|v| v / spec.interval as i128)
                .unwrap_or(span);
            base + extra
        }
    };
    fee.min(state.balance)
}

/// Splits `amount` into `(rest, share)` where `share = amount * bps / 10_000`
/// rounded down. Computed without overflow for any non-negative `amount`.
pub fn split_fee(amount: i128, bps: u32) -> (i128, i128) {
    if amount <= 0 || bps == 0 {
        return (amount, 0);
    }
    let bps = bps as i128;
    let share = (amount / 10_000) * bps + (amount % 10_000) * bps / 10_000;
    (amount - share, share)
}

/// Adds `sample` to a moving average kept scaled by 8 (as TCP smooths
/// round-trip times): each sample counts for 1/8, and `scaled / 8` settles
/// exactly on a repeated sample instead of drifting with integer rounding.
pub fn smooth(scaled: u64, sample: u64) -> u64 {
    (scaled - scaled / 8).saturating_add(sample)
}

/// When stake becomes withdrawable for a keeper that starts unbonding at
/// `now`. With epochs, the unbonding period starts at the end of the current
/// epoch, so every keeper that unbonds within one epoch is released together.
pub fn unbonding_release(now: u64, period: u64, epoch: u64) -> u64 {
    let start = match now.checked_div(epoch) {
        None => now,
        Some(epochs) => epochs.saturating_add(1).saturating_mul(epoch),
    };
    start.saturating_add(period)
}
