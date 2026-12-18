# limit-order

Sell `amount_in` of one token for at least `min_amount_out` of another.
`fill()` executes through a Soroswap-compatible router once the market pays
the limit. The order is its own resolver (`should_run`), so keepers only run
it when the price is good.

See the [limit-order tutorial](../../../docs/tutorials/limit-order.md).

## Constructor

`(owner, router, sell_token, buy_token, amount_in, min_amount_out, expires_at)`

## Schedule it

```rust
let h = Harness::new();
let order_id = h.env.register(LimitOrder, (
    &owner, &router, &sell, &buy,
    1_000_000_000i128, 500_000i128, 0u64,
));
let mut p = h.params(&order_id, "fill", vec![&h.env], 60);
p.resolver = Some(order_id);
let job = h.create(&p);
```

Back to the [examples index](../README.md).
