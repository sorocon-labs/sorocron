//! Storage helpers. Every read or write of long-lived data extends its TTL,
//! so active jobs and keepers are never archived.
//!
//! A job is stored as two entries: its `JobSpec` (target, args and other
//! settings, written on create and update) and its `JobState` (schedule and
//! balance, written on every run). Runs rewrite only the small state entry,
//! which keeps execution fees low no matter how large the job's arguments are.

use soroban_sdk::{Address, Env, Vec};

use crate::types::{
    AutoFunding, Config, DataKey, Job, JobSpec, JobState, Keeper, KeeperRecent, PendingUpgrade,
};

const DAY_IN_LEDGERS: u32 = 17_280;

const INSTANCE_EXTEND_TO: u32 = 7 * DAY_IN_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_EXTEND_TO - DAY_IN_LEDGERS;

const PERSISTENT_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_THRESHOLD: u32 = PERSISTENT_EXTEND_TO - DAY_IN_LEDGERS;

/// When runs last became possible again, for missed-window bookkeeping.
/// Each value only matters until one window (at most a day) has passed, so
/// it lives in temporary storage for two days. An expired entry reads as 0,
/// which gives the same answer, and temporary entries never need restoring.
const TEMPORARY_EXTEND_TO: u32 = 2 * DAY_IN_LEDGERS;

fn set_timestamp(env: &Env, key: &DataKey, at: u64) {
    env.storage().temporary().set(key, &at);
    env.storage()
        .temporary()
        .extend_ttl(key, TEMPORARY_EXTEND_TO, TEMPORARY_EXTEND_TO);
}

fn timestamp(env: &Env, key: &DataKey) -> u64 {
    env.storage().temporary().get(key).unwrap_or(0)
}

/// Last time the owner (or a funder) changed something that can stop the
/// job's run.
pub fn job_touched(env: &Env, id: u64) -> u64 {
    timestamp(env, &DataKey::JobTouched(id))
}

pub fn touch_job(env: &Env, id: u64, at: u64) {
    set_timestamp(env, &DataKey::JobTouched(id), at);
}

/// Last time the admin un-halted `target`.
pub fn target_resumed(env: &Env, target: &Address) -> u64 {
    timestamp(env, &DataKey::TargetResumed(target.clone()))
}

pub fn set_target_resumed(env: &Env, target: &Address, at: u64) {
    set_timestamp(env, &DataKey::TargetResumed(target.clone()), at);
}

/// Last time the admin unpaused the registry. Kept in instance storage,
/// which lives as long as the contract.
/// When assigned windows last restarted for every job: the registry was
/// unpaused, windows were changed, or the keeper rotation or eligibility
/// changed. Stored under `RegistryResumed`, its v5 name.
pub fn windows_reset(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::RegistryResumed)
        .unwrap_or(0)
}

pub fn reset_windows(env: &Env) {
    env.storage()
        .instance()
        .set(&DataKey::RegistryResumed, &env.ledger().timestamp());
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_EXTEND_TO);
}

fn extend_persistent(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_THRESHOLD, PERSISTENT_EXTEND_TO);
}

fn get_persistent<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &DataKey,
) -> Option<T> {
    let value = env.storage().persistent().get(key);
    if value.is_some() {
        extend_persistent(env, key);
    }
    value
}

fn set_persistent<T: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &DataKey,
    value: &T,
) {
    env.storage().persistent().set(key, value);
    extend_persistent(env, key);
}

// ---------------------------------------------------------------- config

pub fn load_config(env: &Env) -> Config {
    extend_instance(env);
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .expect("config is set in the constructor")
}

pub fn set_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
    extend_instance(env);
}

pub fn get_pending_admin(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::PendingAdmin)
}

pub fn set_pending_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&DataKey::PendingAdmin, admin);
}

pub fn remove_pending_admin(env: &Env) {
    env.storage().instance().remove(&DataKey::PendingAdmin);
}

pub fn get_upgrade_delay(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::UpgradeDelay)
        .unwrap_or(0)
}

pub fn set_upgrade_delay(env: &Env, delay: u64) {
    env.storage().instance().set(&DataKey::UpgradeDelay, &delay);
}

pub fn get_pending_upgrade(env: &Env) -> Option<PendingUpgrade> {
    env.storage().instance().get(&DataKey::PendingUpgrade)
}

