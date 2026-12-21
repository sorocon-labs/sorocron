//! The oracle trigger as a real job's resolver (#312): the registry runs the
//! target only once the price crosses the threshold, and never on a stale price.

use soroban_sdk::vec;
use sorocron_example_oracle_trigger::{OracleTriggerResolver, OracleTriggerResolverClient};
use sorocron_testkit::{Harness, ProbeClient};

const THRESHOLD: i128 = 1_000;
const MAX_AGE: u64 = 600;
const INTERVAL: u64 = 60;

/// A job calling the harness probe every minute, gated by a fresh oracle
/// trigger that fires when the price drops to `THRESHOLD` or below.
fn setup(
    h: &Harness,
) -> (
    OracleTriggerResolverClient<'static>,
    ProbeClient<'static>,
    u64,
) {
    let trigger_id = h.env.register(
        OracleTriggerResolver,
        (h.admin.clone(), THRESHOLD, true, MAX_AGE),
    );
    let trigger = OracleTriggerResolverClient::new(&h.env, &trigger_id);
    let probe = h.probe();
    let mut params = h.params(&probe.address, "hit", vec![&h.env], INTERVAL);
    params.resolver = Some(trigger_id);
    let job = h.create(&params);
    (trigger, probe, job)
}

/// Tries to run the job; true when the registry executed it.
fn attempt(h: &Harness, job: u64) -> bool {
    h.cron.try_execute(&h.keeper, &job).is_ok()
}

#[test]
fn runs_only_once_the_price_crosses_the_threshold() {
    let h = Harness::new();
    let (trigger, probe, job) = setup(&h);

    // Above the threshold: due by time, but the resolver says no.
    trigger.update_price(&1_500);
    assert!(!attempt(&h, job));
    assert_eq!(probe.hits(), 0);
    assert_eq!(h.job(job).runs, 0);

    // Crosses: the job runs.
    trigger.update_price(&900);
    assert!(attempt(&h, job));
    assert_eq!(probe.hits(), 1);
    assert_eq!(h.job(job).runs, 1);

    // Back above the threshold next period: no run.
    h.advance(INTERVAL);
    trigger.update_price(&1_200);
    assert!(!attempt(&h, job));
    assert_eq!(probe.hits(), 1);

    // Crosses again: runs again.
    trigger.update_price(&THRESHOLD);
    assert!(attempt(&h, job));
    assert_eq!(probe.hits(), 2);
}

#[test]
fn does_not_run_on_a_stale_price() {
    let h = Harness::new();
    let (trigger, probe, job) = setup(&h);

    // A crossing price that goes stale before the run.
    trigger.update_price(&500);
    h.advance(MAX_AGE + 1);
    assert!(!attempt(&h, job));
    assert_eq!(probe.hits(), 0);
    assert_eq!(h.job(job).runs, 0);

    // A fresh push of the same price lets it run.
    trigger.update_price(&500);
    assert!(attempt(&h, job));
    assert_eq!(probe.hits(), 1);
}
