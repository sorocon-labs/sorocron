#![no_std]
//! # SoroCron Oracle Trigger Resolver Example
//!
//! State-dependent conditional resolver for SoroCron.
//! Evaluates asset prices or collateral health factors against configured thresholds.
//! SoroCron only executes associated jobs (such as liquidations, rebalances, or stop-loss orders)
//! when `should_run` evaluates to true.
//!
//! Each price is stored with the ledger time it was pushed. A price older than
//! `max_age` seconds never triggers, so a feed that stops updating cannot keep
//! firing jobs on a price from days ago.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, Env, Symbol,
};

const ADMIN: Symbol = symbol_short!("ADMIN");
const CONFIG: Symbol = symbol_short!("CONFIG");

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum OracleError {
    Unauthorized = 1,
    InvalidPrice = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TriggerConfig {
    pub current_price: i128,
    pub threshold_price: i128,
    pub trigger_below: bool,
    pub active: bool,
    /// Ledger timestamp of the last `update_price`, or of construction.
    pub updated_at: u64,
    /// Seconds a price stays usable; older prices never trigger.
    pub max_age: u64,
}

#[contract]
pub struct OracleTriggerResolver;

#[contractimpl]
impl OracleTriggerResolver {
    /// Initializes the trigger resolver with admin authority, the initial
    /// threshold and how many seconds a pushed price stays usable.
    pub fn __constructor(
        env: Env,
        admin: Address,
        threshold_price: i128,
        trigger_below: bool,
        max_age: u64,
    ) {
        if threshold_price <= 0 {
            panic!("threshold price must be positive");
        }
        if max_age == 0 {
            panic!("max age must be positive");
        }

        let config = TriggerConfig {
            current_price: threshold_price,
            threshold_price,
            trigger_below,
            active: true,
            updated_at: env.ledger().timestamp(),
            max_age,
        };

        env.storage().instance().set(&ADMIN, &admin);
        env.storage().instance().set(&CONFIG, &config);
        env.storage().instance().extend_ttl(100_000, 500_000);
    }

    /// Feeds a new price into the trigger resolver (simulating oracle update or relay).
    pub fn update_price(env: Env, price: i128) {
        let admin: Address = env.storage().instance().get(&ADMIN).expect("admin not set");
        admin.require_auth();

        if price <= 0 {
            panic!("price must be positive");
        }

        let mut config: TriggerConfig = env
            .storage()
            .instance()
            .get(&CONFIG)
            .expect("config not set");
        config.current_price = price;
        config.updated_at = env.ledger().timestamp();
        env.storage().instance().set(&CONFIG, &config);
        env.storage().instance().extend_ttl(100_000, 500_000);
    }

    /// Updates the threshold and trigger condition.
    pub fn set_threshold(env: Env, threshold_price: i128, trigger_below: bool) {
        let admin: Address = env.storage().instance().get(&ADMIN).expect("admin not set");
        admin.require_auth();

        if threshold_price <= 0 {
            panic!("threshold price must be positive");
        }

        let mut config: TriggerConfig = env
            .storage()
            .instance()
            .get(&CONFIG)
            .expect("config not set");
        config.threshold_price = threshold_price;
        config.trigger_below = trigger_below;
        env.storage().instance().set(&CONFIG, &config);
        env.storage().instance().extend_ttl(100_000, 500_000);
    }

    /// Changes how many seconds a pushed price stays usable.
    pub fn set_max_age(env: Env, max_age: u64) {
        let admin: Address = env.storage().instance().get(&ADMIN).expect("admin not set");
        admin.require_auth();

        if max_age == 0 {
            panic!("max age must be positive");
        }

        let mut config: TriggerConfig = env
            .storage()
            .instance()
            .get(&CONFIG)
            .expect("config not set");
        config.max_age = max_age;
        env.storage().instance().set(&CONFIG, &config);
        env.storage().instance().extend_ttl(100_000, 500_000);
    }

    /// SoroCron Resolver interface: called by SoroCron registry before executing a job.
    pub fn should_run(env: Env, _job_id: u64) -> bool {
        let config: TriggerConfig = match env.storage().instance().get(&CONFIG) {
            Some(c) => c,
            None => return false,
        };

        if !config.active {
            return false;
        }

        let age = env.ledger().timestamp().saturating_sub(config.updated_at);
        if age > config.max_age {
            return false;
        }

        if config.trigger_below {
            config.current_price <= config.threshold_price
        } else {
            config.current_price >= config.threshold_price
        }
    }

    /// Returns current configuration and price.
    pub fn get_config(env: Env) -> TriggerConfig {
        env.storage()
            .instance()
            .get(&CONFIG)
            .expect("config not set")
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        Address, Env,
    };

    const MAX_AGE: u64 = 600;

    #[test]
    fn test_oracle_trigger_below_threshold() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);

        // Trigger when price <= 100 (e.g. liquidation condition)
        let contract_id = env.register(
            OracleTriggerResolver,
            (admin.clone(), 100i128, true, MAX_AGE),
        );
        let client = OracleTriggerResolverClient::new(&env, &contract_id);

        // At 100, trigger_below is satisfied
        assert!(client.should_run(&1));

        // Price goes up to 150 (healthy) -> should not run
        client.update_price(&150);
        assert!(!client.should_run(&1));

        // Price drops to 90 -> should trigger
        client.update_price(&90);
        assert!(client.should_run(&1));
    }

    #[test]
    fn test_oracle_trigger_above_threshold() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);

        // Trigger when price >= 200 (e.g. take-profit or rebalance)
        let contract_id = env.register(
            OracleTriggerResolver,
            (admin.clone(), 200i128, false, MAX_AGE),
        );
        let client = OracleTriggerResolverClient::new(&env, &contract_id);

        client.update_price(&180);
        assert!(!client.should_run(&1));

        client.update_price(&220);
        assert!(client.should_run(&1));
    }

    #[test]
    fn test_stale_price_never_triggers() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        let admin = Address::generate(&env);
        let contract_id = env.register(
            OracleTriggerResolver,
            (admin.clone(), 100i128, true, MAX_AGE),
        );
        let client = OracleTriggerResolverClient::new(&env, &contract_id);

        client.update_price(&90);
        assert!(client.should_run(&1));
        assert_eq!(client.get_config().updated_at, 1_000_000);

        // Still usable at exactly max_age seconds old.
        env.ledger().set_timestamp(1_000_000 + MAX_AGE);
        assert!(client.should_run(&1));

        // One second later the price is stale, however low it is.
        env.ledger().set_timestamp(1_000_000 + MAX_AGE + 1);
        assert!(!client.should_run(&1));

        // A fresh push makes it usable again.
        client.update_price(&90);
        assert!(client.should_run(&1));
    }

    #[test]
    fn test_set_max_age() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let contract_id = env.register(
            OracleTriggerResolver,
            (admin.clone(), 100i128, true, MAX_AGE),
        );
        let client = OracleTriggerResolverClient::new(&env, &contract_id);

        client.update_price(&90);
        env.ledger()
            .set_timestamp(env.ledger().timestamp() + MAX_AGE + 1);
        assert!(!client.should_run(&1));

        client.set_max_age(&(MAX_AGE * 2));
        assert_eq!(client.get_config().max_age, MAX_AGE * 2);
        assert!(client.should_run(&1));
    }

    #[test]
    #[should_panic(expected = "max age must be positive")]
    fn test_zero_max_age_is_rejected() {
        let env = Env::default();
        let admin = Address::generate(&env);
        env.register(OracleTriggerResolver, (admin, 100i128, true, 0u64));
    }
}
