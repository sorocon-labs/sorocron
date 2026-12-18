# rebalance-resolver

Runs a job once a pool's reserve ratio drifts past `threshold_bps` from its
target. Reads `get_reserves() -> (i128, i128)` from any Soroswap-compatible
pair; the ratio is `reserve0 / reserve1`, scaled by `RATIO_SCALE`.

## Constructor

`(admin: Address, target: Target)`

`Target` = `{ pair: Address, ratio: i128, threshold_bps: u32 }`

## Attach it to a job

```rust
let h = Harness::new();
let target = Target { pair: pair_id, ratio: 10_000_000, threshold_bps: 500 };
let reb_id = h.env.register(RebalanceResolver, (&h.admin, target));
let mut p = h.params(&vault_id, "rebalance", vec![&h.env], 60);
p.resolver = Some(reb_id);
let job = h.create(&p);
```

Back to the [examples index](../README.md).
