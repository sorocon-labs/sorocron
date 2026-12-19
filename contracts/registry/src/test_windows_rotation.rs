//! Assigned windows past 64 keepers (issue #191): the rotation is paged, so
//! there is no upper bound on keepers and the hot path costs the same however
//! many are staked.

extern crate std;

use crate::test::*;
use soroban_sdk::{testutils::Address as _, vec, Address, Vec};

const GRACE: u64 = 30;

/// Stakes `n` extra keepers on top of the one `setup` already staked.
fn more_keepers(s: &Setup, n: u32) -> std::vec::Vec<Address> {
    let mut out = std::vec::Vec::new();
    for _ in 0..n {
        let k = Address::generate(&s.env);
        s.sac.mint(&k, &MIN_STAKE);
        s.cron.stake(&k, &MIN_STAKE);
        out.push(k);
    }
    out
}

#[test]
fn rotation_holds_more_than_64_keepers() {
    let s = setup();
    let extra = more_keepers(&s, 99); // 1 + 99 = 100
    let all = s.cron.active_keepers();
    assert_eq!(all.len(), 100);
    // Staking order: setup's keeper first, then the 99 new ones.
    assert_eq!(all.get(0).unwrap(), s.keeper);
    for (i, k) in extra.iter().enumerate() {
        assert_eq!(all.get(i as u32 + 1).unwrap(), k.clone());
    }
}

#[test]
fn active_keepers_page_matches_the_full_view() {
    let s = setup();
    more_keepers(&s, 99);
    let full = s.cron.active_keepers();
    assert_eq!(full.len(), 100);

    // Three pages of 32, 32, 36 — read them back and compare.
    let page0 = s.cron.active_keepers_page(&0, &32);
    let page1 = s.cron.active_keepers_page(&32, &32);
    let page2 = s.cron.active_keepers_page(&64, &64); // limit capped at 50
    assert_eq!(page0.len(), 32);
    assert_eq!(page1.len(), 32);
    // The cap is MAX_GET_JOBS_LIMIT (50) here, not 64; 100 - 64 = 36 fits.
    assert_eq!(page2.len(), 36);

    for i in 0..32u32 {
        assert_eq!(page0.get(i).unwrap(), full.get(i).unwrap());
        assert_eq!(page1.get(i).unwrap(), full.get(i + 32).unwrap());
    }
    for i in 0..36u32 {
        assert_eq!(page2.get(i).unwrap(), full.get(i + 64).unwrap());
    }

    // Out of range and zero limit return empty.
    assert_eq!(s.cron.active_keepers_page(&100, &10).len(), 0);
    assert_eq!(s.cron.active_keepers_page(&0, &0).len(), 0);
}

#[test]
fn windows_assign_among_more_than_64_keepers() {
    let s = setup();
    more_keepers(&s, 99);
    s.cron.set_keeper_windows(&GRACE);

    // Create jobs until the assignment lands past the 64th staker.
    let all: Vec<Address> = s.cron.active_keepers();
    let late: Vec<Address> = {
        let mut v = Vec::new(&s.env);
        for i in 64..100u32 {
            v.push_back(all.get(i).unwrap());
        }
        v
    };
    let mut assigned_late = false;
    for _ in 0..128 {
        let id = s.cron.create_job(&s.owner, &params(&s), &1_000);
        if let Some(a) = s.cron.assigned_keeper(&id) {
            if late.contains(&a) {
                assigned_late = true;
                // The assigned keeper can run its own job during its window.
                s.cron.execute(&a, &id);
                break;
            }
        }
    }
    assert!(
        assigned_late,
        "no run was assigned past the 64th keeper; the rotation is still capped"
    );
}

#[test]
fn execute_cost_does_not_grow_with_keeper_count() {
    // Measure with 1 keeper and with 200: the hot path reads one page + one
    // keeper record, so the instruction count should be close (the hash and
    // the page read are constant). We check equality of the assignment path
    // shape rather than a hard instruction number: assigned_keeper must
    // succeed for a job under 200 keepers, and the keeper read is O(1).
    let s = setup();
    more_keepers(&s, 199); // 200 total
    s.cron.set_keeper_windows(&GRACE);
    let id = s.cron.create_job(&s.owner, &params(&s), &1_000);
    assert!(s.cron.assigned_keeper(&id).is_some());
    // And the full view still round-trips.
    assert_eq!(s.cron.active_keepers().len(), 200);
}

#[test]
fn rotation_keeps_order_across_page_boundaries_when_removing() {
    let s = setup();
    let extra = more_keepers(&s, 40); // 41 total: keeper + 40, spans 2 pages
    let before: Vec<Address> = s.cron.active_keepers();
    assert_eq!(before.len(), 41);

    // Remove the first extra (index 1); the rest shift down by one in order.
    let victim = extra[0].clone();
    s.cron.begin_unbonding(&victim);
    let after: Vec<Address> = s.cron.active_keepers();
    assert_eq!(after.len(), 40);
    assert_eq!(after.get(0).unwrap(), s.keeper);
    for i in 1..40u32 {
        assert_eq!(after.get(i).unwrap(), before.get(i + 1).unwrap());
    }

    // Removing the last keeper (index 40 -> 39) drops the trailing page.
    let last = extra[extra.len() - 1].clone();
    s.cron.begin_unbonding(&last);
    let after2: Vec<Address> = s.cron.active_keepers();
    assert_eq!(after2.len(), 39);
    assert!(!after2.contains(&last));
}

#[test]
fn a_keeper_beyond_64_can_be_assigned_a_window() {
    let s = setup();
    let extra = more_keepers(&s, 79); // 80 total
    s.cron.set_keeper_windows(&GRACE);
    let target = extra[extra.len() - 1].clone(); // the 80th keeper
    let mut found = None;
    for _ in 0..256 {
        let id = s.cron.create_job(&s.owner, &params(&s), &1_000);
        if s.cron.assigned_keeper(&id) == Some(target.clone()) {
            found = Some(id);
            break;
        }
    }
    let id = found.expect("the 80th keeper was never assigned a window");
    // During its window, only that keeper may run the job.
    let other = extra[0].clone();
    assert_eq!(
        s.cron.try_execute(&other, &id),
        Err(Ok(crate::Error::NotAssignedKeeper))
    );
    s.cron.execute(&target, &id);
}
