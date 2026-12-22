#![no_std]
//! # Auto-compounding vault
//!
//! Two permissionless functions, chained with SoroCron's `after` link:
//!
//! - `harvest()` accrues a fixed reward into the vault's `rewards` bucket.
//! - `compound()` rolls those rewards into `principal`.
//!
//! Schedule `harvest` on an interval and `compound` with
//! `after: Some(harvest_job)`. The registry's chaining then ensures
//! `compound` runs **exactly once per harvest** — no more, no less.
//!
//! ```text
//! job 1 (leader):   target: <vault>  function: harvest   interval: 60
//! job 2 (follower): target: <vault>  function: compound  after: <job 1>
//! ```

use soroban_sdk::{contract, contractimpl, symbol_short, Env, Symbol};

const PRINCIPAL: Symbol = symbol_short!("PRINCIPAL");
const REWARDS: Symbol = symbol_short!("REWARDS");
const HARVESTS: Symbol = symbol_short!("HARVESTS");
const COMPOUNDS: Symbol = symbol_short!("COMPOUNDS");

/// Amount added to `rewards` by each `harvest()`.
pub const REWARD_PER_HARVEST: i128 = 100;

#[contract]
pub struct AutoCompound;

#[contractimpl]
impl AutoCompound {
    /// Accrues a fixed reward into the vault. Permissionless.
    /// Returns the new `rewards` balance.
    pub fn harvest(env: Env) -> i128 {
        let rewards: i128 = env.storage().instance().get(&REWARDS).unwrap_or(0);
        let new_rewards = rewards.saturating_add(REWARD_PER_HARVEST);
        env.storage().instance().set(&REWARDS, &new_rewards);
        let count: u32 = env.storage().instance().get(&HARVESTS).unwrap_or(0);
        env.storage().instance().set(&HARVESTS, &(count + 1));
        env.storage().instance().extend_ttl(100_000, 500_000);
        new_rewards
    }

    /// Rolls all accrued rewards into principal. Permissionless.
    /// Returns the new `principal` balance.
    pub fn compound(env: Env) -> i128 {
        let rewards: i128 = env.storage().instance().get(&REWARDS).unwrap_or(0);
        let principal: i128 = env.storage().instance().get(&PRINCIPAL).unwrap_or(0);
        let new_principal = principal.saturating_add(rewards);
        env.storage().instance().set(&PRINCIPAL, &new_principal);
        env.storage().instance().set(&REWARDS, &0i128);
        let count: u32 = env.storage().instance().get(&COMPOUNDS).unwrap_or(0);
        env.storage().instance().set(&COMPOUNDS, &(count + 1));
        env.storage().instance().extend_ttl(100_000, 500_000);
        new_principal
    }

    pub fn principal(env: Env) -> i128 {
        env.storage().instance().get(&PRINCIPAL).unwrap_or(0)
    }

    pub fn rewards(env: Env) -> i128 {
        env.storage().instance().get(&REWARDS).unwrap_or(0)
    }

    pub fn harvest_count(env: Env) -> u32 {
        env.storage().instance().get(&HARVESTS).unwrap_or(0)
    }

    pub fn compound_count(env: Env) -> u32 {
        env.storage().instance().get(&COMPOUNDS).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    use super::{AutoCompound, AutoCompoundClient, REWARD_PER_HARVEST};
    use soroban_sdk::{vec, Env};
    use sorocron_testkit::{Harness, JobParamsExt};

    #[test]
    fn vault_logic_direct() {
        // Sanity check of the vault itself, no registry involved.
        let env = Env::default();
        let client = AutoCompoundClient::new(&env, &env.register(AutoCompound, ()));
        assert_eq!(client.principal(), 0);
        assert_eq!(client.rewards(), 0);
        assert_eq!(client.harvest(), REWARD_PER_HARVEST);
        assert_eq!(client.rewards(), REWARD_PER_HARVEST);
        assert_eq!(client.harvest(), 2 * REWARD_PER_HARVEST);
        assert_eq!(client.compound(), 2 * REWARD_PER_HARVEST);
        assert_eq!(client.principal(), 2 * REWARD_PER_HARVEST);
        assert_eq!(client.rewards(), 0);
        assert_eq!(client.harvest_count(), 2);
        assert_eq!(client.compound_count(), 1);
    }

    #[test]
    fn compound_runs_once_per_harvest() {
        let h = Harness::new();
        let vault_id = h.env.register(AutoCompound, ());
        let vault = AutoCompoundClient::new(&h.env, &vault_id);

        // Leader: harvest every 60s. Follower: compound, bound via `after`.
        let harvest = h.schedule(&vault_id, "harvest", vec![&h.env], 60);
        let p = h
            .params(&vault_id, "compound", vec![&h.env], 60)
            .after(harvest);
        let compound = h.create(&p);

        // Before any harvest, compound is blocked by its leader.
        let _ = h.cron.try_execute(&h.keeper, &compound);
        assert_eq!(vault.compound_count(), 0, "compound ran before harvest");

        // Round 1: harvest, then compound.
        h.run(harvest);
        h.run(compound);
        assert_eq!((vault.harvest_count(), vault.compound_count()), (1, 1));
        assert_eq!(vault.principal(), REWARD_PER_HARVEST);

        // Time passes so compound's own interval is satisfied, but harvest has
        // not run again: `after` still blocks compound.
        h.advance(60);
        let _ = h.cron.try_execute(&h.keeper, &compound);
        assert_eq!(
            vault.compound_count(),
            1,
            "compound ran twice for one harvest"
        );

        // Round 2: another harvest unlocks exactly one more compound.
        h.run(harvest);
        h.run(compound);
        assert_eq!((vault.harvest_count(), vault.compound_count()), (2, 2));
        assert_eq!(vault.principal(), 2 * REWARD_PER_HARVEST);
    }
}
