use soroban_sdk::{contracttype, Address, BytesN, Symbol, Val, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    /// SEP-41 token that job owners deposit and keepers are paid in.
    pub fee_token: Address,
    /// SEP-41 token keepers stake.
    // May be the same as `fee_token`.
    pub stake_token: Address,
    pub min_stake: i128,
    /// Seconds between `begin_unbonding` (or the end of its epoch) and `withdraw_stake`.
    pub unbonding_period: u64,
    pub paused: bool,
    /// Contract that performs target calls.
    // Set once via `set_executor`.
    pub executor: Option<Address>,
    /// Minimum `interval` a job may schedule, in seconds. `0` means no minimum.
    pub min_interval: u64,
    /// Maximum length of a job's `args` vector. `0` means no maximum.
    pub max_args: u32,
    /// Share of every run's fee sent to `treasury`, in basis points.
    pub protocol_fee_bps: u32,
    pub treasury: Option<Address>,
    /// Consecutive target failures after which a job is paused. `0` never pauses.
    pub max_failures: u32,
    /// Seconds after `next_run` during which only the run's assigned keeper
    /// may execute. `0` disables assigned windows (first come, first served).
    pub grace_period: u64,
    /// Unused since v5, which stopped slashing keepers for missed windows;
    /// always 0 once `set_keeper_windows` runs.
    // Kept so stored configs decode.
    pub slash_bps: u32,
    /// Unbonding epoch length in seconds.
    // Keepers that start unbonding in the same epoch can all withdraw at the
    // same time. `0` disables epochs.
    pub unbonding_epoch: u64,
}

/// When a job runs.
// Calendar schedules are in UTC and never drift.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Schedule {
    /// Every `interval` seconds from the first run.
    Interval,
    /// Every day at `(hour, minute)`.
    Daily(u32, u32),
    /// Every week on `(weekday, hour, minute)`, with Monday as weekday `0`.
    Weekly(u32, u32, u32),
    // Day 1–31; days past the end of a month clamp to that month's last day.
    Monthly(u32, u32, u32),
}

/// Input to `create_job`.
#[contracttype]
#[derive(Clone, Debug)]
pub struct JobParams {
    /// Contract to call.
    pub target: Address,
    /// Function to call on `target`.
    pub function: Symbol,
    /// Arguments passed to `function`.
    pub args: Vec<Val>,
    /// Seconds between runs for `Schedule::Interval`; must be `0` otherwise.
    pub interval: u64,
    pub schedule: Schedule,
    /// Unix timestamp of the first eligible run. `0` (or any past time) means now.
    pub start_at: u64,
    /// Fee-token amount paid for each run.
    pub fee_per_run: i128,
    /// Highest fee a late run pays. `0` keeps the fee flat.
    // Otherwise it rises linearly from `fee_per_run` when the run is due to
    // this after one interval.
    pub max_fee_per_run: i128,
    /// Maximum number of runs. `0` means unlimited.
    pub max_runs: u32,
    /// Unix timestamp after which the job can no longer run. `0` means never.
    pub end_at: u64,
    /// Optional contract exposing `should_run(job_id: u64) -> bool`.
    pub resolver: Option<Address>,
    /// Keepers allowed to run the job. `None` lets any staked keeper.
    pub keepers: Option<Vec<Address>>,
    /// Another job this one follows: it is due only after that job has run
    /// again since this one last ran (for example harvest, then compound).
    pub after: Option<u64>,
}

/// Input to `update_job`.
// Replaces every mutable setting of a job at once; pass the current value for
// anything you don't want to change.
#[contracttype]
#[derive(Clone, Debug)]
pub struct JobUpdate {
    pub function: Symbol,
    pub args: Vec<Val>,
    /// `0` unless `schedule` is `Interval`.
    // A new interval takes effect after the next run.
    pub interval: u64,
    /// Switching to a different calendar time reschedules the next run to it.
    pub schedule: Schedule,
    pub fee_per_run: i128,
    pub max_fee_per_run: i128,
    /// `0` means unlimited.
    // Setting it at or below the current `runs` stops the job.
    pub max_runs: u32,
    /// `0` means never.
    pub end_at: u64,
    pub resolver: Option<Address>,
    pub keepers: Option<Vec<Address>>,
    pub after: Option<u64>,
}

/// A job as returned by the views: its settings and its current state.
#[contracttype]
#[derive(Clone, Debug)]
pub struct Job {
    pub id: u64,
    pub owner: Address,
    pub target: Address,
    pub function: Symbol,
    pub args: Vec<Val>,
    /// Seconds between runs (a day or a week for calendar schedules).
    pub interval: u64,
    pub schedule: Schedule,
    /// Earliest timestamp at which the job may run next.
    pub next_run: u64,
    pub fee_per_run: i128,
    pub max_fee_per_run: i128,
    /// Remaining escrowed fee-token balance.
    pub balance: i128,
    pub max_runs: u32,
    pub runs: u32,
    /// Unix timestamp after which the job can no longer run. `0` means never.
    pub end_at: u64,
    pub resolver: Option<Address>,
    pub keepers: Option<Vec<Address>>,
    pub after: Option<u64>,
    /// `false` while paused, by the owner or after `max_failures` failures.
    pub active: bool,
    /// Consecutive runs whose target call failed.
    // Reset by a successful run.
    pub failures: u32,
}

