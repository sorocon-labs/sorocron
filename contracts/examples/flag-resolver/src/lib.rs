#![no_std]
//! Minimal SoroCron resolver.
//!
//! A resolver is any contract exposing `should_run(job_id: u64) -> bool`.
//! The registry only executes a job whose resolver returns `true`. Real
//! resolvers read on-chain state (an oracle price, a health factor, a vault
//! balance); this one is a switch the admin flips, which makes it handy for
//! demos and integration tests.
//!
//! There are two switches: a global flag (`set_ready`) and a per-job flag
//! (`set_ready_for`). A per-job flag takes precedence over the global one,
//! so a demo can open the global switch and close one specific job, or the
//! other way round.

use soroban_sdk::{
    contract, contractimpl, symbol_short, Address, Env, Map, Symbol,
};

const ADMIN: Symbol = symbol_short!("ADMIN");
const READY: Symbol = symbol_short!("READY");
/// Per-job overrides: job id -> ready. Missing entries fall back to READY.
const BY_JOB: Symbol = symbol_short!("BYJOB");

#[contract]
pub struct FlagResolver;

#[contractimpl]
impl FlagResolver {
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&ADMIN, &admin);
    }

    /// Sets the global flag used by jobs that have no per-job override.
    pub fn set_ready(env: Env, ready: bool) {
        admin(&env).require_auth();
        env.storage().instance().set(&READY, &ready);
        env.storage().instance().extend_ttl(100_000, 500_000);
    }

    /// Sets a per-job flag. Takes precedence over the global one for `job_id`.
    pub fn set_ready_for(env: Env, job_id: u64, ready: bool) {
        admin(&env).require_auth();
        let mut flags: Map<u64, bool> = env
            .storage()
            .instance()
            .get(&BY_JOB)
            .unwrap_or_else(|| Map::new(&env));
        flags.set(job_id, ready);
        env.storage().instance().set(&BY_JOB, &flags);
        env.storage().instance().extend_ttl(100_000, 500_000);
    }

    /// SoroCron resolver interface. The job's own flag wins; otherwise the
    /// global flag; otherwise `false`.
    pub fn should_run(env: Env, job_id: u64) -> bool {
        if let Some(flags) = env
            .storage()
            .instance()
            .get::<_, Map<u64, bool>>(&BY_JOB)
        {
            if let Some(ready) = flags.get(job_id) {
                return ready;
            }
        }
        env.storage().instance().get(&READY).unwrap_or(false)
    }
}

fn admin(env: &Env) -> Address {
    env.storage().instance().get(&ADMIN).unwrap()
}

#[cfg(test)]
mod test {
    use super::{FlagResolver, FlagResolverClient};
    use soroban_sdk::{testutils::Address as _, Address, Env};

    fn client<'a>(env: &'a Env) -> FlagResolverClient<'a> {
        let admin = Address::generate(env);
        FlagResolverClient::new(env, &env.register(FlagResolver, (admin,)))
    }

    #[test]
    fn toggles() {
        let env = Env::default();
        env.mock_all_auths();
        let client = client(&env);

        assert!(!client.should_run(&0));
        client.set_ready(&true);
        assert!(client.should_run(&0));
        client.set_ready(&false);
        assert!(!client.should_run(&7));
    }

    #[test]
    #[should_panic]
    fn only_admin_can_toggle() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let client = FlagResolverClient::new(&env, &env.register(FlagResolver, (admin,)));
        client.set_ready(&true);
    }

    #[test]
    fn per_job_flag_overrides_global() {
        let env = Env::default();
        env.mock_all_auths();
        let client = client(&env);

        // Global on, one job closed: that job alone stays off.
        client.set_ready(&true);
        client.set_ready_for(&7, &false);
        assert!(!client.should_run(&7));
        assert!(client.should_run(&8));

        // Global off, one job opened: that job alone runs.
        client.set_ready(&false);
        client.set_ready_for(&7, &true);
        assert!(client.should_run(&7));
        assert!(!client.should_run(&8));

        // Per-job flags survive a global flip.
        client.set_ready(&true);
        assert!(client.should_run(&7));
        assert!(client.should_run(&8));
        client.set_ready(&false);
        assert!(client.should_run(&7));
        assert!(!client.should_run(&8));
    }

    #[test]
    fn jobs_without_a_per_job_flag_follow_the_global_one() {
        let env = Env::default();
        env.mock_all_auths();
        let client = client(&env);

        // No per-job entries at all: the global flag decides for every id.
        client.set_ready(&true);
        for id in 0..5u64 {
            assert!(client.should_run(&id));
        }
        client.set_ready(&false);
        for id in 0..5u64 {
            assert!(!client.should_run(&id));
        }
    }

    #[test]
    #[should_panic]
    fn only_admin_can_toggle_per_job() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let client = FlagResolverClient::new(&env, &env.register(FlagResolver, (admin,)));
        client.set_ready_for(&1, &true);
    }
}
