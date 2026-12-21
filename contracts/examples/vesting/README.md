# vesting

Linear and cliff token vesting. `release_vested(beneficiary)` pays out the
newly unlocked tokens; the contract is also its own resolver (`should_run`)
after `watch(job_id, beneficiary)`, so keepers only pay for runs that actually
have something to release.

## Constructor

`(admin: Address, token: Address)`

## Schedule it

```rust
let h = Harness::new();
let vesting_id = h
    .env
    .register(VestingContract, (h.owner.clone(), h.token.address.clone()));
let vesting = VestingContractClient::new(&h.env, &vesting_id);
let beneficiary = Address::generate(&h.env);
let start = h.env.ledger().timestamp();
vesting.create_schedule(
    &beneficiary,
    &1_000_000,
    &start,
    &86_400,
    &(10 * 86_400),
    &false,
);

let mut p = h.params(
    &vesting_id,
    "release_vested",
    vec![&h.env, beneficiary.into_val(&h.env)],
    86_400, // daily
);
p.resolver = Some(vesting_id);
let job = h.create(&p);
vesting.watch(&job, &beneficiary);
```

Back to the [examples index](../README.md).
