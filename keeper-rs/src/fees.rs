//! Inclusion fee bidding, as in the TypeScript keeper (`keeper-bot/src/fees.ts`).
//!
//! Soroban transactions pay a resource fee (set by simulation) plus an
//! inclusion fee that orders them when ledgers are full. A fixed bid stalls
//! the keeper during congestion, so it bids a percentile of recent Soroban
//! inclusion fees (RPC `getFeeStats`, `FEE_PERCENTILE`, `p70` by default) and
//! steps up after each send that fails for its fee or times out (p70, p90,
//! p95, p99, then the highest fee seen), never above `MAX_INCLUSION_FEE`. A
//! success drops back to the base percentile. `INCLUSION_FEE` sets a fixed
//! bid instead.

use stellar_rpc_client::FeeStat;

/// Stellar's minimum inclusion fee per operation, in stroops.
pub const MIN_FEE: u32 = 100;

/// `MAX_INCLUSION_FEE` when unset, in stroops.
pub const DEFAULT_MAX_FEE: u32 = 100_000;

/// The percentiles `getFeeStats` reports, lowest first.
pub const PERCENTILES: [&str; 11] = [
    "p10", "p20", "p30", "p40", "p50", "p60", "p70", "p80", "p90", "p95", "p99",
];

/// The percentiles a bid steps up through after failed sends.
const ESCALATION: [&str; 3] = ["p90", "p95", "p99"];

/// The base percentile to bid: the one `raw` names, `p70` when it is unset or
/// empty, or `None` when it isn't one of [`PERCENTILES`].
pub fn percentile(raw: Option<&str>) -> Option<&'static str> {
    let raw = raw.unwrap_or("").trim();
    if raw.is_empty() {
        return Some("p70");
    }
    PERCENTILES
        .into_iter()
        .find(|p| p.eq_ignore_ascii_case(raw))
}

fn rank(percentile: &str) -> usize {
    PERCENTILES
        .iter()
        .position(|p| *p == percentile)
        .unwrap_or(0)
}

/// The fee at one step of the distribution (`p10`..`p99` or `max`).
fn fee_at<'a>(stat: &'a FeeStat, step: &str) -> Option<&'a str> {
    Some(match step {
        "p10" => &stat.p10,
        "p20" => &stat.p20,
        "p30" => &stat.p30,
        "p40" => &stat.p40,
        "p50" => &stat.p50,
        "p60" => &stat.p60,
        "p70" => &stat.p70,
        "p80" => &stat.p80,
        "p90" => &stat.p90,
        "p95" => &stat.p95,
        "p99" => &stat.p99,
        "max" => &stat.max,
        _ => return None,
    })
}

#[derive(Debug, Clone)]
pub struct FeeStrategy {
    /// Recent Soroban inclusion fees, once `getFeeStats` has answered.
    stats: Option<FeeStat>,
    /// The base percentile, the escalation percentiles above it, then `max`.
    steps: Vec<&'static str>,
    level: usize,
    max_fee: u32,
    fixed: Option<u32>,
}

impl FeeStrategy {
    /// Bids `percentile` (one of [`PERCENTILES`]) of recent fees, at most
    /// `max_fee`; with `fixed`, always bids that instead.
    pub fn new(percentile: &'static str, max_fee: u32, fixed: Option<u32>) -> Self {
        let mut steps = vec![percentile];
        steps.extend(
            ESCALATION
                .into_iter()
                .filter(|p| rank(p) > rank(percentile)),
        );
        steps.push("max");
        FeeStrategy {
            stats: None,
            steps,
            level: 0,
            max_fee,
            fixed,
        }
    }

    /// A fixed `INCLUSION_FEE`: no fee stats needed, no stepping up.
    pub fn is_fixed(&self) -> bool {
        self.fixed.is_some()
    }

    /// Bids from fresh fee stats. The keeper keeps the previous ones when
    /// `getFeeStats` fails, so it doesn't call this then.
    pub fn update(&mut self, stats: FeeStat) {
        self.stats = Some(stats);
    }

    /// The inclusion fee to bid now, in stroops.
    pub fn current(&self) -> u32 {
        if let Some(fee) = self.fixed {
            return fee;
        }
        let step = self.steps[self.level.min(self.steps.len() - 1)];
        let raw = self
            .stats
            .as_ref()
            .and_then(|stats| fee_at(stats, step))
            .and_then(|fee| fee.trim().parse::<f64>().ok())
            .filter(|fee| fee.is_finite());
        let bid = raw.map_or(MIN_FEE as f64, |fee| fee.ceil().max(MIN_FEE as f64));
        bid.min(self.max_fee as f64) as u32
    }

    /// After a send that failed for its fee or timed out: bid higher next time.
    pub fn escalate(&mut self) {
        if !self.is_fixed() {
            self.level = (self.level + 1).min(self.steps.len() - 1);
        }
    }

    /// After a successful send: back to the base percentile.
    pub fn reset(&mut self) {
        self.level = 0;
    }

    /// Steps above the base percentile, 0 when bidding it.
    #[cfg(test)]
    pub fn level(&self) -> usize {
        self.level
    }
}

