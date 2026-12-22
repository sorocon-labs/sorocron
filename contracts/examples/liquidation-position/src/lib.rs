#![no_std]
//! # Liquidation position
//!
//! A minimal lending position that SoroCron keepers liquidate the moment
//! its health factor falls below 1. The contract is its own resolver:
//! `should_run` reads a Reflector oracle and returns `true` while the
//! position is liquidatable, and `liquidate` is the target call that
//! marks it closed.
//!
//! ```text
//! resolver: <this contract>    (reads Reflector prices)
//! target:   <this contract>, function: liquidate, args: []
//! schedule: every 60s
//! ```
//!
//! Health factor = `(collateral * collateral_price * threshold_bps) /
//! (debt * debt_price * 10_000)`. Below 1 means liquidatable. A price
//! older than `max_age` seconds is treated as unknown, so a stalled
//! oracle never triggers a liquidation.

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, Address,
    Env, Symbol,
};

/// Reflector's asset identifier.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// Reflector's price record.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// The part of Reflector's SEP-40 interface this example uses.
#[allow(dead_code)]
#[contractclient(name = "ReflectorClient")]
pub trait Reflector {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn decimals(env: Env) -> u32;
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotLiquidatable = 1,
    AlreadyLiquidated = 2,
    OracleUnavailable = 3,
    PositionAlreadyExists = 4,
    NoPosition = 5,
}

/// Published by `open` when a new position is registered.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PositionOpened {
    #[topic]
    pub owner: Address,
    pub collateral: i128,
    pub debt: i128,
}

/// Published by `liquidate` when a position is marked liquidated.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PositionLiquidated {
    #[topic]
    pub owner: Address,
    pub collateral_price: i128,
    pub debt_price: i128,
    pub health_factor: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub oracle: Address,
    pub collateral_asset: Asset,
    pub debt_asset: Asset,
    /// Ignore prices older than this many seconds.
    pub max_age: u64,
    /// Liquidation threshold as basis points (8000 = 80%).
    pub threshold_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Position {
    pub owner: Address,
    pub collateral: i128,
    pub debt: i128,
    pub liquidated: bool,
}

#[contracttype]
enum Key {
    Config,
    Position,
}

#[contract]
pub struct LiquidationPosition;

#[contractimpl]
impl LiquidationPosition {
    pub fn __constructor(
        env: Env,
        oracle: Address,
        collateral_asset: Asset,
        debt_asset: Asset,
        max_age: u64,
        threshold_bps: u32,
    ) {
        let config = Config {
            oracle,
            collateral_asset,
            debt_asset,
            max_age,
            threshold_bps,
        };
        env.storage().instance().set(&Key::Config, &config);
    }

    /// Opens the single position this contract tracks. Only one per contract;
    /// liquidations are permissionless (that's the point), so anyone running a
    /// keeper can trigger `liquidate` when `should_run` says yes.
    pub fn open(env: Env, owner: Address, collateral: i128, debt: i128) -> Result<(), Error> {
        owner.require_auth();
        if env.storage().instance().has(&Key::Position) {
            return Err(Error::PositionAlreadyExists);
        }
        env.storage().instance().set(
            &Key::Position,
            &Position {
                owner: owner.clone(),
                collateral,
                debt,
                liquidated: false,
            },
        );
        PositionOpened {
            owner,
            collateral,
            debt,
        }
        .publish(&env);
        Ok(())
    }

    pub fn position(env: Env) -> Option<Position> {
        env.storage().instance().get(&Key::Position)
    }

    /// Health factor scaled by 1_000_000 (1.0 == 1_000_000). `None` if the
    /// oracle is stale, missing, or the ratio would overflow.
    pub fn health_factor(env: Env) -> Option<i128> {
        let config: Config = env.storage().instance().get(&Key::Config)?;
        let position: Position = env.storage().instance().get(&Key::Position)?;
        let cp = fresh_price(&env, &config, &config.collateral_asset)?;
        let dp = fresh_price(&env, &config, &config.debt_asset)?;
        if position.debt == 0 {
            return Some(i128::MAX);
        }
        let num = position
            .collateral
            .checked_mul(cp)?
            .checked_mul(config.threshold_bps as i128)?;
        let den = position.debt.checked_mul(dp)?.checked_mul(10_000)?;
        if den == 0 {
            return None;
        }
        num.checked_mul(1_000_000)?.checked_div(den)
    }

