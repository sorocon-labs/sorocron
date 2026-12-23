use soroban_sdk::vec;
use sorocron_testkit::{Harness, JobParamsExt, Schedule};

#[test]
fn params_helpers_configure_calendar_resolver_follower_and_keepers() {
    let h = Harness::new();
    let target = h.probe();
    let resolver = h.probe();
    let first_keeper = h.funded_account();
    let second_keeper = h.funded_account();

    let interval = h.params(&target.address, "hit", vec![&h.env], 60);
    assert_eq!(interval.schedule, Schedule::Interval);
    assert_eq!(interval.interval, 60);

    let daily = h
        .params(&target.address, "hit", vec![&h.env], 0)
        .daily(8, 15);
    assert_eq!(daily.schedule, Schedule::Daily(8, 15));
    assert_eq!(daily.interval, 0);
    assert_eq!(daily.start_at, 0);

    let monthly = h
        .params(&target.address, "hit", vec![&h.env], 0)
        .monthly(31, 9, 30);
    assert_eq!(monthly.schedule, Schedule::Monthly(31, 9, 30));
    assert_eq!(monthly.interval, 0);
    assert_eq!(monthly.start_at, 0);

    let weekly = h
        .params(&target.address, "hit", vec![&h.env], 0)
        .weekly(2, 10, 30)
        .with_resolver(&resolver.address)
        .after(7)
        .keepers(vec![&h.env, first_keeper.clone(), second_keeper.clone()]);
    assert_eq!(weekly.schedule, Schedule::Weekly(2, 10, 30));
    assert_eq!(weekly.interval, 0);
    assert_eq!(weekly.start_at, 0);
    assert_eq!(weekly.resolver, Some(resolver.address));
    assert_eq!(weekly.after, Some(7));
    assert_eq!(
        weekly.keepers,
        Some(vec![&h.env, first_keeper, second_keeper])
    );
}

#[test]
fn weekly_job_runs_once_each_week_at_its_slot() {
    let h = Harness::new();
    let target = h.probe();
    let params = h
        .params(&target.address, "hit", vec![&h.env], 0)
        .weekly(0, 9, 30);
    let job = h.create(&params);

    h.advance_to(0, 9, 30);
    assert!(h.is_due(job));
    h.run(job);
    assert_eq!(target.hits(), 1);

    h.advance(6 * 86_400);
    assert!(!h.is_due(job));
    h.advance_to(0, 9, 30);
    assert!(h.is_due(job));
    h.run(job);
    assert_eq!(target.hits(), 2);
}

#[test]
fn advance_to_skips_a_week_when_the_slot_has_passed() {
    let h = Harness::new();
    h.advance_to(0, 9, 30);
    let first = h.env.ledger().timestamp();
    h.advance_to(0, 9, 30);
    assert_eq!(h.env.ledger().timestamp(), first + 7 * 86_400);
}
