# Architecture decision records

Short records of the decisions that shape SoroCron, with the alternatives that lost. Read the relevant one before reopening a settled design question, and before changing the code it names.

| ADR | Decision |
|---|---|
| [001](001-executor-split.md) | Targets are called through an executor that holds no funds |
| [002](002-job-spec-and-state.md) | A job is stored as a spec and a separate state |
| [003](003-charge-failed-runs.md) | A run whose target fails is charged and recorded |
| [004](004-assigned-keeper-windows.md) | Each run has an assigned keeper, chosen by hash |
| [005](005-no-stake-for-missed-windows.md) | Missing a window never costs stake |
| [006](006-upgrade-timelock.md) | Upgrades wait longer than it takes to leave |
| [007](007-chaining-in-the-registry.md) | Job chaining lives in the registry, not in resolvers |
| [008](008-ttl-guardian-as-a-job.md) | Contracts are kept alive by an ordinary job |

To add one, copy [000-template.md](000-template.md), give it the next free number and open a pull request. To change a decision, add a new ADR and set the old one's status to `Superseded by ADR-NNN`. Do not rewrite an accepted record.
