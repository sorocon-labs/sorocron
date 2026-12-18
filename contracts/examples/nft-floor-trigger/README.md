# nft-floor-trigger

Runs a job while an NFT collection's floor is strictly below a threshold and
the floor-price index's data is fresh (within `max_age`). The index can be
any contract exposing `floor_price(collection) -> Option<FloorPrice>`.

## Constructor

`(admin: Address, trigger: Trigger)`

`Trigger` = `{ collection: Address, index: Address, threshold: i128, max_age: u64 }`

## Attach it to a job

```rust
let h = Harness::new();
let trig = Trigger { collection: coll_id, index: idx_id, threshold: 500i128, max_age: 600u64 };
let nft_id = h.env.register(NftFloorTrigger, (&h.admin, trig));
let mut p = h.params(&pool_id, "sweep_floor", vec![&h.env], 300);
p.resolver = Some(nft_id);
let job = h.create(&p);
```

Back to the [examples index](../README.md).
