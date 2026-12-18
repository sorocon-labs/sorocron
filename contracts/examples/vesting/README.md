# vesting

Linear and cliff token vesting. `release_vested(beneficiary)` pays out the
newly unlocked tokens; the contract is also its own resolver (`should_run_for`),
so keepers only pay for runs that actually have something to release.

## Constructor

`(admin: Address, token: Address)`

## Schedule it

```rust
let h = Harness::new();
let vesting_id = h.env.register(Vesting, (&h.admin, &token_id));
let beneficiary = h.funded_account();

let mut p = h.params(
    &vesting_id,
    "release_vested",
    vec![&h.env, beneficiary.into_val(&h.env)],
    86_400, // daily
);
p.resolver = Some(vesting_id);
let job = h.create(&p);
```

Back to the [examples index](../README.md).