pub fn set_pending_upgrade(env: &Env, upgrade: &PendingUpgrade) {
    env.storage()
        .instance()
        .set(&DataKey::PendingUpgrade, upgrade);
}

pub fn remove_pending_upgrade(env: &Env) {
    env.storage().instance().remove(&DataKey::PendingUpgrade);
}

// ---------------------------------------------------------------- jobs

pub fn next_job_id(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::NextJobId)
        .unwrap_or(0)
}

/// Returns the next free job id and reserves it.
pub fn take_next_job_id(env: &Env) -> u64 {
    let id = next_job_id(env);
    env.storage().instance().set(&DataKey::NextJobId, &(id + 1));
    id
}

pub fn get_spec(env: &Env, id: u64) -> Option<JobSpec> {
    get_persistent(env, &DataKey::Job(id))
}

pub fn set_spec(env: &Env, id: u64, spec: &JobSpec) {
    set_persistent(env, &DataKey::Job(id), spec);
}

pub fn get_state(env: &Env, id: u64) -> Option<JobState> {
    get_persistent(env, &DataKey::JobState(id))
}

pub fn set_state(env: &Env, id: u64, state: &JobState) {
    set_persistent(env, &DataKey::JobState(id), state);
}

/// Both halves of a job, or `None` if it doesn't exist.
pub fn get_job_parts(env: &Env, id: u64) -> Option<(JobSpec, JobState)> {
    let state = get_state(env, id)?;
    let spec = get_spec(env, id)?;
    Some((spec, state))
}

pub fn remove_job(env: &Env, id: u64) {
    env.storage().persistent().remove(&DataKey::Job(id));
    env.storage().persistent().remove(&DataKey::JobState(id));
    remove_pending_owner(env, id);
    remove_auto_funding(env, id);
}

pub fn get_auto_funding(env: &Env, id: u64) -> Option<AutoFunding> {
    get_persistent(env, &DataKey::AutoFunding(id))
}

pub fn set_auto_funding(env: &Env, id: u64, policy: &AutoFunding) {
    set_persistent(env, &DataKey::AutoFunding(id), policy);
}

pub fn remove_auto_funding(env: &Env, id: u64) {
    env.storage().persistent().remove(&DataKey::AutoFunding(id));
}

pub fn get_pending_owner(env: &Env, id: u64) -> Option<Address> {
    get_persistent(env, &DataKey::PendingJobOwner(id))
}

pub fn set_pending_owner(env: &Env, id: u64, owner: &Address) {
    set_persistent(env, &DataKey::PendingJobOwner(id), owner);
}

pub fn remove_pending_owner(env: &Env, id: u64) {
    env.storage()
        .persistent()
        .remove(&DataKey::PendingJobOwner(id));
}

/// The public view of a job, assembled from its two entries.
pub fn job_view(id: u64, spec: JobSpec, state: JobState) -> Job {
    Job {
        id,
        owner: spec.owner,
        target: spec.target,
        function: spec.function,
        args: spec.args,
        interval: spec.interval,
        schedule: spec.schedule,
        next_run: state.next_run,
        fee_per_run: spec.fee_per_run,
        max_fee_per_run: spec.max_fee_per_run,
        balance: state.balance,
        max_runs: spec.max_runs,
        runs: state.runs,
        end_at: spec.end_at,
        resolver: spec.resolver,
        keepers: spec.keepers,
        after: spec.after,
        active: state.active,
        failures: state.failures,
    }
}

pub fn get_job(env: &Env, id: u64) -> Option<Job> {
    get_job_parts(env, id).map(|(spec, state)| job_view(id, spec, state))
}

pub fn owner_jobs(env: &Env, owner: &Address) -> Vec<u64> {
    get_persistent(env, &DataKey::OwnerJobs(owner.clone())).unwrap_or_else(|| Vec::new(env))
}

pub fn add_owner_job(env: &Env, owner: &Address, job_id: u64) {
    let mut ids = owner_jobs(env, owner);
    ids.push_back(job_id);
    set_persistent(env, &DataKey::OwnerJobs(owner.clone()), &ids);
}

pub fn remove_owner_job(env: &Env, owner: &Address, job_id: u64) {
    let mut ids = owner_jobs(env, owner);
    if let Some(index) = ids.iter().position(|id| id == job_id) {
        ids.remove(index as u32);
        set_persistent(env, &DataKey::OwnerJobs(owner.clone()), &ids);
    }
}

