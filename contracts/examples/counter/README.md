# counter

Minimal SoroCron target: a permissionless counter. `increment(by)` adds `by`
to the stored value, so any keeper can call it on a schedule.

## Constructor

None. Register the contract with no arguments:

```rust
let counter_id = h.env.register(Counter, ());
```

## Schedule it

```rust
let h = Harness::new();
let counter_id = h.env.register(Counter, ());
let args = vec![&h.env, 1u32.into_val(&h.env)];
let job = h.schedule(&counter_id, "increment", args, 60);

h.run(job);       // count == 1
h.advance(60);
h.run(job);       // count == 2
```

Back to the [examples index](../README.md).
