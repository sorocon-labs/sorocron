# self-extending

Contract that keeps its own persistent storage alive. `extend_ttl()` bumps
the TTL of every entry the contract owns, so a daily SoroCron job can keep
data that must never be archived from being swept up by Stellar.

For contracts with only instance storage, use the
[TTL Guardian](../../ttl-guardian) instead.

## Constructor

`(admin: Address)`

## Schedule it

```rust
let h = Harness::new();
let store_id = h.env.register(SelfExtending, (&h.admin,));
let job = h.schedule(&store_id, "extend_ttl", vec![&h.env], 86_400);
```

Back to the [examples index](../README.md).
