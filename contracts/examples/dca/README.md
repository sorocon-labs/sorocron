# dca

Dollar-cost averaging vault. `swap_tranche()` swaps a fixed amount of the
sell token for the buy token through a Soroswap-compatible router. The
contract is its own resolver (`should_run`), so the job only runs when a
tranche is due and the price meets `min_price`.

See the [DCA walkthrough](../../../docs/tutorials/dca.md).

## Constructor

`(owner, router, sell_token, buy_token, amount_per_swap, interval, max_swaps, min_price)`

## Schedule it

```rust
let h = Harness::new();
let vault_id = h.env.register(DcaVault, (
    &owner, &router, &sell, &buy,
    100_000_000i128, 86_400u64, 30u32, 0i128,
));
let mut p = h.params(&vault_id, "swap_tranche", vec![&h.env], 86_400);
p.resolver = Some(vault_id);
let job = h.create(&p);
```

Back to the [examples index](../README.md).
