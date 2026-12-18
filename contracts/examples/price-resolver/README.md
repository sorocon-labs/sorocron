# price-resolver

Runs a job while a [Reflector](https://reflector.network) oracle price is
above or below a threshold, and fresh (within `max_age`). The threshold is
in the oracle's own units (14 decimals on mainnet).

## Constructor

`(admin: Address, condition: Condition)`

`Condition` = `{ oracle, asset: Asset, threshold, direction: Direction, max_age }`

## Attach it to a job

```rust
let h = Harness::new();
let cond = Condition {
    oracle: reflector_id,
    asset: Asset::Other(symbol_short!("XLM")),
    threshold: 10_000_000_000_000,   // $0.10
    direction: Direction::Below,
    max_age: 600,
};
let price_id = h.env.register(PriceResolver, (&h.admin, cond));
let mut p = h.params(&target_id, "buy_the_dip", vec![&h.env], 300);
p.resolver = Some(price_id);
let job = h.create(&p);
```

Back to the [examples index](../README.md).
