//! The flag resolver as a real job's resolver (#313): a job waits while the
//! flag is off, runs once it's set, and stops when it's cleared again.

use soroban_sdk::vec;
use sorocron_example_flag_resolver::{FlagResolver, FlagResolverClient};
use sorocron_testkit::{Harness, ProbeClient};

const INTERVAL: u64 = 60;

fn setup(h: &Harness) -> (FlagResolverClient<'static>, ProbeClient<'static>, u64) {
    let flag_id = h.env.register(FlagResolver, (h.admin.clone(),));
    let flag = FlagResolverClient::new(&h.env, &flag_id);
    let probe = h.probe();
    let mut params = h.params(&probe.address, "hit", vec![&h.env], INTERVAL);
    params.resolver = Some(flag_id);
    let job = h.create(&params);
    (flag, probe, job)
}

/// Tries to run the job; true when the registry executed it.
fn attempt(h: &Harness, job: u64) -> bool {
    h.cron.try_execute(&h.keeper, &job).is_ok()
}

#[test]
fn waits_while_the_flag_is_off_and_runs_once_it_is_set() {
    let h = Harness::new();
    let (flag, probe, job) = setup(&h);

    // Never set: the job is due by time but doesn't run.
    assert!(!attempt(&h, job));
    flag.set_ready(&false);
    assert!(!attempt(&h, job));
    assert_eq!(probe.hits(), 0);
    assert_eq!(h.job(job).runs, 0);

    // Set: exactly one run for this period.
    flag.set_ready(&true);
    assert!(attempt(&h, job));
    assert_eq!(probe.hits(), 1);
    assert!(!attempt(&h, job), "not due again within the same interval");
    assert_eq!(probe.hits(), 1);

    // Still set next period: runs again.
    h.advance(INTERVAL);
    assert!(attempt(&h, job));
    assert_eq!(probe.hits(), 2);
}

#[test]
fn turning_the_flag_off_stops_further_runs() {
    let h = Harness::new();
    let (flag, probe, job) = setup(&h);

    flag.set_ready(&true);
    assert!(attempt(&h, job));
    assert_eq!(probe.hits(), 1);

    flag.set_ready(&false);
    for _ in 0..3 {
        h.advance(INTERVAL);
        assert!(!attempt(&h, job));
    }
    assert_eq!(probe.hits(), 1);
    assert_eq!(h.job(job).runs, 1);
}

#[test]
fn a_per_job_flag_overrides_the_global_one() {
    let h = Harness::new();
    let (flag, probe, job) = setup(&h);

    flag.set_ready(&true);
    flag.set_ready_for(&job, &false);
    assert!(!attempt(&h, job));
    flag.set_ready_for(&job, &true);
    assert!(attempt(&h, job));
    assert_eq!(probe.hits(), 1);
}
