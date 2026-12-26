//! Local index of the registry's jobs, kept current from its events (#137),
//! as in the TypeScript keeper (`keeper-bot/src/jobIndex.ts`).
//!
//! Asking the registry which jobs are due costs calls in proportion to every
//! job it has. The index instead reads all jobs once with `get_jobs` pages,
//! then follows the registry's events: a tick costs one `getEvents` call,
//! plus simulating the batches of jobs that are due by the index's own
//! bookkeeping. Resolvers, dependencies and keeper windows still need the
//! chain, so those are checked when the batch is simulated.
//!
//! Everything is read again when the stored cursor falls out of the RPC
//! server's event window, when following events fails, and every
//! `RESYNC_EVERY_TICKS` ticks as a safety net. When the index can't be built
//! (a server without `getEvents`, say), the keeper pages `due_jobs` instead.

use std::collections::{BTreeSet, HashMap};
use std::time::{SystemTime, UNIX_EPOCH};

use stellar_rpc_client::{Event, EventStart, GetEventsResponse};
use stellar_xdr::{Limits, ReadXdr, ScVal};

use crate::registry::{field, i128_of, Registry};
use crate::tx::Error;

/// Events per `getEvents` call.
const EVENTS_PAGE: usize = 1_000;

/// Ids per `get_jobs` call on registries without `limits` (before interface
/// v6), whose cap was always this.
const DEFAULT_JOBS_PAGE: u32 = 50;

/// Ledgers one `getEvents` call searches. Further behind than this, reading
/// every job again is cheaper than catching up.
const MAX_LEDGERS_BEHIND: u32 = 10_000;

/// Ledgers before the latest one to start following events from, in case the
/// server stores a ledger's events a moment after reporting it. Events a job
/// was read after are ignored, so starting early is harmless.
const START_MARGIN: u32 = 5;

/// Ticks to page `due_jobs` before trying to build the index again.
const RETRY_TICKS: u64 = 30;

/// What the index keeps per job: enough to tell whether it might be due.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IndexedJob {
    pub id: u64,
    pub next_run: u64,
    pub active: bool,
    pub balance: i128,
    pub fee_per_run: i128,
    pub max_runs: u32,
    pub runs: u32,
    pub end_at: u64,
}

impl IndexedJob {
    /// The registry's `ensure_due`, minus what needs the chain.
    fn might_be_due(&self, now: u64) -> bool {
        self.active
            && (self.max_runs == 0 || self.runs < self.max_runs)
            && (self.end_at == 0 || now < self.end_at)
            && self.balance >= self.fee_per_run
            && now >= self.next_run
    }
}

/// Reads one `Job` from a `get_jobs` result.
pub fn job_from(value: &ScVal) -> Option<IndexedJob> {
    let u64_at = |key| match field(value, key) {
        Some(ScVal::U64(n)) => Some(*n),
        _ => None,
    };
    let u32_at = |key| match field(value, key) {
        Some(ScVal::U32(n)) => Some(*n),
        _ => None,
    };
    Some(IndexedJob {
        id: u64_at("id")?,
        next_run: u64_at("next_run")?,
        active: match field(value, "active")? {
            ScVal::Bool(active) => *active,
            _ => return None,
        },
        balance: i128_of(field(value, "balance")?)?,
        fee_per_run: i128_of(field(value, "fee_per_run")?)?,
        max_runs: u32_at("max_runs")?,
        runs: u32_at("runs")?,
        end_at: u64_at("end_at")?,
    })
}

/// What a registry event does to a job in the index.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum JobEvent {
    /// Created, updated, or changed in a way this keeper doesn't know: the
    /// job has to be read again.
    Changed,
    Executed {
        run: u32,
        next_run: u64,
        fee: i128,
    },
    /// Topped up from the owner's allowance during a run. Published before
    /// that run's `job_executed`, which then takes the fee off.
    AutoFunded {
        amount: i128,
    },
    /// Funded or withdrawn from: the balance now.
    Balance(i128),
    ActiveSet(bool),
    Cancelled,
}

