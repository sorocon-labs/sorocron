# Mutation testing

The registry's schedule arithmetic, fee split, slashing and unbonding paths are
covered by unit and property tests. Mutation testing adds a stronger check: it
changes comparisons and expressions and verifies that the tests fail for the
wrong result.

Run the registry mutation job locally with:

```bash
cargo install cargo-mutants
cargo mutants --package sorocron-registry --output target/mutants
```

The weekly GitHub Actions workflow runs the same package-scoped command and
uploads `target/mutants` as `registry-mutation-report`. A surviving mutant is a
test gap: add a focused test in `contracts/registry/src/` or document why the
mutation is equivalent and exclude it with a narrowly scoped cargo-mutants
configuration. Do not weaken a test merely to make a mutant disappear.

The mutation scope intentionally stays within `contracts/registry`; it does
not mutate generated WASM, the keeper, or example contracts. The report is
informational for scheduled runs but fails the workflow when a surviving or
untested mutant is reported, so maintainers can review drift each week.
