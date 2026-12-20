# flag-resolver

Admin-controlled on/off switch. `should_run` returns `true` while the admin
has set the flag with `set_ready(true)`. Handy for demos and integration
tests where you want a job that only runs on command.

There are two switches: a **global** flag set with `set_ready(ready)` and a
**per-job** flag set with `set_ready_for(job_id, ready)`. A per-job flag takes
precedence over the global one, so you can open the global switch and close
one job, or close the global switch and open one job. Both setters are
admin-only.

## Constructor

`(admin: Address)`

## Attach it to a job

```rust
let h = Harness::new();
let flag_id = h.env.register(FlagResolver, (&h.admin,));
let mut p = h.params(&target_id, "hit", vec![&h.env], 60);
p.resolver = Some(flag_id);
let job = h.create(&p);

flag.set_ready(&true);            // every job using this resolver runs
flag.set_ready_for(&job, &false); // ...except this one
flag.set_ready(&false);           // back to off everywhere
flag.set_ready_for(&job, &true);  // ...except this one still runs
```

Back to the [examples index](../README.md).
