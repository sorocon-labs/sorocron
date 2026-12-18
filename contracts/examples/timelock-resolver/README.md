# timelock-resolver

Opens a job only inside a governance proposal's execution window. Register
each passed proposal with its ETA and window, bind it to the job that calls
`execute(proposal)`, and use this contract as that job's resolver. The job
is due from the proposal's ETA until its window closes.

## Constructor

`(admin: Address)`

## Attach it to a job

```rust
let h = Harness::new();
let resolver_id = h.env.register(TimelockResolver, (&h.admin,));
let proposal: BytesN<32> = /* from your governor */;
resolver.register(&proposal, &eta, &window);

let mut p = h.params(&governor_id, "execute",
    vec![&h.env, proposal.into_val(&h.env)], 3_600);
p.resolver = Some(resolver_id);
let job = h.create(&p);
resolver.bind(&job, &proposal);
```

Back to the [examples index](../README.md).
