# subscription

Recurring payments pulled from a SEP-41 allowance. `charge(subscriber)` takes
one payment per billing period, at most once per period; subscribers can stop
at any time by lowering their allowance or calling `cancel`. The contract is
its own resolver after `bind_job(subscriber, job_id)`.

## Constructor

`(merchant: Address, token: Address, price: i128, period: u64)`

## Schedule it

```rust
let h = Harness::new();
let sub_id = h.env.register(Subscription, (&h.owner, &token_id, 10_000_000i128, 86_400u64));
let sub = SubscriptionClient::new(&h.env, &sub_id);
let subscriber = h.funded_account();

sub.subscribe(&subscriber);
let mut p = h.params(&sub_id, "charge",
    vec![&h.env, subscriber.into_val(&h.env)], 86_400);
p.resolver = Some(sub_id);
let job = h.create(&p);
sub.bind_job(&subscriber, &job);
```

Back to the [examples index](../README.md).
