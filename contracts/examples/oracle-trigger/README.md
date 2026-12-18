# oracle-trigger

Pushed-price trigger. `update_price(price)` feeds a price with the current
timestamp; `should_run` is `true` once the price crosses the threshold, and
only if the pushed price is no older than `max_age`.

## Constructor

`(admin: Address, threshold_price: i128, trigger_below: bool, max_age: u64)`

## Attach it to a job

```rust
let h = Harness::new();
let trig_id = h.env.register(OracleTrigger, (&h.admin, 100i128, true, 600u64));
let mut p = h.params(&target_id, "liquidate", vec![&h.env], 60);
p.resolver = Some(trig_id);
let job = h.create(&p);

trig.update_price(&50);   // below 100 → now h.run(job) succeeds
```

Back to the [examples index](../README.md).
