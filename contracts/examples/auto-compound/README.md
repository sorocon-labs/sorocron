# auto-compound

Auto-compounding vault with two permissionless functions chained through
SoroCron's `after` link:

- `harvest()` accrues a fixed reward into the vault's `rewards` bucket.
- `compound()` rolls those rewards into `principal`.

Schedule `harvest` on an interval and `compound` with `after: Some(harvest)`.
The registry then runs `compound` **exactly once per `harvest`** — never more,
never less.

## Constructor

None. Register with `h.env.register(AutoCompound, ())`.

## Schedule it

```rust
let h = Harness::new();
let vault_id = h.env.register(AutoCompound, ());

let harvest = h.schedule(&vault_id, "harvest", vec![&h.env], 60);
let mut p = h.params(&vault_id, "compound", vec![&h.env], 60);
p.after = Some(harvest);
let compound = h.create(&p);

h.run(harvest);     // rewards += 100
h.run(compound);    // principal += 100, rewards = 0
```

For a step-by-step walk-through on testnet with the CLI, including what the
follower does when the leader is paused, unfunded or cancelled, see the
[chaining tutorial](../../../docs/tutorials/chaining.md).

Back to the [examples index](../README.md).