/// The job an event concerns and what it does to it. `None` for events that
/// don't affect when a job may run.
pub fn decode_event(topic: &[String], value: &str) -> Option<(u64, JobEvent)> {
    let decode = |xdr: &str| ScVal::from_xdr_base64(xdr, Limits::depth(64)).ok();
    let ScVal::Symbol(name) = decode(topic.first()?)? else {
        return None;
    };
    let name = name.0.to_utf8_string_lossy();
    if !name.starts_with("job_") {
        return None;
    }
    let ScVal::U64(job_id) = decode(topic.get(1)?)? else {
        return None;
    };
    let data = decode(value).unwrap_or(ScVal::Void);
    let amount = |key| field(&data, key).and_then(i128_of);
    let event = match name.as_str() {
        "job_cancelled" => Some(JobEvent::Cancelled),
        "job_deactivated" => Some(JobEvent::ActiveSet(false)),
        "job_active_set" => match field(&data, "active") {
            Some(ScVal::Bool(active)) => Some(JobEvent::ActiveSet(*active)),
            _ => None,
        },
        "job_funded" | "job_withdrawn" => amount("balance").map(JobEvent::Balance),
        "job_auto_funded" => amount("amount").map(|amount| JobEvent::AutoFunded { amount }),
        "job_executed" => match (field(&data, "run"), field(&data, "next_run"), amount("fee")) {
            (Some(ScVal::U32(run)), Some(ScVal::U64(next_run)), Some(fee)) => {
                Some(JobEvent::Executed {
                    run: *run,
                    next_run: *next_run,
                    fee,
                })
            }
            _ => None,
        },
        // `job_exhausted` comes with the `job_executed` that says the same.
        "job_exhausted" | "job_auto_fund_failed" | "job_owner_proposed" | "job_owner_changed" => {
            return None
        }
        _ => None,
    };
    // New, updated, unknown or unreadable: ask the registry.
    Some((job_id, event.unwrap_or(JobEvent::Changed)))
}

/// A job and the ledger it was read at, whose events it already includes.
#[derive(Clone, Debug)]
struct Entry {
    job: IndexedJob,
    read_at: u32,
}

/// The jobs and how far their events have been followed. Makes no calls.
#[derive(Clone, Debug, Default)]
pub struct JobIndex {
    jobs: HashMap<u64, Entry>,
    /// Where the next `getEvents` call continues.
    cursor: String,
    /// The server's latest ledger when events were last read.
    ledger: u32,
    /// When that ledger closed. Simulations run at this time too, so a wrong
    /// clock on the keeper's machine doesn't make it early or late.
    now: u64,
}

impl JobIndex {
    /// Stores a job as the registry had it at `ledger`.
    pub fn insert(&mut self, job: IndexedJob, ledger: u32) {
        self.jobs.insert(
            job.id,
            Entry {
                job,
                read_at: ledger,
            },
        );
    }

    /// Applies one event. Returns whether the job has to be read again.
    /// Events up to the ledger a job was read at are already part of it.
    pub fn apply(&mut self, ledger: u32, job_id: u64, event: JobEvent) -> bool {
        let Some(entry) = self.jobs.get_mut(&job_id) else {
            return event == JobEvent::Changed;
        };
        if ledger <= entry.read_at {
            return false;
        }
        let job = &mut entry.job;
        match event {
            JobEvent::Changed => return true,
            JobEvent::Executed { run, next_run, fee } => {
                job.runs = run;
                job.next_run = next_run;
                job.balance -= fee;
            }
            JobEvent::AutoFunded { amount } => job.balance += amount,
            JobEvent::Balance(balance) => job.balance = balance,
            JobEvent::ActiveSet(active) => job.active = active,
            JobEvent::Cancelled => {
                self.jobs.remove(&job_id);
            }
        }
        false
    }

    /// Applies a page of events and moves the cursor past it. Returns the
    /// jobs to read again.
    fn apply_page(&mut self, page: &GetEventsResponse) -> BTreeSet<u64> {
        let mut changed = BTreeSet::new();
        for Event {
            ledger,
            topic,
            value,
            ..
        } in &page.events
        {
            if let Some((job_id, event)) = decode_event(topic, value) {
                let cancelled = event == JobEvent::Cancelled;
                if self.apply(*ledger, job_id, event) {
                    changed.insert(job_id);
                } else if cancelled {
                    changed.remove(&job_id);
                }
            }
        }
        self.cursor.clone_from(&page.cursor);
        self.ledger = page.latest_ledger;
        self.now = page
            .latest_ledger_close_time
            .parse()
            .unwrap_or_else(|_| clock());
        changed
    }

    /// Whether the server may have dropped events after the stored cursor,
    /// or is too far ahead of it to catch up in one call.
    fn needs_reload(&self, latest_ledger: u32, oldest_ledger: u32) -> bool {
        oldest_ledger > self.ledger.saturating_add(1)
            || latest_ledger.saturating_sub(self.ledger) > MAX_LEDGERS_BEHIND
    }