// ---------------------------------------------------------------- keepers

/// Addresses per page of the assigned-window rotation. The rotation is the
/// concatenation of pages 0..ceil(count / KEEPER_PAGE_SIZE), so no single
/// storage entry grows with the number of keepers.
pub const KEEPER_PAGE_SIZE: u32 = 32;

pub fn get_keeper(env: &Env, keeper: &Address) -> Option<Keeper> {
    get_persistent(env, &DataKey::Keeper(keeper.clone()))
}

pub fn set_keeper(env: &Env, keeper: &Address, info: &Keeper) {
    set_persistent(env, &DataKey::Keeper(keeper.clone()), info);
}

pub fn remove_keeper(env: &Env, keeper: &Address) {
    env.storage()
        .persistent()
        .remove(&DataKey::Keeper(keeper.clone()));
    env.storage()
        .persistent()
        .remove(&DataKey::KeeperRecent(keeper.clone()));
}

pub fn get_keeper_recent(env: &Env, keeper: &Address) -> KeeperRecent {
    get_persistent(env, &DataKey::KeeperRecent(keeper.clone())).unwrap_or_default()
}

pub fn set_keeper_recent(env: &Env, keeper: &Address, recent: &KeeperRecent) {
    set_persistent(env, &DataKey::KeeperRecent(keeper.clone()), recent);
}

// ------------------------------------------------- assigned-window rotation

fn page_key(page: u32) -> DataKey {
    DataKey::ActiveKeeperPage(page)
}

fn get_page(env: &Env, page: u32) -> Vec<Address> {
    get_persistent(env, &page_key(page)).unwrap_or_else(|| Vec::new(env))
}

fn set_page(env: &Env, page: u32, list: &Vec<Address>) {
    set_persistent(env, &page_key(page), list);
}

fn remove_page(env: &Env, page: u32) {
    env.storage().persistent().remove(&page_key(page));
}

/// Whether the rotation is stored in pages. A registry upgraded from v6 or
/// earlier keeps its rotation in the single `ActiveKeepers` entry until the
/// first change to it, and reads fall back to that entry until then.
fn rotation_is_paged(env: &Env) -> bool {
    env.storage().instance().has(&DataKey::ActiveKeeperCount)
}

/// The rotation as v6 and earlier stored it: every keeper in one entry.
fn legacy_rotation(env: &Env) -> Vec<Address> {
    get_persistent(env, &DataKey::ActiveKeepers).unwrap_or_else(|| Vec::new(env))
}

/// Moves a rotation stored by v6 or earlier into pages, keeping its order,
/// and drops the old entry. Does nothing once the rotation is paged.
fn migrate_legacy_rotation(env: &Env) {
    if rotation_is_paged(env) {
        return;
    }
    let list = legacy_rotation(env);
    let count = list.len();
    let mut start = 0;
    while start < count {
        let end = (start + KEEPER_PAGE_SIZE).min(count);
        set_page(env, start / KEEPER_PAGE_SIZE, &list.slice(start..end));
        start = end;
    }
    env.storage().persistent().remove(&DataKey::ActiveKeepers);
    set_active_keeper_count(env, count);
}

/// Total keepers in the rotation.
pub fn active_keeper_count(env: &Env) -> u32 {
    match env.storage().instance().get(&DataKey::ActiveKeeperCount) {
        Some(count) => count,
        None => legacy_rotation(env).len(),
    }
}

fn set_active_keeper_count(env: &Env, count: u32) {
    env.storage()
        .instance()
        .set(&DataKey::ActiveKeeperCount, &count);
    extend_instance(env);
}

/// The keeper at `index` in the rotation, reading only the page that holds
/// it. `assigned_keeper_for` uses this so a run costs the same however many
/// keepers are staked.
pub fn active_keeper_at(env: &Env, index: u32) -> Option<Address> {
    if !rotation_is_paged(env) {
        return legacy_rotation(env).get(index);
    }
    if index >= active_keeper_count(env) {
        return None;
    }
    let page = index / KEEPER_PAGE_SIZE;
    let offset = index % KEEPER_PAGE_SIZE;
    get_page(env, page).get(offset)
}