/// Send errors a higher inclusion fee may fix: `txInsufficientFee`, a
/// submission that timed out, `TRY_AGAIN_LATER`. Matches what the TypeScript
/// keeper's `isFeeRelated` does.
pub fn is_fee_related(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    // "insufficient", at most one character, then "fee".
    let insufficient_fee = m.match_indices("insufficient").any(|(i, word)| {
        let rest = &m[i + word.len()..];
        rest.starts_with("fee")
            || rest
                .chars()
                .next()
                .is_some_and(|c| rest[c.len_utf8()..].starts_with("fee"))
    });
    insufficient_fee
        || m.contains("timeout")
        || m.contains("timed out")
        || m.contains("try_again_later")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fee stats with each percentile at 1000 + its number (`p70` = 1070),
    /// `max` at 5000.
    fn stats() -> FeeStat {
        let mut json = serde_json::json!({
            "max": "5000", "min": "100", "mode": "100",
            "transactionCount": "12", "ledgerCount": "50",
        });
        for p in PERCENTILES {
            json[p] = (1_000 + p[1..].parse::<u32>().unwrap()).to_string().into();
        }
        serde_json::from_value(json).unwrap()
    }

    fn with_stats(percentile: &'static str, max_fee: u32) -> FeeStrategy {
        let mut fees = FeeStrategy::new(percentile, max_fee, None);
        fees.update(stats());
        fees
    }

    #[test]
    fn chooses_the_configured_percentile() {
        for default in [None, Some(""), Some("  ")] {
            assert_eq!(percentile(default), Some("p70"));
        }
        assert_eq!(percentile(Some(" P95 ")), Some("p95"));
        for unknown in ["p75", "max", "70"] {
            assert_eq!(percentile(Some(unknown)), None, "{unknown}");
        }
        assert_eq!(with_stats("p70", DEFAULT_MAX_FEE).current(), 1_070);
        assert_eq!(with_stats("p50", DEFAULT_MAX_FEE).current(), 1_050);
        assert_eq!(with_stats("p99", DEFAULT_MAX_FEE).current(), 1_099);
    }

    #[test]
    fn steps_up_after_failed_sends_and_back_after_a_success() {
        let mut fees = with_stats("p70", DEFAULT_MAX_FEE);
        let mut bids = vec![fees.current()];
        for _ in 0..5 {
            fees.escalate();
            bids.push(fees.current());
        }
        // p70, p90, p95, p99, then the highest seen, and it stays there.
        assert_eq!(bids, [1_070, 1_090, 1_095, 1_099, 5_000, 5_000]);
        assert_eq!(fees.level(), 4);
        fees.reset();
        assert_eq!((fees.level(), fees.current()), (0, 1_070));
    }

    #[test]
    fn steps_only_through_percentiles_above_the_base() {
        let mut fees = with_stats("p95", DEFAULT_MAX_FEE);
        let mut bids = vec![fees.current()];
        for _ in 0..3 {
            fees.escalate();
            bids.push(fees.current());
        }
        assert_eq!(bids, [1_095, 1_099, 5_000, 5_000]);
    }

    #[test]
    fn never_bids_above_the_maximum() {
        let mut fees = with_stats("p70", 1_092);
        let mut bids = vec![fees.current()];
        for _ in 0..4 {
            fees.escalate();
            bids.push(fees.current());
        }
        assert_eq!(bids, [1_070, 1_090, 1_092, 1_092, 1_092]);
    }

    #[test]
    fn bids_the_minimum_without_usable_stats() {
        let mut fees = FeeStrategy::new("p70", DEFAULT_MAX_FEE, None);
        assert_eq!(fees.current(), MIN_FEE);
        fees.escalate();
        assert_eq!(fees.current(), MIN_FEE);

        let mut low = stats();
        low.p70 = "12".into();
        low.p90 = "not a number".into();
        let mut fees = FeeStrategy::new("p70", DEFAULT_MAX_FEE, None);
        fees.update(low);
        assert_eq!(fees.current(), MIN_FEE);
        fees.escalate();
        assert_eq!(fees.current(), MIN_FEE);

        // Fractional fees round up.
        let mut odd = stats();
        odd.p70 = "1070.2".into();
        fees.update(odd);
        fees.reset();
        assert_eq!(fees.current(), 1_071);
    }

    #[test]
    fn a_fixed_fee_ignores_stats_and_failures() {
        let mut fees = FeeStrategy::new("p70", DEFAULT_MAX_FEE, Some(1_000));
        assert!(fees.is_fixed());
        fees.update(stats());
        fees.escalate();
        assert_eq!((fees.level(), fees.current()), (0, 1_000));
    }

    #[test]
    fn knows_which_send_errors_a_higher_fee_may_fix() {
        use stellar_rpc_client::Error;
        use stellar_xdr::TransactionResultResult;

        let insufficient = Error::TransactionSubmissionFailed(format!(
            "{:#?}",
            TransactionResultResult::TxInsufficientFee
        ));
        let failed =
            Error::TransactionSubmissionFailed(format!("{:#?}", TransactionResultResult::TxBadSeq));
        assert!(is_fee_related(&insufficient.to_string()));
        assert!(is_fee_related(
            &Error::TransactionSubmissionTimeout.to_string()
        ));
        assert!(!is_fee_related(&failed.to_string()));

        for related in [
            "tx_insufficient_fee",
            "insufficient fee",
            "Insufficient-Fee",
            "request timed out",
            "TRY_AGAIN_LATER",
        ] {
            assert!(is_fee_related(related), "{related}");
        }
        for unrelated in [
            "transaction abc finished with status FAILED",
            "insufficient balance for fee",
            "JobNotDue (#7)",
        ] {
            assert!(!is_fee_related(unrelated), "{unrelated}");
        }
    }
}
