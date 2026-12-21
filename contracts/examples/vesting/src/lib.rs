#![no_std]
//! # SoroCron Token Vesting Example Contract
//!
//! Linear and cliff token vesting contract for Soroban.
//! Beneficiaries receive tokens linearly over time following an optional cliff period.
//! SoroCron keepers can call `release_vested` permissionlessly to ensure beneficiaries
//! automatically receive unlocked tokens on schedule without manual claiming.
//! Implements `should_run(job_id: u64) -> bool` as a SoroCron resolver.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env, Symbol,
};

const ADMIN: Symbol = symbol_short!("ADMIN");
const TOKEN: Symbol = symbol_short!("TOKEN");
const SCHED: Symbol = symbol_short!("SCHED");
const JOB: Symbol = symbol_short!("JOB");

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VestingError {
    NotAdmin = 1,
    ScheduleExists = 2,
    ScheduleNotFound = 3,
    NothingToRelease = 4,
    AlreadyRevoked = 5,
    NotRevocable = 6,
    InvalidSchedule = 7,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VestingSchedule {
    pub beneficiary: Address,
    pub total_amount: i128,
    pub released_amount: i128,
    pub start_time: u64,
    pub cliff_duration: u64,
    pub total_duration: u64,
    pub revocable: bool,
    pub revoked: bool,
}

#[contract]
pub struct VestingContract;

#[contractimpl]
impl VestingContract {
    /// Initializes the vesting contract with admin authority and payout token.
    pub fn __constructor(env: Env, admin: Address, token: Address) {
        env.storage().instance().set(&ADMIN, &admin);
        env.storage().instance().set(&TOKEN, &token);
        env.storage().instance().extend_ttl(100_000, 500_000);
    }

    /// Creates a new vesting schedule for a beneficiary.
    pub fn create_schedule(
        env: Env,
        beneficiary: Address,
        total_amount: i128,
        start_time: u64,
        cliff_duration: u64,
        total_duration: u64,
        revocable: bool,
    ) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .expect("not initialized");
        admin.require_auth();

        if total_amount <= 0 || total_duration == 0 || cliff_duration > total_duration {
            panic!("invalid vesting parameters");
        }

        let key = (SCHED, beneficiary.clone());
        if env.storage().persistent().has(&key) {
            panic!("schedule already exists for beneficiary");
        }

        let token_addr: Address = env.storage().instance().get(&TOKEN).expect("token not set");
        let token_client = token::Client::new(&env, &token_addr);
        token_client.transfer(&admin, env.current_contract_address(), &total_amount);

        let schedule = VestingSchedule {
            beneficiary: beneficiary.clone(),
            total_amount,
            released_amount: 0,
            start_time,
            cliff_duration,
            total_duration,
            revocable,
            revoked: false,
        };

        env.storage().persistent().set(&key, &schedule);
        env.storage()
            .persistent()
            .extend_ttl(&key, 100_000, 500_000);
    }

    /// Computes the total vested amount up to current ledger timestamp.
    pub fn vested_amount(env: Env, beneficiary: Address) -> i128 {
        let key = (SCHED, beneficiary.clone());
        let schedule: VestingSchedule = match env.storage().persistent().get(&key) {
            Some(s) => s,
            None => return 0,
        };

        if schedule.revoked {
            return schedule.released_amount;
        }

        let current_time = env.ledger().timestamp();
        if current_time < schedule.start_time + schedule.cliff_duration {
            return 0;
        }

        if current_time >= schedule.start_time + schedule.total_duration {
            return schedule.total_amount;
        }

        let time_elapsed = current_time.saturating_sub(schedule.start_time) as i128;
        let duration = schedule.total_duration as i128;

        (schedule.total_amount * time_elapsed) / duration
    }

    /// Computes the tokens available for immediate withdrawal.
    pub fn releasable_amount(env: Env, beneficiary: Address) -> i128 {
        let key = (SCHED, beneficiary.clone());
        let schedule: VestingSchedule = match env.storage().persistent().get(&key) {
            Some(s) => s,
            None => return 0,
        };

        let vested = Self::vested_amount(env, beneficiary);
        vested.saturating_sub(schedule.released_amount)
    }

    /// Releases available vested tokens to beneficiary. Permissionless (can be called by SoroCron keeper).
    pub fn release_vested(env: Env, beneficiary: Address) -> i128 {
        let key = (SCHED, beneficiary.clone());
        let mut schedule: VestingSchedule = env
            .storage()
            .persistent()
            .get(&key)
            .expect("schedule not found");

        let releasable = Self::releasable_amount(env.clone(), beneficiary.clone());
        if releasable <= 0 {
            panic!("no tokens currently releasable");
        }

        schedule.released_amount += releasable;
        env.storage().persistent().set(&key, &schedule);
        env.storage()
            .persistent()
            .extend_ttl(&key, 100_000, 500_000);

        let token_addr: Address = env.storage().instance().get(&TOKEN).expect("token not set");
        let token_client = token::Client::new(&env, &token_addr);
        token_client.transfer(&env.current_contract_address(), &beneficiary, &releasable);

        releasable
    }

    /// Records which beneficiary a SoroCron job releases vested tokens for,
    /// so this contract can act as that job's resolver. Admin only.
    pub fn watch(env: Env, job_id: u64, beneficiary: Address) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .expect("not initialized");
        admin.require_auth();

        let key = (JOB, job_id);
        env.storage().persistent().set(&key, &beneficiary);
        env.storage()
            .persistent()
            .extend_ttl(&key, 100_000, 500_000);
    }

    /// SoroCron resolver interface: checks whether the beneficiary watched for
    /// `job_id` has releasable vested tokens (`false` for an unknown job).
    pub fn should_run(env: Env, job_id: u64) -> bool {
        let key = (JOB, job_id);
        match env.storage().persistent().get::<_, Address>(&key) {
            Some(beneficiary) => Self::should_run_for(env, beneficiary),
            None => false,
        }
    }

    /// Checks if a given beneficiary has releasable tokens.
    pub fn should_run_for(env: Env, beneficiary: Address) -> bool {
        Self::releasable_amount(env, beneficiary) > 0
    }

    /// Returns schedule details.
    pub fn get_schedule(env: Env, beneficiary: Address) -> VestingSchedule {
        let key = (SCHED, beneficiary);
        env.storage()
            .persistent()
            .get(&key)
            .expect("schedule not found")
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::StellarAssetClient,
        Address, Env,
    };

    fn setup_vesting() -> (
        Env,
        Address,
        Address,
        Address,
        VestingContractClient<'static>,
    ) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let beneficiary = Address::generate(&env);

        let token_id = env.register_stellar_asset_contract_v2(admin.clone());
        let token_addr = token_id.address();

        let token_client = StellarAssetClient::new(&env, &token_addr);
        token_client.mint(&admin, &1_000_000);

        let contract_id = env.register(VestingContract, (admin.clone(), token_addr.clone()));
        let client = VestingContractClient::new(&env, &contract_id);

        (env, admin, beneficiary, token_addr, client)
    }

    #[test]
    fn test_vesting_cliff_and_linear_release() {
        let (env, _admin, beneficiary, token_addr, client) = setup_vesting();

        // 1000 tokens total: 100s start, 200s cliff, 1000s total duration
        client.create_schedule(&beneficiary, &1000, &100, &200, &1000, &true);

        // Before start
        env.ledger().set_timestamp(50);
        assert_eq!(client.vested_amount(&beneficiary), 0);
        assert_eq!(client.releasable_amount(&beneficiary), 0);
        assert!(!client.should_run_for(&beneficiary));

        // During cliff (timestamp 250 < 100 + 200)
        env.ledger().set_timestamp(250);
        assert_eq!(client.vested_amount(&beneficiary), 0);
        assert!(!client.should_run_for(&beneficiary));

        // After cliff (timestamp 600: elapsed = 500 / 1000 = 50%)
        env.ledger().set_timestamp(600);
        assert_eq!(client.vested_amount(&beneficiary), 500);
        assert_eq!(client.releasable_amount(&beneficiary), 500);
        assert!(client.should_run_for(&beneficiary));

        // Release first tranche
        let released = client.release_vested(&beneficiary);
        assert_eq!(released, 500);
        assert_eq!(client.releasable_amount(&beneficiary), 0);

        let token_client = token::Client::new(&env, &token_addr);
        assert_eq!(token_client.balance(&beneficiary), 500);

        // At end of vesting schedule (timestamp 1100 >= 100 + 1000)
        env.ledger().set_timestamp(1200);
        assert_eq!(client.vested_amount(&beneficiary), 1000);
        assert_eq!(client.releasable_amount(&beneficiary), 500);

        // Release remainder
        let released_remainder = client.release_vested(&beneficiary);
        assert_eq!(released_remainder, 500);
        assert_eq!(token_client.balance(&beneficiary), 1000);
    }

    #[test]
    #[should_panic(expected = "no tokens currently releasable")]
    fn test_release_before_the_cliff_does_not_release() {
        let (env, _admin, beneficiary, _token_addr, client) = setup_vesting();

        // 1000 tokens, start 100, cliff 200 (so the cliff opens at 300),
        // total duration 1000 (so the schedule ends at 1100).
        client.create_schedule(&beneficiary, &1000, &100, &200, &1000, &true);

        // One second before the cliff opens: nothing is vested and the
        // resolver declines the run.
        env.ledger().set_timestamp(299);
        assert_eq!(client.vested_amount(&beneficiary), 0);
        assert_eq!(client.releasable_amount(&beneficiary), 0);
        assert!(!client.should_run_for(&beneficiary));

        // release_vested refuses to pay anything before the cliff.
        client.release_vested(&beneficiary);
    }

    #[test]
    fn test_release_after_the_schedule_ends_pays_the_rest() {
        let (env, _admin, beneficiary, token_addr, client) = setup_vesting();

        // 1000 tokens, start 100, cliff 200, total duration 1000 (ends 1100).
        client.create_schedule(&beneficiary, &1000, &100, &200, &1000, &true);

        // Past the end with nothing released yet: the whole total is vested
        // and releasable, and one release pays it all out.
        env.ledger().set_timestamp(1200);
        assert_eq!(client.vested_amount(&beneficiary), 1000);
        assert_eq!(client.releasable_amount(&beneficiary), 1000);
        assert!(client.should_run_for(&beneficiary));

        let released = client.release_vested(&beneficiary);
        assert_eq!(released, 1000);
        assert_eq!(client.get_schedule(&beneficiary).released_amount, 1000);
        assert_eq!(client.releasable_amount(&beneficiary), 0);
        assert!(!client.should_run_for(&beneficiary));

        let token_client = token::Client::new(&env, &token_addr);
        assert_eq!(token_client.balance(&beneficiary), 1000);
        assert_eq!(token_client.balance(&client.address), 0);
    }

    #[test]
    #[should_panic(expected = "no tokens currently releasable")]
    fn test_release_twice_in_one_ledger_pays_only_once() {
        let (env, _admin, beneficiary, token_addr, client) = setup_vesting();

        // 1000 tokens, start 100, cliff 200, total duration 1000 (ends 1100).
        client.create_schedule(&beneficiary, &1000, &100, &200, &1000, &true);

        // Mid-schedule (elapsed 500 / 1000 = 50%): 500 is releasable.
        env.ledger().set_timestamp(600);
        let first = client.release_vested(&beneficiary);
        assert_eq!(first, 500);
        let token_client = token::Client::new(&env, &token_addr);
        assert_eq!(token_client.balance(&beneficiary), 500);

        // No ledger advance: a second call in the same ledger has nothing
        // left to release and must not pay again.
        client.release_vested(&beneficiary);
    }

    #[test]
    fn test_should_run_returns_false_for_unknown_job_and_checks_watched_beneficiary() {
        let (env, _admin, beneficiary, _token_addr, client) = setup_vesting();
        client.create_schedule(&beneficiary, &1000, &100, &200, &1000, &true);

        assert!(!client.should_run(&99));

        client.watch(&7, &beneficiary);
        env.ledger().set_timestamp(299);
        assert!(!client.should_run(&7));
        assert!(!client.should_run(&99));

        env.ledger().set_timestamp(600);
        assert!(client.should_run(&7));
        assert!(!client.should_run(&99));

        client.release_vested(&beneficiary);
        assert!(!client.should_run(&7));
    }

    #[test]
    fn test_only_admin_can_watch_job() {
        use soroban_sdk::{
            testutils::{MockAuth, MockAuthInvoke},
            IntoVal,
        };

        let (env, _admin, beneficiary, _token_addr, client) = setup_vesting();
        let stranger = Address::generate(&env);

        env.mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &client.address,
                fn_name: "watch",
                args: (7u64, beneficiary.clone()).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        assert!(client.try_watch(&7, &beneficiary).is_err());

        env.mock_all_auths();
        client.watch(&7, &beneficiary);
    }
}

