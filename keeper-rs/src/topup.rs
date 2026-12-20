//! Stake top-ups (`TOPUP_STAKE_TO_XLM`), as in the TypeScript keeper's
//! `topup.ts`. A keeper below the registry minimum (for example after the
//! admin raises it) can't execute anything, so before each tick the keeper
//! stakes back up to the target whenever it holds less.

/// Stroops in one XLM.
pub const STROOPS_PER_XLM: i128 = 10_000_000;

/// The parts of the registry's `get_keeper` a top-up needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeeperStake {
    /// Staked amount, in stroops.
    pub stake: i128,
    /// Set while the keeper is unbonding.
    pub unbonding_at: Option<u64>,
}

/// What to do to hold the target stake.
#[derive(Debug, PartialEq, Eq)]
pub enum TopUp {
    /// The keeper already holds the target or more.
    Nothing,
    /// Stake this many more stroops.
    Stake(i128),
    /// The keeper is unbonding, and the registry rejects new stake.
    Unbonding,
}

/// What to stake so the keeper holds at least `target` stroops. A keeper
/// that has never staked starts from zero: its first stake registers it.
pub fn plan_top_up(keeper: Option<&KeeperStake>, target: i128) -> TopUp {
    if keeper.is_some_and(|k| k.unbonding_at.is_some()) {
        return TopUp::Unbonding;
    }
    let stake = keeper.map_or(0, |k| k.stake);
    if stake >= target {
        TopUp::Nothing
    } else {
        TopUp::Stake(target - stake)
    }
}

/// Stroops as XLM for logs: `600000000` is `60`, `125000000` is `12.5`.
pub fn format_xlm(stroops: i128) -> String {
    let sign = if stroops < 0 { "-" } else { "" };
    let abs = stroops.unsigned_abs();
    let per = STROOPS_PER_XLM as u128;
    let (whole, fraction) = (abs / per, abs % per);
    if fraction == 0 {
        format!("{sign}{whole}")
    } else {
        let digits = format!("{fraction:07}");
        format!("{sign}{whole}.{}", digits.trim_end_matches('0'))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const XLM: i128 = STROOPS_PER_XLM;

    fn keeper(stake: i128) -> KeeperStake {
        KeeperStake {
            stake,
            unbonding_at: None,
        }
    }

    #[test]
    fn stakes_the_shortfall_below_the_target() {
        assert_eq!(
            plan_top_up(Some(&keeper(40 * XLM)), 100 * XLM),
            TopUp::Stake(60 * XLM)
        );
        // One stroop short still tops up.
        assert_eq!(
            plan_top_up(Some(&keeper(100 * XLM - 1)), 100 * XLM),
            TopUp::Stake(1)
        );
    }

    #[test]
    fn does_nothing_at_or_above_the_target() {
        assert_eq!(
            plan_top_up(Some(&keeper(100 * XLM)), 100 * XLM),
            TopUp::Nothing
        );
        assert_eq!(
            plan_top_up(Some(&keeper(250 * XLM)), 100 * XLM),
            TopUp::Nothing
        );
    }

    #[test]
    fn a_new_keeper_stakes_the_whole_target() {
        assert_eq!(plan_top_up(None, 100 * XLM), TopUp::Stake(100 * XLM));
    }

    #[test]
    fn never_stakes_while_unbonding() {
        let unbonding = KeeperStake {
            stake: 10 * XLM,
            unbonding_at: Some(1_800_000_000),
        };
        assert_eq!(plan_top_up(Some(&unbonding), 100 * XLM), TopUp::Unbonding);
    }

    #[test]
    fn formats_xlm() {
        assert_eq!(format_xlm(60 * XLM), "60");
        assert_eq!(format_xlm(125_000_000), "12.5");
        assert_eq!(format_xlm(1), "0.0000001");
        assert_eq!(format_xlm(0), "0");
        assert_eq!(format_xlm(-5 * XLM / 2), "-2.5");
    }
}
