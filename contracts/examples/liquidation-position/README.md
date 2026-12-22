# liquidation-position

Minimal lending position that SoroCron keepers liquidate once its health factor
drops below 1. `liquidate()` re-checks fresh [Reflector](https://reflector.network)
oracle prices on-chain against `threshold_bps` and marks the position closed;
prices older than `max_age` seconds are ignored so a stalled feed cannot
trigger a liquidation. The contract is also its own resolver (`should_run`), so
keepers only run it while the position is liquidatable.

See the [liquidation tutorial](../../../docs/tutorials/liquidation.md).

## Constructor

`(oracle: Address, collateral_asset: Asset, debt_asset: Asset, max_age: u64, threshold_bps: u32)`

## Schedule it

```rust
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
```

Back to the [examples index](../README.md).
