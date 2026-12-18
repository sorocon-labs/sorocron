# timelock

DAO timelock auto-executor. `execute_ready()` runs every queued call whose
ETA has passed (up to `MAX_PER_RUN`). The timelock is its own resolver, so
the job only runs when something is ready; failed calls stay queued and are
retried until their grace period ends.

## Constructor

`(admin: Address, delay: u64, grace: u64)`

## Schedule it

```rust
let h = Harness::new();
let tl_id = h.env.register(Timelock, (&h.admin, 3_600u64, 86_400u64));
let tl = TimelockClient::new(&h.env, &tl_id);
// Queue a call; once its ETA passes, execute_ready will run it
tl.queue(&target_id, &Symbol::new(&h.env, "hit"), &vec![&h.env], &soon);

let mut p = h.params(&tl_id, "execute_ready", vec![&h.env], 3_600);
p.resolver = Some(tl_id);
let job = h.create(&p);
```

Back to the [examples index](../README.md).
