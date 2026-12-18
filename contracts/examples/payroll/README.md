# payroll

Batch payroll: an employer funds the contract with a SEP-41 token and sets a
list of `(recipient, amount)` pairs. A monthly job calls `pay()`, which sends
every recipient their amount in one run.

The contract guards itself:

- **At most one pay per period.** `last_paid` and `period` gate `pay()`, so a
  late or repeated keeper can't double-bill the employer.
- **No partial payrolls.** If the contract's balance can't cover the whole
  list, `pay()` reverts and nobody gets paid.
- **Bounded recipients.** `MAX_RECIPIENTS = 20` keeps one run within a
  transaction's resource limits.
- **The contract is its own resolver.** `should_run` returns `true` only once
  the period has elapsed, so keepers don't waste fees on no-op runs.

## Constructor

`(employer: Address, token: Address, period: u64)`

## Schedule it

```rust
let h = Harness::new();
let payroll_id = h.env.register(Payroll, (&h.owner, &token_id, 2_592_000u64));
let payroll = PayrollClient::new(&h.env, &payroll_id);

payroll.set_recipients(&vec![
    &h.env,
    Recipient { address: alice, amount: ONE_TOKEN },
    Recipient { address: bob,   amount: 2 * ONE_TOKEN },
]);
h.sac.mint(&payroll_id, &(10 * ONE_TOKEN));

let mut p = h.params(&payroll_id, "pay", vec![&h.env], 2_592_000);
p.resolver = Some(payroll_id);
let job = h.create(&p);
```

Back to the [examples index](../README.md).