    /// Jobs that might be due, earliest first.
    pub fn due(&self) -> Vec<u64> {
        let mut due: Vec<&IndexedJob> = self
            .jobs
            .values()
            .map(|entry| &entry.job)
            .filter(|job| job.might_be_due(self.now))
            .collect();
        due.sort_by_key(|job| (job.next_run, job.id));
        due.into_iter().map(|job| job.id).collect()
    }
}

fn clock() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Groups `ids` (in order) into `(start, limit)` ranges of at most `page`
/// ids, so jobs created together are read together.
fn ranges(ids: &BTreeSet<u64>, page: u32) -> Vec<(u64, u32)> {
    let mut ranges: Vec<(u64, u32)> = Vec::new();
    for id in ids {
        match ranges.last_mut() {
            Some((start, limit)) if id - *start < u64::from(page) => {
                *limit = (id - *start) as u32 + 1;
            }
            _ => ranges.push((*id, 1)),
        }
    }
    ranges
}

/// Keeps a [`JobIndex`] current through the registry's RPC endpoint.
pub struct Follower {
    index: Option<JobIndex>,
    resync_every: u64,
    /// Ticks since every job was read.
    age: u64,
    /// Ticks left before building the index is tried again.
    wait: u64,
    /// RPC calls made by the last `due`.
    calls: u64,
}

impl Follower {
    pub fn new(resync_every: u64) -> Self {
        Follower {
            index: None,
            resync_every,
            age: 0,
            wait: 0,
            calls: 0,
        }
    }

    /// Starts over: another RPC endpoint keeps a different window of events.
    pub fn reset(&mut self) {
        self.index = None;
        self.wait = 0;
    }

    /// Jobs in the index and the RPC calls the last sync made, while the
    /// index is in use.
    pub fn stats(&self) -> Option<(usize, u64)> {
        self.index.as_ref().map(|i| (i.jobs.len(), self.calls))
    }

    /// Catches up with the registry and returns the jobs that might be due,
    /// or `None` while the index can't be used. `log` gets notable changes.
    pub async fn due(&mut self, registry: &Registry, log: impl Fn(String)) -> Option<Vec<u64>> {
        self.calls = 0;
        if self.wait > 0 {
            self.wait -= 1;
            return None;
        }
        self.age += 1;
        if self.age >= self.resync_every {
            self.index = None;
        }
        if let Some(mut index) = self.index.take() {
            match self.follow(registry, &mut index).await {
                Ok(()) => {
                    let due = index.due();
                    self.index = Some(index);
                    return Some(due);
                }
                // Most likely the cursor left the server's event window.
                Err(err) => log(format!("event sync failed ({err}); reading all jobs again")),
            }
        }
        match self.load(registry).await {
            Ok(index) => {
                log(format!("indexed {} jobs", index.jobs.len()));
                let due = index.due();
                self.index = Some(index);
                self.age = 0;
                Some(due)
            }
            Err(err) => {
                log(format!(
                    "can't index jobs from events ({err}); asking the registry which are due"
                ));
                self.wait = RETRY_TICKS;
                None
            }
        }
    }

    /// The registry answered nothing at all this tick, so the index wasn't
    /// the problem: try it again as soon as the endpoint is back.
    pub fn retry_soon(&mut self) {
        self.wait = 0;
    }

    /// Reads every job, following events from just before the first read.
    async fn load(&mut self, registry: &Registry) -> Result<JobIndex, Error> {
        let latest = registry.latest_ledger().await?;
        let start = EventStart::Ledger(latest.saturating_sub(START_MARGIN).max(1));
        self.calls += 2;
        let page = registry.events(start, EVENTS_PAGE).await?;
        let count = registry.job_count().await?;
        let step = self.jobs_page(registry).await?;
        self.calls += 1;
        let mut index = JobIndex::default();
        let mut id = 0;
        while id < count {
            self.read_jobs(registry, &mut index, id, step).await?;
            id = id.saturating_add(u64::from(step));
        }
        let changed = index.apply_page(&page);
        self.read_changed(registry, &mut index, &changed).await?;
        if page.events.len() >= EVENTS_PAGE {
            self.follow(registry, &mut index).await?;
        }
        Ok(index)
    }

    /// Applies the events since the last call.
    async fn follow(&mut self, registry: &Registry, index: &mut JobIndex) -> Result<(), Error> {
        let mut changed = BTreeSet::new();
        loop {
            self.calls += 1;
            let start = EventStart::Cursor(index.cursor.clone());
            let page = registry.events(start, EVENTS_PAGE).await?;
            if index.needs_reload(page.latest_ledger, page.oldest_ledger) {
                return Err("the server no longer has every event since the last tick".into());
            }
            changed.extend(index.apply_page(&page));
            if page.events.len() < EVENTS_PAGE {
                break;
            }
        }
        self.read_changed(registry, index, &changed).await
    }