    /// SoroCron resolver: `true` only when the position is liquidatable and
    /// both oracle prices are fresh. A stale, missing or broken oracle, a
    /// missing position, or an already-liquidated position all answer `false`.
    pub fn should_run(env: Env, _job_id: u64) -> bool {
        let Some(config) = env.storage().instance().get::<_, Config>(&Key::Config) else {
            return false;
        };
        let Some(position) = env.storage().instance().get::<_, Position>(&Key::Position) else {
            return false;
        };
        if position.liquidated {
            return false;
        }
        let (Some(cp), Some(dp)) = (
            fresh_price(&env, &config, &config.collateral_asset),
            fresh_price(&env, &config, &config.debt_asset),
        ) else {
            return false;
        };
        liquidatable_by(&position, &config, cp, dp)
    }

    /// Re-checks the health factor on-chain and marks the position liquidated.
    /// Idempotent: a second call fails with `AlreadyLiquidated`. A healthy
    /// position fails with `NotLiquidatable`; a stale oracle with
    /// `OracleUnavailable`.
    pub fn liquidate(env: Env) -> Result<(), Error> {
        let config: Config = env
            .storage()
            .instance()
            .get(&Key::Config)
            .ok_or(Error::NoPosition)?;
        let mut position: Position = env
            .storage()
            .instance()
            .get(&Key::Position)
            .ok_or(Error::NoPosition)?;
        if position.liquidated {
            return Err(Error::AlreadyLiquidated);
        }
        let cp =
            fresh_price(&env, &config, &config.collateral_asset).ok_or(Error::OracleUnavailable)?;
        let dp = fresh_price(&env, &config, &config.debt_asset).ok_or(Error::OracleUnavailable)?;
        if !liquidatable_by(&position, &config, cp, dp) {
            return Err(Error::NotLiquidatable);
        }
        // Compute health factor for the event (scaled by 1_000_000).
        let hf = if position.debt == 0 {
            i128::MAX
        } else {
            let num = position
                .collateral
                .checked_mul(cp)
                .and_then(|v| v.checked_mul(config.threshold_bps as i128))
                .and_then(|v| v.checked_mul(1_000_000));
            let den = position
                .debt
                .checked_mul(dp)
                .and_then(|v| v.checked_mul(10_000));
            match (num, den) {
                (Some(n), Some(d)) if d != 0 => n / d,
                _ => 0,
            }
        };
        position.liquidated = true;
        env.storage().instance().set(&Key::Position, &position);
        PositionLiquidated {
            owner: position.owner,
            collateral_price: cp,
            debt_price: dp,
            health_factor: hf,
        }
        .publish(&env);
        Ok(())
    }
}

fn fresh_price(env: &Env, config: &Config, asset: &Asset) -> Option<i128> {
    let data = ReflectorClient::new(env, &config.oracle)
        .try_lastprice(asset)
        .ok()?
        .ok()??;
    let age = env.ledger().timestamp().saturating_sub(data.timestamp);
    (age <= config.max_age).then_some(data.price)
}

