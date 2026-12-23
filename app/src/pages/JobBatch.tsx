import { useState } from "react";
import { MAX_BATCH, formatAmount, type JobParams, type Limits } from "@sorocron/sdk";
import { Icon } from "../components/Icon";
import { Modal, TxStatus, useTx } from "../components/Modal";
import { Button } from "../components/ui";
import { Link } from "../router";
import { describe } from "../state/registry";

/** The most jobs the SDK's `createJobs` sends at once, and the cap for registries without `limits()`. */
export const MAX_JOBS_PER_BATCH = MAX_BATCH;

/**
 * Most jobs one batch can hold: the registry's `max_batch`, but never more
 * than the SDK accepts, since `createJobs` refuses a larger batch itself.
 */
export const maxJobsPerBatch = (limits: Limits | undefined): number => Math.min(limits?.max_batch ?? MAX_JOBS_PER_BATCH, MAX_JOBS_PER_BATCH);

/** A job waiting in the draft list, with what the review step showed for it. */
export interface DraftJob {
  id: number;
  params: JobParams;
  deposit: bigint;
  /** One line for the list, e.g. `increment(1 argument) every hour`. */
  summary: string;
}

/** The subset of the registry client a batch submission uses. */
export interface BatchClient {
  createJobs(jobs: JobParams[], deposits: bigint[]): Promise<{ hash: string; result: bigint[] }>;
  prepareCreateJob?(params: JobParams, deposit: bigint): Promise<unknown>;
}

/**
 * `create_jobs` is all-or-nothing: one bad job rejects the whole batch with a
 * single error. Simulate each job on its own to find which ones the registry
 * objects to. Nothing is signed or sent.
 */
export async function findFailingJobs(client: BatchClient, drafts: DraftJob[]): Promise<Map<number, string>> {
  const failures = new Map<number, string>();
  if (typeof client.prepareCreateJob !== "function") return failures;
  for (const draft of drafts) {
    try {
      await client.prepareCreateJob(draft.params, draft.deposit);
    } catch (err) {
      failures.set(draft.id, describe(err));
    }
  }
  return failures;
}

export function totalDeposit(drafts: DraftJob[]): bigint {
  return drafts.reduce((sum, d) => sum + d.deposit, 0n);
}

/**
 * The draft list shown above the New job wizard (#236): review the jobs and
 * their total deposit, remove any, and schedule them all in one transaction.
 */
export function JobBatch({
  drafts,
  max = MAX_JOBS_PER_BATCH,
  client,
  onRemove,
  onClear,
}: {
  drafts: DraftJob[];
  /** Most jobs the registry takes in one batch, from `maxJobsPerBatch`. */
  max?: number;
  client: BatchClient | undefined;
  onRemove: (id: number) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState<bigint[]>();
  const [failures, setFailures] = useState<Map<number, string>>(new Map());
  const tx = useTx();

  if (drafts.length === 0 && !open) return null;
  const total = totalDeposit(drafts);
  // Possible after switching to a network with a lower cap.
  const tooMany = drafts.length > max;
  const count = drafts.length === 1 ? "1 job" : `${drafts.length} jobs`;

  const submit = () =>
    tx.run(async () => {
      setFailures(new Map());
      try {
        const sent = await client!.createJobs(
          drafts.map((d) => d.params),
          drafts.map((d) => d.deposit),
        );
        setIds(sent.result);
        onClear();
        return sent;
      } catch (err) {
        setFailures(await findFailingJobs(client!, drafts));
        throw err;
      }
    });

  return (
    <section className="card" aria-label="Jobs to schedule together" style={{ marginBottom: "1rem" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "1rem" }}>
        <h2 style={{ margin: 0 }}>
          {count} to schedule together <small className="field-hint">(up to {max})</small>
        </h2>
        <span>
          Total deposit <strong>{formatAmount(total)} XLM</strong>
        </span>
      </header>
      <ol className="facts" style={{ listStyle: "none", padding: 0 }}>
        {drafts.map((d, i) => (
          <li key={d.id} style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
            <span className="arg-index">{i + 1}</span>
            <span style={{ flex: 1 }}>
              <span className="mono">{d.summary}</span>
              {failures.has(d.id) && (
                <span className="field-error" role="alert" style={{ display: "block" }}>
                  {failures.get(d.id)}
                </span>
              )}
            </span>
            <span>{formatAmount(d.deposit)} XLM</span>
            <button type="button" className="icon-btn" aria-label={`Remove job ${i + 1}`} onClick={() => onRemove(d.id)}>
              <Icon name="close" size={16} />
            </button>
          </li>
        ))}
      </ol>
      {tooMany && (
        <p className="field-error" role="alert">
          This registry takes at most {max} {max === 1 ? "job" : "jobs"} in a batch. Remove {drafts.length - max} to continue.
        </p>
      )}
      <footer style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem" }}>
        <Button variant="ghost" onClick={onClear}>
          Clear list
        </Button>
        <Button
          variant="primary"
          disabled={!client || drafts.length === 0 || tooMany}
          onClick={() => {
            tx.reset();
            setIds(undefined);
            setOpen(true);
          }}
        >
          Schedule {count}
        </Button>
      </footer>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        locked={tx.phase === "pending"}
        size="sm"
        title={tx.phase === "done" ? "Jobs scheduled" : `Schedule ${count}?`}
        description={
          tx.phase === "done"
            ? "Keepers will pick each one up at its first run time."
            : `${formatAmount(total)} XLM moves from your account into the registry's escrow in one transaction. If the registry rejects any job, none are created.`
        }
        footer={
          tx.phase === "done" ? (
            <Button variant="primary" onClick={() => setOpen(false)}>
              Done
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setOpen(false)} disabled={tx.phase === "pending"}>
                Cancel
              </Button>
              <Button variant="primary" data-autofocus disabled={tx.phase === "pending" || drafts.length === 0 || tooMany} onClick={submit}>
                {tx.phase === "pending" ? "Confirming…" : `Deposit ${formatAmount(total)} XLM`}
              </Button>
            </>
          )
        }
      >
        <TxStatus tx={tx} success={ids ? `Jobs ${ids.map((id) => `#${id}`).join(", ")} are live` : "Jobs are live"} />
        {tx.phase === "error" && failures.size > 0 && (
          <p className="field-error" role="alert">
            {failures.size === 1 ? "1 job was" : `${failures.size} jobs were`} rejected; see the list. Fix or remove {failures.size === 1 ? "it" : "them"} and try again.
          </p>
        )}
        {ids && ids.length > 0 && (
          <p>
            {ids.map((id, i) => (
              <span key={String(id)}>
                {i > 0 && ", "}
                <Link to={{ name: "job", id }} onClick={() => setOpen(false)}>
                  Job #{String(id)}
                </Link>
              </span>
            ))}
          </p>
        )}
      </Modal>
    </section>
  );
}
