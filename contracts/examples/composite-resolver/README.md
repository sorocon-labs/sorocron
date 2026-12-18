# composite-resolver

Combines other resolvers: `All` runs when every sub-resolver agrees (AND),
`Any` runs when at least one does (OR). Sub-resolvers are called through
`try_invoke_contract`, so a broken one counts as `false` instead of failing
the whole check. Composite resolvers can be nested.

## Constructor

`(admin: Address, mode: Mode, resolvers: Vec<Address>)`

`Mode` = `All | Any`; sub-resolvers are capped to keep each check within
resource limits.

## Attach it to a job

```rust
let h = Harness::new();
let comp_id = h.env.register(CompositeResolver, (
    &h.admin, Mode::All, vec![&h.env, flag_a, flag_b],
));
let mut p = h.params(&target_id, "hit", vec![&h.env], 60);
p.resolver = Some(comp_id);
let job = h.create(&p);
```

Back to the [examples index](../README.md).