fn liquidatable_by(position: &Position, config: &Config, cp: i128, dp: i128) -> bool {
    if position.debt == 0 {
        return false;
    }
    let (Some(num), Some(den)) = (
        position
            .collateral
            .checked_mul(cp)
            .and_then(|v| v.checked_mul(config.threshold_bps as i128)),
        position
            .debt
            .checked_mul(dp)
            .and_then(|v| v.checked_mul(10_000)),
    ) else {
        return false;
    };
    num < den
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Events as _},
        vec, Address, Event,
    };
    use sorocron_testkit::Harness;

    /// Reflector stand-in with per-asset prices.
    #[contract]
    pub struct MockOracle;

    #[contracttype]
    enum OKey {
        Price(Symbol),
    }

    #[contractimpl]
    impl MockOracle {
        pub fn set(env: Env, asset: Symbol, price: i128, timestamp: u64) {
            env.storage()
                .instance()
                .set(&OKey::Price(asset), &PriceData { price, timestamp });
        }

        pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
            match asset {
                Asset::Other(s) => env.storage().instance().get(&OKey::Price(s)),
                Asset::Stellar(_) => None,
            }
        }

        pub fn decimals(_env: Env) -> u32 {
            14
        }
    }

    const ONE: i128 = 100_000_000_000_000; // 1.0 with 14 decimals
    const MAX_AGE: u64 = 600;
    const THRESHOLD_BPS: u32 = 8000;

    fn setup(
        h: &Harness,
    ) -> (
        MockOracleClient<'static>,
        LiquidationPositionClient<'static>,
    ) {
        let oracle = MockOracleClient::new(&h.env, &h.env.register(MockOracle, ()));
        let position = LiquidationPositionClient::new(
            &h.env,
            &h.env.register(
                LiquidationPosition,
                (
                    oracle.address.clone(),
                    Asset::Other(Symbol::new(&h.env, "XLM")),
                    Asset::Other(Symbol::new(&h.env, "USDC")),
                    MAX_AGE,
                    THRESHOLD_BPS,
                ),
            ),
        );
        (oracle, position)
    }

    #[test]
    fn healthy_position_does_not_trigger() {
        let h = Harness::new();
        let (oracle, position) = setup(&h);
        let now = h.env.ledger().timestamp();
        let owner = Address::generate(&h.env);

        position.open(&owner, &1_000_000_000, &500_000_000);
        oracle.set(&Symbol::new(&h.env, "XLM"), &ONE, &now);
        oracle.set(&Symbol::new(&h.env, "USDC"), &ONE, &now);

        // HF = (100 * 8000) / (50 * 10000) = 1.6 → healthy
        assert!(!position.should_run(&0));
    }

    #[test]
    fn unhealthy_position_triggers_with_fresh_prices() {
        let h = Harness::new();
        let (oracle, position) = setup(&h);
        let now = h.env.ledger().timestamp();
        let owner = Address::generate(&h.env);

        position.open(&owner, &1_000_000_000, &500_000_000);
        oracle.set(&Symbol::new(&h.env, "XLM"), &(ONE / 2), &now);
        oracle.set(&Symbol::new(&h.env, "USDC"), &ONE, &now);

        // HF = (100 * 0.5 * 8000) / (50 * 10000) = 0.8 → liquidatable
        assert!(position.should_run(&0));
    }

    #[test]
    fn stale_oracle_never_triggers() {
        let h = Harness::new();
        let (oracle, position) = setup(&h);
        let now = h.env.ledger().timestamp();
        let owner = Address::generate(&h.env);

        position.open(&owner, &1_000_000_000, &500_000_000);
        // XLM is at the liquidatable price, but the timestamp is stale.
        oracle.set(
            &Symbol::new(&h.env, "XLM"),
            &(ONE / 2),
            &(now - MAX_AGE - 1),
        );
        oracle.set(&Symbol::new(&h.env, "USDC"), &ONE, &now);

        assert!(!position.should_run(&0));
        assert_eq!(position.health_factor(), None);
    }

    #[test]
    fn liquidate_rejects_healthy_position() {
        let h = Harness::new();
        let (oracle, position) = setup(&h);
        let now = h.env.ledger().timestamp();
        let owner = Address::generate(&h.env);

        position.open(&owner, &1_000_000_000, &500_000_000);
        oracle.set(&Symbol::new(&h.env, "XLM"), &ONE, &now);
        oracle.set(&Symbol::new(&h.env, "USDC"), &ONE, &now);

        assert_eq!(position.try_liquidate(), Err(Ok(Error::NotLiquidatable)));
    }

    #[test]
    fn cannot_liquidate_twice() {
        let h = Harness::new();
        let (oracle, position) = setup(&h);
        let now = h.env.ledger().timestamp();
        let owner = Address::generate(&h.env);

        position.open(&owner, &1_000_000_000, &500_000_000);
        oracle.set(&Symbol::new(&h.env, "XLM"), &(ONE / 2), &now);
        oracle.set(&Symbol::new(&h.env, "USDC"), &ONE, &now);

        position.liquidate();
        assert_eq!(position.try_liquidate(), Err(Ok(Error::AlreadyLiquidated)));
    }

    #[test]
    fn job_liquidates_position_through_registry() {
        let h = Harness::new();
        let (oracle, position) = setup(&h);
        let now = h.env.ledger().timestamp();
        let owner = Address::generate(&h.env);

        position.open(&owner, &1_000_000_000, &500_000_000);
        oracle.set(&Symbol::new(&h.env, "XLM"), &ONE, &now);
        oracle.set(&Symbol::new(&h.env, "USDC"), &ONE, &now);

        let mut params = h.params(&position.address, "liquidate", vec![&h.env], 60);
        params.resolver = Some(position.address.clone());
        let job = h.create(&params);

        // Healthy: not due.
        assert!(!h.is_due(job));

        // Price drops: the resolver now says yes.
        oracle.set(&Symbol::new(&h.env, "XLM"), &(ONE / 2), &now);
        assert!(h.is_due(job));

        // Keeper runs, position liquidated, job no longer due.
        h.run(job);
        assert!(position.position().unwrap().liquidated);
        assert!(!h.is_due(job), "already liquidated, not due again");
    }

    #[test]
    fn readme_snippet_compiles_and_schedules_liquidation() {
        let h = Harness::new();
        let oracle = MockOracleClient::new(&h.env, &h.env.register(MockOracle, ()));
        let position_id = h.env.register(
            LiquidationPosition,
            (
                oracle.address.clone(),
                Asset::Other(Symbol::new(&h.env, "XLM")),
                Asset::Other(Symbol::new(&h.env, "USDC")),
                600u64,
                8000u32,
            ),
        );
        let position = LiquidationPositionClient::new(&h.env, &position_id);
        position.open(&h.owner, &1_000_000_000, &500_000_000);

        let mut p = h.params(&position_id, "liquidate", vec![&h.env], 60);
        p.resolver = Some(position_id);
        let job = h.create(&p);

        assert!(!h.is_due(job));
        let now = h.env.ledger().timestamp();
        oracle.set(&Symbol::new(&h.env, "XLM"), &(ONE / 2), &now);
        oracle.set(&Symbol::new(&h.env, "USDC"), &ONE, &now);
        assert!(h.is_due(job));
        h.run(job);
        assert!(position.position().unwrap().liquidated);
    }

    #[test]
    fn open_emits_position_opened_event() {
        let h = Harness::new();
        let (_, position) = setup(&h);
        let owner = Address::generate(&h.env);

        position.open(&owner, &1_000_000_000, &500_000_000);

        let events = h
            .env
            .events()
            .all()
            .filter_by_contract(&position.address)
            .events()
            .to_vec();
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0],
            PositionOpened {
                owner: owner.clone(),
                collateral: 1_000_000_000,
                debt: 500_000_000,
            }
            .to_xdr(&h.env, &position.address)
        );
    }

    #[test]
    fn liquidate_emits_position_liquidated_event_with_prices_and_health_factor() {
        let h = Harness::new();
        let (oracle, position) = setup(&h);
        let now = h.env.ledger().timestamp();
        let owner = Address::generate(&h.env);

        position.open(&owner, &1_000_000_000, &500_000_000);
        // Drop XLM to half → HF = (100 * 0.5 * 8000) / (50 * 10000) = 0.8
        // = 800_000 scaled by 1_000_000
        let cp = ONE / 2;
        let dp = ONE;
        oracle.set(&Symbol::new(&h.env, "XLM"), &cp, &now);
        oracle.set(&Symbol::new(&h.env, "USDC"), &dp, &now);

        position.liquidate();

        // env.events().all() reflects the events of the most recent invocation.
        // After liquidate(), the position contract emitted exactly one event.
        let events = h
            .env
            .events()
            .all()
            .filter_by_contract(&position.address)
            .events()
            .to_vec();
        assert_eq!(events.len(), 1);

        // HF = (collateral * cp * threshold_bps * 1_000_000) / (debt * dp * 10_000)
        //    = (1_000_000_000 * (ONE/2) * 8000 * 1_000_000) / (500_000_000 * ONE * 10_000)
        // Simplifies to 800_000 (0.8 × 1_000_000)
        let expected_hf = 800_000_i128;
        assert_eq!(
            events[0],
            PositionLiquidated {
                owner: owner.clone(),
                collateral_price: cp,
                debt_price: dp,
                health_factor: expected_hf,
            }
            .to_xdr(&h.env, &position.address)
        );
    }
}
