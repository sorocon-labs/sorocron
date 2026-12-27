/**
 * High-level client for the SoroCron registry. Wraps the stellar-sdk
 * contract client (built from the on-chain spec) with typed methods,
 * camelCase names, readable errors and a single send path.
 *
 *   const cron = await SoroCron.connect({ network: TESTNET });
 *   const jobs = await cron.allJobs();
 *
 * Pass `publicKey` and `signTransaction` (Freighter's, or a Keypair) to send
 * transactions; reads work without them.
 */
import { Address, contract, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { checkKeeperAuth } from "./auth.js";
import { RestoreRequiredError, SoroCronError, parseContractError } from "./errors.js";
import type { NetworkConfig } from "./networks.js";
import {
  fetchEvents,
  offersTo,
  toExecution,
  topicFilter,
  type EventPage,
  type Execution,
  type FetchEventsOptions,
  type RegistryEvent,
} from "./events.js";
import { decodeTtlExtended, type TtlExtendedEvent } from "./ttlEvents.js";
import type { AutoFunding, Config, Job, JobParams, JobState, JobUpdate, Keeper, KeeperStats, Limits, PendingUpgrade } from "./types.js";
import { suggestFee, type FeeSuggestion, type JobCall, type SuggestFeeOptions } from "./fees.js";

export interface ConnectOptions {
  network: NetworkConfig;
  /** Override the network's registry address. */
  contractId?: string;
  /** Account that signs and pays for transactions. */
  publicKey?: string;
  signTransaction?: contract.ClientOptions["signTransaction"];
  /**
   * Signs Soroban authorization entries for accounts other than the
   * transaction source. Needed when a channel account submits a
   * transaction on behalf of a keeper (see `execute`'s `keeper` argument).
   */
  signAuthEntry?: contract.ClientOptions["signAuthEntry"];
}

export interface Sent<T> {
  hash: string;
  result: T;
}

/** A simulated transaction: what it would return and cost, ready to send. */
export interface Prepared<T> {
  result: T;
  /** Resource fee from simulation, in stroops (excludes the inclusion fee). */
  resourceFee: bigint;
  send(): Promise<Sent<T>>;
}

/**
 * A simulated transaction that this client will not sign or send: what
 * admin tooling passes around for a multisig to sign and submit.
 */
export interface UnsignedTransaction<T> {
  /** The assembled transaction envelope (base64 XDR), simulated, with no signatures. */
  xdr: string;
  result: T;
  /** Resource fee from simulation, in stroops (excludes the inclusion fee). */
  resourceFee: bigint;
  /**
   * Accounts other than the transaction source whose authorization entries
   * must be signed before submitting. Empty when the source is the admin.
   */
  signers: string[];
}

/**
 * Fallback page size for registries without `limits()`. It mirrors
 * `MAX_GET_JOBS_LIMIT` in contracts/registry/src/lib.rs, the most `get_jobs`
 * returns in one call: if it were larger, `getJobs` would silently return
 * fewer jobs than asked and `allJobs` could skip some. `client.test.ts`
 * fails when the two differ. Registries with `limits()` report their own.
 */
export const PAGE_SIZE = 50;

/**
 * Most items `create_jobs`, `execute_batch` and `withdraw_stakes` accept in
 * one call. It mirrors `MAX_BATCH` in contracts/registry/src/lib.rs
 * (`client.test.ts` fails when the two differ); `limits().max_batch` reads
 * it from a deployed registry. The SDK checks it before simulating, so an
 * oversized batch fails without an RPC round trip.
 */
export const MAX_BATCH = 20;

/** Most `get_job` reads `jobsOf` has in flight at once. */
export const JOBS_OF_CONCURRENCY = 10;

export interface RecentExecutionsOptions {
  /**
   * First ledger to read. Default: about a day back. Clamped to what the
   * RPC server still holds, so `1` means "as far back as it keeps".
   */
  startLedger?: number;
  /**
   * Keep at most this many runs, the newest ones; the result's `truncated`
   * says whether older ones were dropped. Default: every run found.
   */
  limit?: number;
  /** Events per RPC request (RPC maximum 10,000). Default 1,000. */
  pageSize?: number;
}

/** `JobExecuted` receipts, oldest first. `truncated` is set when `limit` dropped older runs. */
export type RecentExecutions = Execution[] & { truncated: boolean };

export interface JobExecutionsOptions {
  /** First ledger to search. Default: as far back as the RPC server keeps events. */
  startLedger?: number;
  /** Return at most this many runs, the newest ones. Default: every run found. */
  limit?: number;
  /** Events per RPC request (RPC maximum 10,000). Default 1,000. */
  pageSize?: number;
}

export interface TtlEventsOptions extends JobExecutionsOptions {
  /** The TTL Guardian to read. Default: the network's `contracts.ttlGuardian`. */
  guardian?: string;
}

type Method = (args?: Record<string, unknown>) => Promise<contract.AssembledTransaction<unknown>>;

export class SoroCron {
  /**
   * Inclusion fee in stroops for transactions this client sends. Unset uses
   * the network minimum. Keepers raise it when the network is congested.
   */
  inclusionFee?: number;

  /**
   * Seconds an unsigned admin transaction stays valid after it is built.
   * Unset uses stellar-sdk's default of five minutes; raise it when a
   * multisig needs longer to collect signatures.
   */
  adminTimeout?: number;

  private constructor(
    private readonly client: contract.Client & Record<string, Method>,
    readonly contractId: string,
    readonly network: NetworkConfig,
    readonly publicKey?: string,
    private readonly signAuthEntry?: contract.ClientOptions["signAuthEntry"],
  ) {}

  static async connect(options: ConnectOptions): Promise<SoroCron> {
    const contractId = options.contractId ?? options.network.contracts.registry;
    const client = await contract.Client.from({
      contractId,
      rpcUrl: options.network.rpcUrl,
      networkPassphrase: options.network.networkPassphrase,
      publicKey: options.publicKey,
      signTransaction: options.signTransaction,
      signAuthEntry: options.signAuthEntry,
      allowHttp: options.network.rpcUrl.startsWith("http://"),
    });
    if (client.spec && typeof client.spec.errorCases === "function") {
      for (const errorCase of client.spec.errorCases()) {
        if (!errorCase.doc || !errorCase.doc.toString()) {
          const name = errorCase.name?.toString?.() ?? "";
          (errorCase as any).doc = {
            toString: () => name,
          };
        }
      }
    }
    return new SoroCron(
      client as contract.Client & Record<string, Method>,
      contractId,
      options.network,
      options.publicKey,
      options.signAuthEntry,
    );
  }

  // ---------------------------------------------------------------- reads

  private async read<T>(method: string, args?: Record<string, unknown>): Promise<T> {
    const fn = this.client[method];
    if (typeof fn !== "function") {
      throw new Error(`Registry ${this.contractId} has no "${method}" function (older version?)`);
    }
    const tx = await fn.call(this.client, args);
    return unwrapResult<T>(tx.result);
  }

  config(): Promise<Config> {
    return this.read("config");
  }

  limits(): Promise<Limits> {
    return this.read("limits");
  }

  /** Interface version, or 2 for registries deployed before `version()` existed. */
  async version(): Promise<number> {
    try {
      return await this.read<number>("version");
    } catch {
      return 2;
    }
  }

  jobCount(): Promise<bigint> {
    return this.read("job_count");
  }

  getJob(jobId: bigint): Promise<Job | undefined> {
    return this.read("get_job", { job_id: jobId });
  }

  /**
   * A job's call arguments exactly as stored, or `undefined` when the job
   * doesn't exist. `getJob` decodes them to plain values, which lose their
   * types (a `u32` and a `u64` both come back as numbers), so `updateJob`
   * needs these to resend the arguments unchanged.
   */
  async getJobArgs(jobId: bigint): Promise<xdr.ScVal[] | undefined> {
    const tx = await this.client["get_job"].call(this.client, { job_id: jobId });
    return jobArgs(tx.simulationData.result.retval);
  }

  async getJobs(start: bigint, limit?: number): Promise<Job[]> {
    return this.read("get_jobs", { start, limit: limit ?? (await this.pageSize()) });
  }

  /**
   * Every live job, fetched a page at a time. Falls back to one `get_job`
   * per id on registries deployed before `get_jobs` existed.
   */
  async allJobs(): Promise<Job[]> {
    const count = await this.jobCount();
    if (typeof this.client["get_jobs"] !== "function") {
      const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i));
      const jobs = await Promise.all(ids.map((id) => this.getJob(id)));
      return jobs.filter((job): job is Job => job !== undefined);
    }
    const pageSize = await this.pageSize();
    const pages: Promise<Job[]>[] = [];
    for (let start = 0n; start < count; start += BigInt(pageSize)) {
      pages.push(this.getJobs(start, pageSize));
    }
    return (await Promise.all(pages)).flat();
  }

  /**
   * Ids of the jobs in `[start, start + limit)` that are due now. `limit`
   * counts the ids checked, not the ids returned, so a short or empty page
   * doesn't mean there are no more. Empty while the registry is paused.
   */
  async dueJobs(start: bigint, limit?: number): Promise<bigint[]> {
    return this.read("due_jobs", { start, limit: limit ?? (await this.pageSize()) });
  }

  /** Ids of every job due now, in id order, checking a page of ids at a time up to `jobCount()`. */
  async allDueJobs(): Promise<bigint[]> {
    const count = await this.jobCount();
    const pageSize = await this.pageSize();
    const pages: Promise<bigint[]>[] = [];
    for (let start = 0n; start < count; start += BigInt(pageSize)) {
      pages.push(this.dueJobs(start, pageSize));
    }
    return (await Promise.all(pages)).flat();
  }

  async jobsByOwner(owner: string): Promise<bigint[]> {
    if (typeof this.client["jobs_by_owner_page"] !== "function") {
      return this.read("jobs_by_owner", { owner });
    }

    const pageSize = await this.pageSize();
    const ids: bigint[] = [];
    for (let start = 0; ; start += pageSize) {
      const page = await this.read<bigint[]>("jobs_by_owner_page", { owner, start, limit: pageSize });
      for (const id of page) ids.push(id);
      if (page.length < pageSize) return ids;
    }
  }

  /**
   * An owner's jobs, in id order: `jobsByOwner`'s ids, each read with
   * `get_job`, at most `JOBS_OF_CONCURRENCY` at a time. Ids whose job no
   * longer exists (cancelled, or finished and removed) are skipped.
   */
  async jobsOf(owner: string, options: { concurrency?: number } = {}): Promise<Job[]> {
    const concurrency = options.concurrency ?? JOBS_OF_CONCURRENCY;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
    }
    const ids = [...new Set(await this.jobsByOwner(owner))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const jobs = await mapLimit(ids, concurrency, (id) => this.getJob(id));
    return jobs.filter((job): job is Job => job !== undefined);
  }

  private async pageSize(): Promise<number> {
    if (typeof this.client["limits"] !== "function") return PAGE_SIZE;
    const { max_get_jobs_limit: pageSize } = await this.limits();
    if (!Number.isSafeInteger(pageSize) || pageSize <= 0) {
      throw new Error(`Registry ${this.contractId} returned an invalid max_get_jobs_limit`);
    }
    return pageSize;
  }

  /** The small per-run part of a job: one ledger entry, cheapest to poll. */
  getJobState(jobId: bigint): Promise<JobState | undefined> {
    return this.read("get_job_state", { job_id: jobId });
  }

  getKeeper(keeper: string): Promise<Keeper | undefined> {
    return this.read("get_keeper", { keeper });
  }

  /** Executions, average lateness, missed windows and any stake slashed before v5. */
  keeperStats(keeper: string): Promise<KeeperStats | undefined> {
    return this.read("keeper_stats", { keeper });
  }

  /**
   * Keepers in the assigned-window rotation, in staking order. Uses the
   * paged view when available and falls back to the compatibility view on
   * registries deployed before `active_keepers_page` existed.
   */
  async activeKeepers(): Promise<string[]> {
    if (typeof this.client["active_keepers_page"] !== "function") {
      return this.read("active_keepers");
    }

    const pageSize = await this.pageSize();
    const keepers: string[] = [];
    for (let start = 0; ; start += pageSize) {
      const page = await this.read<string[]>("active_keepers_page", { start, limit: pageSize });
      keepers.push(...page);
      if (page.length < pageSize) return keepers;
    }
  }

  /** The keeper reserved for the job's next run, if assigned windows are on. */
  assignedKeeper(jobId: bigint): Promise<string | undefined> {
    return this.read("assigned_keeper", { job_id: jobId });
  }

  isTargetHalted(target: string): Promise<boolean> {
    return this.read("is_target_halted", { target });
  }

  /** The fee a run would pay now, including any late-run ramp. */
  currentFee(jobId: bigint): Promise<bigint | undefined> {
    return this.read("current_fee", { job_id: jobId });
  }

  /** Account proposed as the job's new owner that hasn't accepted yet (v5+). */
  pendingJobOwner(jobId: bigint): Promise<string | undefined> {
    return this.read("pending_job_owner", { job_id: jobId });
  }

  /**
   * Jobs offered to `address` with `propose_job_owner` that it hasn't
   * accepted yet (v5+). Finds offers in the RPC server's retained events
   * and confirms each with `pending_job_owner`, so
   * withdrawn and accepted offers drop out. Older offers are only found by
   * asking `pendingJobOwner` for the job directly.
   */
  async handoversTo(address: string): Promise<bigint[]> {
    const latest = (await this.server.getLatestLedger()).sequence;
    const page = await this.events({
      startLedger: Math.max(1, latest - 7 * 17_280),
      topics: [topicFilter("job_owner_proposed", 1)],
      limit: 1_000,
    });
    const offered = offersTo(page.events, address);
    const confirmed = await Promise.all(
      offered.map(async (id) => ((await this.pendingJobOwner(id).catch(() => undefined)) === address ? id : undefined)),
    );
    return confirmed.filter((id): id is bigint => id !== undefined);
  }

  /** Code upgrade the admin has announced, if any (v5+). */
  pendingUpgrade(): Promise<PendingUpgrade | undefined> {
    return this.read("pending_upgrade");
  }

  /** Account proposed with `propose_admin` that hasn't accepted yet. */
  pendingAdmin(): Promise<string | undefined> {
    return this.read("pending_admin");
  }

  /** Seconds an announced upgrade waits before it can be installed (v5+). */
  upgradeDelay(): Promise<bigint> {
    return this.read("upgrade_delay");
  }

  // --------------------------------------------------------------- events

  /** Soroban RPC client for this network. */
  get server(): rpc.Server {
    return new rpc.Server(this.network.rpcUrl, { allowHttp: this.network.rpcUrl.startsWith("http://") });
  }

  /**
   * A `fee_per_run` that covers what a keeper pays to run this call, with a
   * margin; see `suggestFee`. Throws `FeeEstimateError` when the call can't
   * be simulated.
   */
  suggestFee(call: JobCall, options?: SuggestFeeOptions): Promise<FeeSuggestion> {
    return suggestFee(this.server, this.network.networkPassphrase, call, options);
  }

  /** Raw registry events; see `fetchEvents`. */
  events(options: FetchEventsOptions = {}): Promise<EventPage> {
    return fetchEvents(this.server, this.contractId, options);
  }

  /**
   * Recent `JobExecuted` receipts, newest last. The RPC server filters by
   * the event's topic, so funding, staking and other events neither use up
   * a page nor get downloaded, and pages are followed up to the latest
   * ledger. With `limit`, only the newest `limit` runs are kept (memory
   * stays bounded however busy the registry is) and `truncated` says
   * whether older ones were dropped.
   */
  async recentExecutions(options: RecentExecutionsOptions = {}): Promise<RecentExecutions> {
    const { limit: cap, pageSize = 1_000 } = options;
    if (cap !== undefined && (!Number.isSafeInteger(cap) || cap < 0)) {
      throw new RangeError(`limit must be a non-negative integer, got ${cap}`);
    }
    // job_executed's topics are the name, the job id and the keeper.
    const topics = [topicFilter("job_executed", 2)];
    const runs: Execution[] = [];
    let truncated = false;
    let cursor: string | undefined;
    for (;;) {
      const page = await fetchEvents(
        this.server,
        this.contractId,
        cursor === undefined ? { startLedger: options.startLedger, topics, limit: pageSize } : { cursor, topics, limit: pageSize },
      );
      for (const event of page.events) {
        const run = toExecution(event);
        if (run) runs.push(run);
      }
      if (cap !== undefined && runs.length > cap) {
        runs.splice(0, runs.length - cap);
        truncated = true;
      }
      // A short page is the end; a cursor that doesn't move would loop forever.
      if (page.events.length < pageSize || !page.cursor || page.cursor === cursor) break;
      cursor = page.cursor;
    }
    return Object.assign(runs, { truncated });
  }

  /**
   * One job's `JobExecuted` receipts, newest first. The RPC server filters by
   * the job id topic, so other jobs' events are never downloaded, and pages
   * are followed until the server has nothing newer. Only runs inside the
   * server's event retention window (hours to a week) are found.
   */
  async jobExecutions(jobId: bigint, options: JobExecutionsOptions = {}): Promise<Execution[]> {
    const topics = [topicFilter("job_executed", [nativeToScVal(jobId, { type: "u64" }), "*"])];
    const runs = (await this.allEvents(this.contractId, topics, options))
      .map(toExecution)
      .filter((run): run is Execution => run?.jobId === jobId);
    return newestFirst(runs, options.limit);
  }

  /**
   * When the TTL Guardian last extended `contract` (#224): its
   * `TtlExtended` events for that contract, newest first. The RPC server
   * filters by the contract topic, and only events inside its retention
   * window (hours to a week) are found.
   */
  async ttlEvents(contract: string, options: TtlEventsOptions = {}): Promise<TtlExtendedEvent[]> {
    const guardian = options.guardian ?? this.network.contracts.ttlGuardian;
    if (!guardian) throw new Error("No TTL Guardian on this network: pass `guardian`.");
    const topics = [topicFilter("ttl_extended", [Address.fromString(contract).toScVal()])];
    const extended = (await this.allEvents(guardian, topics, options))
      .map(decodeTtlExtended)
      .filter((e): e is TtlExtendedEvent => e?.contract === contract);
    return newestFirst(extended, options.limit);
  }

  /** Every event on `contractId` matching `topics`, oldest first, following pages. */
  private async allEvents(
    contractId: string,
    topics: string[][],
    options: Pick<JobExecutionsOptions, "startLedger" | "pageSize">,
  ): Promise<RegistryEvent[]> {
    const limit = options.pageSize ?? 1_000;
    const events: RegistryEvent[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await fetchEvents(
        this.server,
        contractId,
        cursor === undefined ? { startLedger: options.startLedger ?? 1, topics, limit } : { cursor, topics, limit },
      );
      events.push(...page.events);
      // A short page is the end; a cursor that doesn't move would loop forever.
      if (page.events.length < limit || !page.cursor || page.cursor === cursor) break;
      cursor = page.cursor;
    }
    return events;
  }

  /** Authoritative due check, including the job's resolver. */
  isDue(jobId: bigint): Promise<boolean> {
    return this.read("is_due", { job_id: jobId });
  }

  // --------------------------------------------------------------- writes

  /**
   * Builds and simulates a call with this client's account as the source.
   * Throws `SoroCronError` if the simulation says the contract would reject
   * it, so nothing is sent for a doomed call.
   */
  private async simulate<T>(
    method: string,
    args: Record<string, unknown>,
    timeoutInSeconds?: number,
  ): Promise<{ tx: contract.AssembledTransaction<unknown>; result: T; resourceFee: bigint }> {
    if (!this.publicKey) throw new Error("Connect a wallet (publicKey + signTransaction) to send transactions");
    const fn = this.client[method] as unknown as (
      args: Record<string, unknown>,
      options?: contract.MethodOptions,
    ) => Promise<contract.AssembledTransaction<unknown>>;
    if (typeof fn !== "function") {
      throw new Error(`Registry ${this.contractId} has no "${method}" function (older version?)`);
    }
    let tx: contract.AssembledTransaction<unknown>;
    try {
      const options: contract.MethodOptions = {};
      if (this.inclusionFee) options.fee = String(this.inclusionFee);
      if (timeoutInSeconds) options.timeoutInSeconds = timeoutInSeconds;
      tx = await fn.call(this.client, args, Object.keys(options).length ? options : undefined);
    } catch (err) {
      throw parseContractError(err) ?? err;
    }
    const simulation = tx.simulation;
    if (simulation && rpc.Api.isSimulationRestore(simulation)) {
      const preamble = simulation.restorePreamble;
      throw new RestoreRequiredError(BigInt(preamble.minResourceFee), async () => {
        const restored = await tx.restoreFootprint(preamble);
        if (restored.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
          throw new Error(`Restore transaction ${restored.status.toLowerCase()}`);
        }
        return { hash: restored.txHash };
      });
    }
    const result = unwrapResult<T>(tx.result);
    if (method === "execute" || method === "execute_batch") {
      // Keepers sign what simulation recorded, so never more than this call.
      checkKeeperAuth(tx.simulationData.result.auth, this.contractId, method);
    }
    const resourceFee = BigInt(tx.simulationData?.transactionData.resourceFee ?? 0n);
    return { tx, result, resourceFee };
  }

  private async prepare<T>(method: string, args: Record<string, unknown>): Promise<Prepared<T>> {
    const { tx, result, resourceFee } = await this.simulate<T>(method, args);
    return {
      result,
      resourceFee,
      send: async () => {
        try {
          // Other accounts whose authorization the call needs (a keeper, when
          // a channel account is the transaction source) sign their entries.
          for (const address of tx.needsNonInvokerSigningBy()) {
            if (!this.signAuthEntry) throw new Error(`${address} must authorize this call; pass signAuthEntry`);
            await tx.signAuthEntries({ address, signAuthEntry: this.signAuthEntry });
          }
          const sent = await tx.signAndSend();
          return { hash: sent.sendTransactionResponse?.hash ?? "", result };
        } catch (err) {
          throw parseContractError(err) ?? err;
        }
      },
    };
  }

  private async send<T>(method: string, args: Record<string, unknown>): Promise<Sent<T>> {
    return (await this.prepare<T>(method, args)).send();
  }

  /** Simulates a call and returns it unsigned, with no way to send it from here. */
  private async prepareUnsigned<T>(method: string, args: Record<string, unknown> = {}): Promise<UnsignedTransaction<T>> {
    if (!this.publicKey) throw new Error("Connect with publicKey set to the account that will sign (the admin) to build admin transactions");
    const { tx, result, resourceFee } = await this.simulate<T>(method, args, this.adminTimeout);
    return { xdr: tx.toXDR(), result, resourceFee, signers: tx.needsNonInvokerSigningBy() };
  }

  createJob(params: JobParams, deposit: bigint): Promise<Sent<bigint>> {
    return this.send("create_job", { owner: this.publicKey, params, deposit });
  }

  /**
   * Creates up to `MAX_BATCH` jobs in one transaction. An empty or
   * oversized batch, or `deposits` of a different length, is rejected with
   * the contract's own `SoroCronError` before anything is simulated.
   */
  async createJobs(jobs: JobParams[], deposits: bigint[]): Promise<Sent<bigint[]>> {
    checkBatch(jobs.length);
    if (deposits.length !== jobs.length) throw parseContractError("LengthMismatch")!;
    return this.send("create_jobs", { owner: this.publicKey, jobs, deposits });
  }

  /**
   * Simulates `create_job` without signing or sending it. `create_jobs` is
   * all-or-nothing, so when a batch is rejected this tells which job the
   * registry objects to: the promise rejects with that job's `SoroCronError`.
   */
  prepareCreateJob(params: JobParams, deposit: bigint): Promise<Prepared<bigint>> {
    return this.prepare("create_job", { owner: this.publicKey, params, deposit });
  }

  updateJob(jobId: bigint, update: JobUpdate): Promise<Sent<void>> {
    return this.send("update_job", { job_id: jobId, update });
  }

  /**
   * Simulates `update_job` without signing or sending it: the registry's
   * verdict on `update` and its resource fee. `send()` submits it.
   */
  prepareUpdateJob(jobId: bigint, update: JobUpdate): Promise<Prepared<void>> {
    return this.prepare("update_job", { job_id: jobId, update });
  }

  fundJob(jobId: bigint, amount: bigint): Promise<Sent<bigint>> {
    return this.send("fund_job", { from: this.publicKey, job_id: jobId, amount });
  }

  /**
   * Pull `amount` from this job owner's approved SEP-41 allowance when the
   * balance falls below `belowRuns` fees. Pass zero for both values to clear
   * the policy; a failed pull never reverts the run that triggered it.
   */
  setAutoFunding(jobId: bigint, amount: bigint, belowRuns: number): Promise<Sent<void>> {
    return this.send("set_auto_funding", { job_id: jobId, amount, below_runs: belowRuns });
  }

  getAutoFunding(jobId: bigint): Promise<AutoFunding | null> {
    return this.read("get_auto_funding", { job_id: jobId });
  }

  setJobActive(jobId: bigint, active: boolean): Promise<Sent<void>> {
    return this.send("set_job_active", { job_id: jobId, active });
  }

  withdrawJobBalance(jobId: bigint, amount: bigint): Promise<Sent<bigint>> {
    return this.send("withdraw_job_balance", { job_id: jobId, amount });
  }

  cancelJob(jobId: bigint): Promise<Sent<bigint>> {
    return this.send("cancel_job", { job_id: jobId });
  }

  /**
   * Starts handing a job to `newOwner`, who completes it with
   * `acceptJobOwner`. Proposing this client's own account withdraws a
   * pending proposal (v5+).
   */
  proposeJobOwner(jobId: bigint, newOwner: string): Promise<Sent<void>> {
    return this.send("propose_job_owner", { job_id: jobId, new_owner: newOwner });
  }

  /** Takes over a job proposed to this client's account (v5+). */
  acceptJobOwner(jobId: bigint): Promise<Sent<void>> {
    return this.send("accept_job_owner", { job_id: jobId });
  }

  /**
   * Runs a due job. `keeper` (default: this client's account) is the staked
   * keeper that gets paid; when it differs from the transaction source, the
   * keeper's auth entry is signed with `signAuthEntry`.
   */
  execute(jobId: bigint, keeper = this.publicKey): Promise<Sent<void>> {
    return this.send("execute", { keeper, job_id: jobId });
  }

  executeBatch(jobIds: bigint[], keeper = this.publicKey): Promise<Sent<boolean[]>> {
    return this.send("execute_batch", { keeper, job_ids: jobIds });
  }

  /** Simulates `execute_batch`: which jobs would run and what it would cost. */
  prepareExecuteBatch(jobIds: bigint[], keeper = this.publicKey): Promise<Prepared<boolean[]>> {
    return this.prepare("execute_batch", { keeper, job_ids: jobIds });
  }

  stake(amount: bigint): Promise<Sent<bigint>> {
    return this.send("stake", { keeper: this.publicKey, amount });
  }

  beginUnbonding(): Promise<Sent<bigint>> {
    return this.send("begin_unbonding", { keeper: this.publicKey });
  }

  withdrawStake(): Promise<Sent<bigint>> {
    return this.send("withdraw_stake", { keeper: this.publicKey });
  }

  /**
   * Pays out every listed keeper whose unbonding has finished. Anyone may
   * send it. An empty list or one over `MAX_BATCH` is rejected with the
   * contract's `InvalidBatchSize` before anything is simulated.
   */
  async withdrawStakes(keepers: string[]): Promise<Sent<bigint[]>> {
    checkBatch(keepers.length);
    return this.send("withdraw_stakes", { keepers });
  }

  // ---------------------------------------------------------------- admin
  //
  // Unsigned and simulated, with this client's `publicKey` (the admin, often
  // a multisig) as the source. Nothing here signs or sends: pass `xdr` to the
  // signers and submit it once it carries enough signatures.

  /** `set_executor`: connects the executor contract. Works only once. */
  prepareSetExecutor(executor: string): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_executor", { executor });
  }

  /** `propose_admin`: starts an admin handover; replaces any pending proposal. */
  prepareProposeAdmin(newAdmin: string): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("propose_admin", { new_admin: newAdmin });
  }

  /**
   * `accept_admin`: completes a handover. Signed by the proposed admin, so
   * connect with that account as `publicKey`.
   */
  prepareAcceptAdmin(): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("accept_admin");
  }

  /** `cancel_admin_proposal`: withdraws a pending admin proposal. */
  prepareCancelAdminProposal(): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("cancel_admin_proposal");
  }

  /** `set_paused`: the registry-wide emergency switch. */
  prepareSetPaused(paused: boolean): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_paused", { paused });
  }

  /** `set_target_halted`: stops (or resumes) every job that calls `target`. */
  prepareSetTargetHalted(target: string, halted: boolean): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_target_halted", { target, halted });
  }

  /** `set_min_stake`: the stake a keeper needs, in the stake token's smallest unit. */
  prepareSetMinStake(minStake: bigint): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_min_stake", { min_stake: minStake });
  }

  /** `set_min_interval`: the shortest interval new jobs may use, in seconds; `0n` disables it. */
  prepareSetMinInterval(minInterval: bigint): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_min_interval", { min_interval: minInterval });
  }

  /** `set_max_args`: the most arguments a job may store; `0` disables the check. */
  prepareSetMaxArgs(maxArgs: number): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_max_args", { max_args: maxArgs });
  }

  /**
   * `set_protocol_fee`: sends `protocolFeeBps` of every run's fee to
   * `treasury`. `0` turns it off; a non-zero fee needs a treasury.
   */
  prepareSetProtocolFee(protocolFeeBps: number, treasury?: string): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_protocol_fee", { protocol_fee_bps: protocolFeeBps, treasury });
  }

  /** `set_max_failures`: consecutive target failures before a job pauses itself; `0` never pauses. */
  prepareSetMaxFailures(maxFailures: number): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_max_failures", { max_failures: maxFailures });
  }

  /** `set_keeper_windows`: assigned-keeper window length in seconds; `0n` is first come, first served. */
  prepareSetKeeperWindows(gracePeriod: bigint): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_keeper_windows", { grace_period: gracePeriod });
  }

  /** `set_unbonding_epoch`: groups unbonding into epochs of this many seconds; `0n` disables them. */
  prepareSetUnbondingEpoch(unbondingEpoch: bigint): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_unbonding_epoch", { unbonding_epoch: unbondingEpoch });
  }

  /** `set_upgrade_delay`: seconds an announced upgrade waits; never below the unbonding time. */
  prepareSetUpgradeDelay(upgradeDelay: bigint): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("set_upgrade_delay", { upgrade_delay: upgradeDelay });
  }

  /**
   * `propose_upgrade`: announces new registry code. `wasmHash` is the
   * uploaded WASM's 32-byte hash, as bytes or 64 hex characters. The result
   * is when the upgrade can be applied (Unix seconds).
   */
  async prepareProposeUpgrade(wasmHash: Uint8Array | string): Promise<UnsignedTransaction<bigint>> {
    return this.prepareUnsigned("propose_upgrade", { wasm_hash: toWasmHash(wasmHash) });
  }

  /** `apply_upgrade`: installs the pending upgrade once its delay has passed. */
  prepareApplyUpgrade(): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("apply_upgrade");
  }

  /** `cancel_upgrade`: withdraws the pending upgrade. */
  prepareCancelUpgrade(): Promise<UnsignedTransaction<void>> {
    return this.prepareUnsigned("cancel_upgrade");
  }
}

