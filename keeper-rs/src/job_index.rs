//! Event-backed candidate index for the Rust keeper.
//!
//! RPC event decoding is deliberately kept at the edge of the keeper. This
//! module owns the durable semantics: lifecycle events are idempotent, the
//! cursor is monotonic, and a retention gap requests a full reload instead of
//! silently dropping jobs.

use std::collections::HashSet;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum JobEvent {
    Created(u64),
    Funded(u64),
    Executed(u64),
    ActiveChanged { job_id: u64, active: bool },
    Cancelled(u64),
    Deactivated(u64),
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct JobIndex {
    cursor: u32,
    jobs: HashSet<u64>,
}

impl JobIndex {
    pub fn new(cursor: u32) -> Self {
        Self {
            cursor,
            jobs: HashSet::new(),
        }
    }

    pub fn cursor(&self) -> u32 {
        self.cursor
    }

    pub fn candidates(&self) -> impl Iterator<Item = u64> + '_ {
        self.jobs.iter().copied()
    }

    /// Applies one event. Replayed events are harmless and do not change the
    /// candidate set twice.
    pub fn apply(&mut self, ledger: u32, event: JobEvent) {
        self.cursor = self.cursor.max(ledger);
        match event {
            JobEvent::Created(id) | JobEvent::Funded(id) | JobEvent::Executed(id) => {
                self.jobs.insert(id);
            }
            JobEvent::ActiveChanged { job_id, active } => {
                if active {
                    self.jobs.insert(job_id);
                } else {
                    self.jobs.remove(&job_id);
                }
            }
            JobEvent::Cancelled(id) | JobEvent::Deactivated(id) => {
                self.jobs.remove(&id);
            }
        }
    }

    /// Returns true when the provider may no longer have every event after the
    /// stored cursor. The caller must reload all jobs and reset the cursor.
    pub fn needs_reload(&self, latest_ledger: u32, retention_window: u32) -> bool {
        latest_ledger.saturating_sub(self.cursor) > retention_window
    }

    pub fn replace(&mut self, latest_ledger: u32, jobs: impl IntoIterator<Item = u64>) {
        self.jobs.clear();
        self.jobs.extend(jobs);
        self.cursor = latest_ledger;
    }
}

#[cfg(test)]
mod tests {
    use super::{JobEvent, JobIndex};

    #[test]
    fn lifecycle_events_are_idempotent_and_remove_dead_jobs() {
        let mut index = JobIndex::new(10);
        index.apply(11, JobEvent::Created(7));
        index.apply(11, JobEvent::Created(7));
        index.apply(12, JobEvent::Executed(7));
        assert_eq!(index.candidates().collect::<Vec<_>>(), vec![7]);
        index.apply(13, JobEvent::Cancelled(7));
        assert_eq!(index.candidates().count(), 0);
        assert_eq!(index.cursor(), 13);
    }

    #[test]
    fn a_retention_gap_requires_a_full_reload() {
        let index = JobIndex::new(100);
        assert!(!index.needs_reload(200, 100));
        assert!(index.needs_reload(201, 100));
    }
}