/// Keepers taking part in assigned windows, in staking order: every page
/// concatenated. Prefer `active_keepers_page` when there may be many.
pub fn active_keepers(env: &Env) -> Vec<Address> {
    if !rotation_is_paged(env) {
        return legacy_rotation(env);
    }
    let count = active_keeper_count(env);
    let mut out = Vec::new(env);
    if count == 0 {
        return out;
    }
    let pages = count.div_ceil(KEEPER_PAGE_SIZE);
    for page in 0..pages {
        let list = get_page(env, page);
        for i in 0..list.len() {
            if let Some(a) = list.get(i) {
                out.push_back(a);
            }
        }
    }
    out
}

/// A page of the rotation, `start` entries in, at most `limit` returned.
pub fn active_keepers_page(env: &Env, start: u32, limit: u32) -> Vec<Address> {
    let count = active_keeper_count(env);
    let mut out = Vec::new(env);
    if start >= count || limit == 0 {
        return out;
    }
    let end = start.saturating_add(limit).min(count);
    let mut index = start;
    while index < end {
        if let Some(a) = active_keeper_at(env, index) {
            out.push_back(a);
        }
        index += 1;
    }
    out
}

/// Adds `keeper` to the rotation if it isn't already there, appending to the
/// last page (or opening a new one when it is full). Returns whether it was
/// added. There is no upper bound on the rotation size.
pub fn add_active_keeper(env: &Env, keeper: &Address) -> bool {
    migrate_legacy_rotation(env);
    let count = active_keeper_count(env);
    let pages = if count == 0 {
        0
    } else {
        count.div_ceil(KEEPER_PAGE_SIZE)
    };
    for page in 0..pages {
        if get_page(env, page).contains(keeper) {
            return false;
        }
    }
    let page = if count == 0 {
        0
    } else {
        (count - 1) / KEEPER_PAGE_SIZE
    };
    let mut list = get_page(env, page);
    if list.len() >= KEEPER_PAGE_SIZE {
        let next = page + 1;
        let mut fresh = Vec::new(env);
        fresh.push_back(keeper.clone());
        set_page(env, next, &fresh);
    } else {
        list.push_back(keeper.clone());
        set_page(env, page, &list);
    }
    set_active_keeper_count(env, count + 1);
    true
}

/// Removes `keeper` from the rotation, keeping the staking order of the rest.
/// Later entries shift down by one; a page that empties is dropped.
pub fn remove_active_keeper(env: &Env, keeper: &Address) {
    migrate_legacy_rotation(env);
    let count = active_keeper_count(env);
    if count == 0 {
        return;
    }
    let pages = count.div_ceil(KEEPER_PAGE_SIZE);
    let mut found: Option<(u32, u32)> = None;
    for page in 0..pages {
        let list = get_page(env, page);
        if let Some(i) = list.first_index_of(keeper) {
            found = Some((page, i));
            break;
        }
    }
    let Some((page, index)) = found else {
        return;
    };
    // Collect the whole tail after `index`, shift it down by one, and write
    // the pages back. O(count) only on unbonding, which is not the hot path.
    let mut flat = Vec::new(env);
    for p in 0..pages {
        let list = get_page(env, p);
        for i in 0..list.len() {
            if p == page && i == index {
                continue;
            }
            if let Some(a) = list.get(i) {
                flat.push_back(a);
            }
        }
    }
    let new_count = count - 1;
    let new_pages = if new_count == 0 {
        0
    } else {
        new_count.div_ceil(KEEPER_PAGE_SIZE)
    };
    for p in 0..pages {
        if p >= new_pages {
            remove_page(env, p);
        } else {
            let mut chunk = Vec::new(env);
            let start = p * KEEPER_PAGE_SIZE;
            let end = (start + KEEPER_PAGE_SIZE).min(new_count);
            for i in start..end {
                if let Some(a) = flat.get(i) {
                    chunk.push_back(a);
                }
            }
            set_page(env, p, &chunk);
        }
    }
    set_active_keeper_count(env, new_count);
}

// ---------------------------------------------------------------- targets
pub fn is_target_halted(env: &Env, target: &Address) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::HaltedTarget(target.clone()))
}

pub fn set_target_halted(env: &Env, target: &Address, halted: bool) {
    let key = DataKey::HaltedTarget(target.clone());
    if halted {
        set_persistent(env, &key, &true);
    } else {
        env.storage().persistent().remove(&key);
    }
}