/// A job's settings, which change only through `update_job`.
// Stored apart from `JobState` so every run rewrites only the small state
// entry.
#[contracttype]
#[derive(Clone, Debug)]
pub struct JobSpec {
    pub owner: Address,
    pub target: Address,
    pub function: Symbol,
    pub args: Vec<Val>,
    pub interval: u64,
    pub schedule: Schedule,
    pub fee_per_run: i128,
    pub max_fee_per_run: i128,
    pub max_runs: u32,
    pub end_at: u64,
    pub resolver: Option<Address>,
    pub keepers: Option<Vec<Address>>,
    pub after: Option<u64>,
}

/// The part of a job that changes on every run.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct JobState {
    pub next_run: u64,
    pub balance: i128,
    pub runs: u32,
    pub failures: u32,
    pub active: bool,
    /// For jobs with `after`: that job's run count when this one last ran.
    pub leader_runs: u32,
}

/// Owner-approved fee-token funding pulled when a run would leave a job short.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AutoFunding {
    pub amount: i128,
    pub below_runs: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Keeper {
    pub stake: i128,
    /// Set once unbonding starts: timestamp when stake becomes withdrawable.
    pub unbonding_at: Option<u64>,
    pub executions: u32,
    /// Sum over executions of how late each ran (`now - next_run`), in seconds.
    pub total_lateness: u64,
    /// Assigned runs this keeper missed, so another keeper ran them.
    pub missed: u32,
    /// Stake lost to slashing for missed runs before v5, which removed it.
    pub slashed: i128,
}

/// Reputation summary returned by `keeper_stats`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeeperStats {
    pub stake: i128,
    pub executions: u32,
    /// Average seconds between a run becoming due and this keeper running it.
    pub average_lateness: u64,
    pub missed: u32,
    pub slashed: i128,
    /// Whether the keeper can currently execute (staked enough, not unbonding).
    pub eligible: bool,
    /// Lateness averaged over the keeper's recent runs: each run counts for
    /// 1/8, so this follows roughly the last eight.
    pub recent_lateness: u64,
    /// Of the keeper's recent executions and missed windows, the share that
    /// were misses, in basis points (each counts for 1/8).
    pub recent_miss_bps: u32,
}

/// Recent performance behind `KeeperStats::recent_*`, stored apart from
/// `Keeper` so existing keeper entries keep their layout.
// Both values are eight times a moving average, which keeps integer rounding
// from drifting.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct KeeperRecent {
    pub lateness: u64,
    pub misses: u64,
}

/// A code upgrade announced with `propose_upgrade`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingUpgrade {
    pub wasm_hash: BytesN<32>,
    pub proposed_at: u64,
    /// Earliest time `apply_upgrade` installs it.
    // Lengthening the unbonding epoch or the upgrade delay afterwards moves it
    // later; nothing moves it earlier.
    pub available_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    NextJobId,
    /// `JobSpec` of a job.
    Job(u64),
    Keeper(Address),
    PendingAdmin,
    OwnerJobs(Address),
    /// `JobState` of a job.
    JobState(u64),
    /// One page of the assigned-window rotation, up to KEEPER_PAGE_SIZE
    /// addresses in staking order. Pages 0..ceil(ActiveKeeperCount / 32).
    ActiveKeeperPage(u32),
    /// Total keepers in the assigned-window rotation.
    ActiveKeeperCount,
    /// The whole rotation in one entry, as v6 and earlier stored it. Read
    /// until the first change to the rotation moves it into pages.
    ActiveKeepers,
    /// Present while the admin has halted every job calling this contract.
    HaltedTarget(Address),
    /// Delay set with `set_upgrade_delay`, in seconds.
    UpgradeDelay,
    PendingUpgrade,
    /// Owner proposed with `propose_job_owner`, per job.
    PendingJobOwner(u64),
    /// `KeeperRecent` of a keeper.
    KeeperRecent(Address),
    /// Temporary: when the owner last changed something that can stop a job's run.
    JobTouched(u64),
    /// Temporary: when the admin last un-halted a target.
    TargetResumed(Address),
    /// Auto-funding policy for a job.
    AutoFunding(u64),
    /// When assigned windows last restarted for every job (unpause, window
    /// or minimum-stake change, keeper rotation change).
    RegistryResumed,
}
