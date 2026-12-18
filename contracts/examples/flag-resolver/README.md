# flag-resolver

Admin-controlled on/off switch. `should_run` returns `true` while the admin
has set the flag with `set_ready(true)`. Handy for demos and integration
tests where you want a job that only runs on command.

## Constructor

`(admin: Address)`

## Attach it to a job

```rust
let h = Harness::new();
let flag_id = h.env.register(FlagResolver, (&h.admin,));
let mut p = h.params(&target_id, "hit", vec![&h.env], 60);
p.resolver = Some(flag_id);
let job = h.create(&p);

flag.set_ready(&true);   // now h.run(job) succeeds
```

Back to the [examples index](../README.md).