/// Vesting released by a SoroCron job, end to end through the registry (#19).
#[cfg(test)]
mod registry_integration {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        vec, IntoVal,
    };
    use sorocron_testkit::Harness;

    const TOTAL: i128 = 1_200_000;
    const MONTH: u64 = 30 * 86_400;

    #[test]
    fn monthly_job_releases_vested_tokens_to_the_beneficiary() {
        let h = Harness::new();
        let vesting = VestingContractClient::new(
            &h.env,
            &h.env
                .register(VestingContract, (h.owner.clone(), h.token.address.clone())),
        );
        let beneficiary = Address::generate(&h.env);
        let start = h.env.ledger().timestamp();
        // 12-month linear vesting with a 1-month cliff, funded by the owner.
        vesting.create_schedule(&beneficiary, &TOTAL, &start, &MONTH, &(12 * MONTH), &false);

        let mut p = h.params(
            &vesting.address,
            "release_vested",
            vec![&h.env, beneficiary.into_val(&h.env)],
            MONTH,
        );
        p.start_at = start + MONTH; // first release at the cliff
        let job = h.create(&p);

        let mut last = 0;
        for month in 1..=4u64 {
            h.env.ledger().set_timestamp(start + month * MONTH);
            h.run(job);
            let balance = h.token.balance(&beneficiary);
            assert!(balance > last, "month {month}: nothing released");
            assert_eq!(balance, TOTAL * month as i128 / 12);
            last = balance;
        }
        assert_eq!(h.job(job).runs, 4);
    }

    #[test]
    fn readme_job_waits_for_cliff_then_releases_once_tokens_vest() {
        let h = Harness::new();
        let vesting_id = h
            .env
            .register(VestingContract, (h.owner.clone(), h.token.address.clone()));
        let vesting = VestingContractClient::new(&h.env, &vesting_id);
        let beneficiary = Address::generate(&h.env);
        let start = h.env.ledger().timestamp();
        vesting.create_schedule(
            &beneficiary,
            &1_000_000,
            &start,
            &86_400,
            &(10 * 86_400),
            &false,
        );

        let mut p = h.params(
            &vesting_id,
            "release_vested",
            vec![&h.env, beneficiary.into_val(&h.env)],
            86_400, // daily
        );
        p.resolver = Some(vesting_id);
        let job = h.create(&p);
        vesting.watch(&job, &beneficiary);

        assert!(!vesting.should_run(&(job + 1)));

        // Before the cliff opens, the resolver answers false and the job cannot run.
        assert!(!h.is_due(job));
        assert!(h.cron.try_execute(&h.keeper, &job).is_err());
        h.advance(86_400 - 1);
        assert!(!h.is_due(job));
        assert!(h.cron.try_execute(&h.keeper, &job).is_err());
        assert_eq!(h.job(job).runs, 0);
        assert_eq!(h.token.balance(&beneficiary), 0);

        // Once the cliff passes, 10% (100_000) is vested and the job executes.
        h.advance(1);
        assert!(h.is_due(job));
        h.run(job);
        assert_eq!(h.token.balance(&beneficiary), 100_000);
        assert_eq!(h.job(job).runs, 1);
        assert!(!vesting.should_run(&job));
    }
}