/** A WASM hash as 32 bytes, from bytes or 64 hex characters. */
function toWasmHash(hash: Uint8Array | string): Uint8Array {
  const bytes =
    typeof hash !== "string"
      ? Uint8Array.from(hash)
      : /^[0-9a-fA-F]{64}$/.test(hash)
        ? Uint8Array.from(hash.match(/../g)!, (h) => parseInt(h, 16))
        : undefined;
  if (bytes?.length !== 32) throw new Error("wasmHash must be 32 bytes or 64 hex characters");
  return bytes;
}

/** Unwraps a contract `Result` from a simulation, throwing SoroCronError on `Err`. */
/**
 * The `args` of a job from `get_job`'s raw return value (a `Job` map, or
 * void for a job that doesn't exist), without decoding them.
 */
export function jobArgs(value: xdr.ScVal | undefined): xdr.ScVal[] | undefined {
  if (value?.type !== "scvMap") return undefined;
  for (const { key, val } of value.map ?? []) {
    if (key.type === "scvSymbol" && key.sym.toString() === "args") {
      return val.type === "scvVec" ? [...(val.vec ?? [])] : undefined;
    }
  }
  return undefined;
}

export function unwrapResult<T>(value: unknown): T {
  if (value && typeof value === "object" && "isErr" in value && typeof value.isErr === "function") {
    const result = value as { isErr(): boolean; unwrap(): T; unwrapErr(): unknown };
    if (result.isErr()) {
      const err = result.unwrapErr();
      const parsed = parseContractError(err);
      if (parsed) throw parsed;
      const msg =
        (err as any)?.message ||
        (err as any)?.name ||
        (err as any)?.code ||
        JSON.stringify(err);
      throw new Error(`Contract error: ${msg}`);
    }
    return result.unwrap();
  }
  return value as T;
}

export { SoroCronError };

/** Events arrive oldest first; callers want the newest, `limit` of them. */
/** The contract's batch-size check, done before simulating: same error, no RPC call. */
function checkBatch(length: number): void {
  if (length === 0 || length > MAX_BATCH) throw parseContractError("InvalidBatchSize")!;
}

/** `map` with at most `concurrency` calls in flight; results keep `items`' order. */
async function mapLimit<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function newestFirst<T>(items: T[], limit: number | undefined): T[] {
  items.reverse();
  return limit === undefined ? items : items.slice(0, limit);
}