    async fn read_changed(
        &mut self,
        registry: &Registry,
        index: &mut JobIndex,
        changed: &BTreeSet<u64>,
    ) -> Result<(), Error> {
        if changed.is_empty() {
            return Ok(());
        }
        // Any that don't come back were cancelled since.
        for id in changed {
            index.jobs.remove(id);
        }
        let step = self.jobs_page(registry).await?;
        for (start, limit) in ranges(changed, step) {
            self.read_jobs(registry, index, start, limit).await?;
        }
        Ok(())
    }

    async fn read_jobs(
        &mut self,
        registry: &Registry,
        index: &mut JobIndex,
        start: u64,
        limit: u32,
    ) -> Result<(), Error> {
        self.calls += 1;
        let (jobs, ledger) = registry.get_jobs(start, limit).await?;
        for job in jobs {
            index.insert(job, ledger);
        }
        Ok(())
    }

    /// Ids one `get_jobs` call covers; the registry caps it like `due_jobs`.
    async fn jobs_page(&self, registry: &Registry) -> Result<u32, Error> {
        Ok(registry.due_page_size().await?.unwrap_or(DEFAULT_JOBS_PAGE))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stellar_xdr::{Int128Parts, ScMap, ScMapEntry, ScSymbol, WriteXdr};

    /// A job created, another cancelled, and two keeper events, recorded from
    /// the testnet registry with `getEvents`.
    const RECORDED: &str = include_str!("../tests/fixtures/registry_events.json");

    fn i128_val(n: i128) -> ScVal {
        ScVal::I128(Int128Parts {
            hi: (n >> 64) as i64,
            lo: n as u64,
        })
    }

    fn map(entries: Vec<(&str, ScVal)>) -> ScVal {
        let entries: Vec<ScMapEntry> = entries
            .into_iter()
            .map(|(key, val)| ScMapEntry {
                key: ScVal::Symbol(ScSymbol(key.try_into().unwrap())),
                val,
            })
            .collect();
        ScVal::Map(Some(ScMap(entries.try_into().unwrap())))
    }

    fn event(name: &str, job_id: u64, data: Vec<(&str, ScVal)>) -> Option<(u64, JobEvent)> {
        let xdr = |v: ScVal| v.to_xdr_base64(Limits::none()).unwrap();
        let name = ScVal::Symbol(ScSymbol(name.try_into().unwrap()));
        decode_event(&[xdr(name), xdr(ScVal::U64(job_id))], &xdr(map(data)))
    }

    fn page(latest: u32, close_time: &str) -> GetEventsResponse {
        GetEventsResponse {
            events: vec![],
            latest_ledger: latest,
            latest_ledger_close_time: close_time.into(),
            oldest_ledger: 1,
            oldest_ledger_close_time: "1".into(),
            cursor: format!("cursor-{latest}"),
        }
    }

    /// Due from `next_run` with a balance for three runs.
    fn job(id: u64, next_run: u64) -> IndexedJob {
        IndexedJob {
            id,
            next_run,
            active: true,
            balance: 30,
            fee_per_run: 10,
            max_runs: 0,
            runs: 0,
            end_at: 0,
        }
    }

    /// An index at time 1,000 of `jobs`, all read at ledger 100.
    fn index(jobs: Vec<IndexedJob>) -> JobIndex {
        let mut index = JobIndex::default();
        for job in jobs {
            index.insert(job, 100);
        }
        index.apply_page(&page(100, "1000"));
        index
    }

    #[test]
    fn decodes_events_recorded_from_testnet() {
        let events: Vec<Event> = serde_json::from_str(RECORDED).unwrap();
        let decoded: Vec<_> = events
            .iter()
            .map(|e| decode_event(&e.topic, &e.value))
            .collect();
        // Keeper events don't concern any job.
        assert_eq!(
            decoded,
            [
                Some((3, JobEvent::Changed)),
                Some((4, JobEvent::Cancelled)),
                None,
                None
            ]
        );
    }

    #[test]
    fn decodes_what_each_event_changes() {
        let run = vec![
            ("fee", i128_val(10)),
            ("next_run", ScVal::U64(2_000)),
            ("run", ScVal::U32(4)),
        ];
        assert_eq!(
            event("job_executed", 7, run),
            Some((
                7,
                JobEvent::Executed {
                    run: 4,
                    next_run: 2_000,
                    fee: 10
                }
            ))
        );
        let funds = || vec![("amount", i128_val(5)), ("balance", i128_val(35))];
        for name in ["job_funded", "job_withdrawn"] {
            assert_eq!(event(name, 7, funds()), Some((7, JobEvent::Balance(35))));
        }
        assert_eq!(
            event("job_auto_funded", 7, funds()),
            Some((7, JobEvent::AutoFunded { amount: 5 }))
        );
        assert_eq!(
            event("job_active_set", 7, vec![("active", ScVal::Bool(true))]),
            Some((7, JobEvent::ActiveSet(true)))
        );
        assert_eq!(
            event("job_deactivated", 7, vec![("failures", ScVal::U32(3))]),
            Some((7, JobEvent::ActiveSet(false)))
        );
        assert_eq!(event("job_owner_changed", 7, vec![]), None);
        assert_eq!(event("job_exhausted", 7, funds()), None);
        // An event from a newer registry, or one missing fields, means
        // reading the job again.
        assert_eq!(event("job_moved", 7, vec![]), Some((7, JobEvent::Changed)));
        assert_eq!(
            event("job_executed", 7, vec![]),
            Some((7, JobEvent::Changed))
        );
    }

    #[test]
    fn picks_due_jobs_like_the_registry() {
        let with = |id, change: fn(&mut IndexedJob)| {
            let mut job = job(id, 900);
            change(&mut job);
            job
        };
        let index = index(vec![
            job(1, 1_000),
            job(2, 1_001),
            with(3, |j| j.active = false),
            with(4, |j| (j.max_runs, j.runs) = (2, 2)),
            with(5, |j| j.end_at = 1_000),
            with(6, |j| j.balance = 9),
            with(7, |j| (j.max_runs, j.runs, j.end_at) = (2, 1, 1_001)),
        ]);
        // The earliest first.
        assert_eq!(index.due(), vec![7, 1]);
    }

    #[test]
    fn a_run_moves_the_schedule_and_takes_its_fee() {
        let mut index = index(vec![job(1, 900)]);
        let run = |run| JobEvent::Executed {
            run,
            next_run: 950,
            fee: 10,
        };
        index.apply(101, 1, run(1));
        index.apply(102, 1, run(2));
        assert_eq!(index.due(), vec![1]);
        index.apply(103, 1, run(3));
        assert_eq!(index.jobs[&1].job.balance, 0);
        assert!(index.due().is_empty());
        // The top-up during a run is published before the run itself.
        index.apply(104, 1, JobEvent::AutoFunded { amount: 30 });
        index.apply(104, 1, run(4));
        assert_eq!(index.jobs[&1].job.balance, 20);
        assert_eq!(index.due(), vec![1]);
        index.apply(105, 1, JobEvent::ActiveSet(false));
        assert!(index.due().is_empty());
        index.apply(106, 1, JobEvent::ActiveSet(true));
        index.apply(107, 1, JobEvent::Balance(9));
        assert!(index.due().is_empty());
        index.apply(108, 1, JobEvent::Cancelled);
        assert!(index.jobs.is_empty());
    }

    #[test]
    fn events_from_before_a_job_was_read_are_ignored() {
        let mut index = index(vec![job(1, 900)]);
        let run = JobEvent::Executed {
            run: 1,
            next_run: 5_000,
            fee: 30,
        };
        assert!(!index.apply(100, 1, run));
        assert!(!index.apply(100, 1, JobEvent::Changed));
        assert_eq!(index.jobs[&1].job, job(1, 900));
        // Later ones, and jobs not seen yet, are read again.
        assert!(index.apply(101, 1, JobEvent::Changed));
        assert!(index.apply(100, 2, JobEvent::Changed));
        assert!(!index.apply(101, 3, JobEvent::Balance(5)));
    }

    #[test]
    fn a_gap_in_the_events_means_reading_everything_again() {
        let index = index(vec![]);
        assert!(!index.needs_reload(200, 101));
        assert!(index.needs_reload(200, 102));
        assert!(!index.needs_reload(100 + MAX_LEDGERS_BEHIND, 1));
        assert!(index.needs_reload(101 + MAX_LEDGERS_BEHIND, 1));
    }

    #[test]
    fn reads_changed_jobs_in_few_calls() {
        let ids = BTreeSet::from([3, 4, 52, 53, 900]);
        assert_eq!(ranges(&ids, 50), vec![(3, 50), (53, 1), (900, 1)]);
        assert!(ranges(&BTreeSet::new(), 50).is_empty());
    }
}
