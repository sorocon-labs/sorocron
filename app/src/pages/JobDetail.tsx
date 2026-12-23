import { useEffect, useState } from "react";
import { currentFee, describeSchedule, formatAmount, formatDuration, jobStatus, runsRemaining, type FeeSuggestion, type Job } from "@sorocron/sdk";
import { AssignedKeeper } from "../components/AssignedKeeper";
import { Icon } from "../components/Icon";
import { Address, Badge, Button, Card, Empty, Facts, Meter, PageHeader, Skeleton, StatusBadge, relative } from "../components/ui";
import { Modal } from "../components/Modal";
import { AmountModal, AutoFundingModal, ConfirmModal, TransferModal } from "../modals";
import { Link, navigate } from "../router";
import { useJob } from "../state/jobs";
import { useNow, useRegistry } from "../state/registry";
import { useWallet } from "../state/wallet";
import { cachedFeeSuggestion } from "../state/feeSuggestions";
import { EditJobModal } from "./EditJob";
import { RunHistory } from "../components/RunHistory";

type Dialog = "fund" | "withdraw" | "auto-fund" | "pause" | "cancel" | "manage" | "transfer" | "withdraw-offer" | "accept" | "edit" | "raise-fee" | null;

export function JobDetail({ id }: { id: bigint }) {
  const { cron, handovers, version } = useRegistry();
  // One `get_job`, not the full list (#335).
  const { job, loading } = useJob(id);
  const { account, promptConnect } = useWallet();
  const now = useNow();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [targetHalted, setTargetHalted] = useState(false);
  const [feeSuggestion, setFeeSuggestion] = useState<FeeSuggestion>();

  useEffect(() => {
    let live = true;
    setTargetHalted(false);
    if (!job || typeof cron?.isTargetHalted !== "function") return () => { live = false; };
    cron.isTargetHalted(job.target).then(
      (halted) => live && setTargetHalted(halted),
      () => live && setTargetHalted(false),
    );
    return () => { live = false; };
  }, [cron, job?.target]);

  useEffect(() => {
    setFeeSuggestion(undefined);
    if (!cron || !job) return;
    let live = true;
    cachedFeeSuggestion(cron, job).then(
      (suggestion) => live && setFeeSuggestion(suggestion),
      () => live && setFeeSuggestion(undefined),
    );
    return () => { live = false; };
  }, [cron, job?.id, job?.target, job?.function]);

  const crumbs = (
    <span className="crumbs">
      <Link to={{ name: "jobs" }}>Jobs</Link>
      <Icon name="chevronRight" size={13} />
      <span>#{id.toString()}</span>
    </span>
  );

  if (!job) {
    return (
      <>
        <PageHeader eyebrow={crumbs} title={`Job #${id}`} />
        {loading ? (
          <Skeleton rows={3} height={120} />
        ) : (
          <section className="card">
            <Empty
              icon="search"
              title="This job doesn't exist"
              action={
                <Button onClick={() => navigate({ name: "jobs" })} icon="arrowLeft">
                  Back to jobs
                </Button>
              }
            >
              It may have been cancelled, or the id is wrong.
            </Empty>
          </section>
        )}
      </>
    );
  }

  const status = jobStatus(job, now);
  const isOwner = account === job.owner;
  // Two-step handover (v5): the owner offers the job, the new owner accepts.
  const offeredTo = handovers?.get(job.id);
  const offeredToMe = offeredTo !== undefined && offeredTo === account && !isOwner;
  const left = runsRemaining(job);
  const requireWallet = (d: Dialog) => (account ? setDialog(d) : promptConnect());

  return (
    <>
      <PageHeader
        hideActionsOnMobile
        eyebrow={crumbs}
        title={`Job #${job.id}`}
        description={
          <span className="title-meta">
            <StatusBadge status={status} />
            <span className="mono">{job.function}()</span>
            <span>on</span>
            <Address value={job.target} />
          </span>
        }
        actions={
          <>
            <Button variant="primary" icon="coin" onClick={() => requireWallet("fund")}>
              Fund
            </Button>
            {isOwner && (
              <>
                <Button icon="edit" onClick={() => setDialog("edit")}>
                  Edit
                </Button>
                {/* `set_auto_funding` exists from interface v8 on. */}
                {(version ?? 0) >= 8 && (
                  <Button icon="coin" onClick={() => setDialog("auto-fund")}>
                    Auto-fund
                  </Button>
                )}
                <Button icon="arrowLeft" onClick={() => setDialog("withdraw")} disabled={job.balance === 0n}>
                  Withdraw
                </Button>
                <Button icon={job.active ? "pause" : "play"} onClick={() => setDialog("pause")}>
                  {job.active ? "Pause" : "Resume"}
                </Button>
                <Button icon="user" onClick={() => setDialog("transfer")}>
                  Transfer
                </Button>
                <Button variant="danger" icon="trash" onClick={() => setDialog("cancel")}>
                  Cancel
                </Button>
              </>
            )}
          </>
        }
      />

      {targetHalted && (
        <div className="callout warning" role="status" aria-label="Target halted">
          <Icon name="alert" size={16} />
          <span>
            The registry admin has halted this target, so jobs calling it cannot run. You can still withdraw the job's remaining funds or cancel it for a refund.
          </span>
        </div>
      )}

      {isOwner && feeSuggestion && job.fee_per_run < feeSuggestion.breakEvenStroops && (
        <div className="callout warning" role="status" aria-label="Job fee below keeper cost">
          <Icon name="alert" size={16} />
          <span>
            This job pays {formatAmount(job.fee_per_run)} XLM per run, below the current keeper break-even of {formatAmount(feeSuggestion.breakEvenStroops)} XLM.{" "}
            <Button size="sm" onClick={() => setDialog("raise-fee")}>
              Update fee to {formatAmount(feeSuggestion.suggestedStroops)} XLM
            </Button>
          </span>
        </div>
      )}

      {offeredToMe && (
        <div className="callout handover" role="region" aria-label="Job handover">
          <Icon name="user" size={16} />
          <span>
            <Address value={job.owner} /> is handing this job to you, with its {formatAmount(job.balance)} XLM balance and history. It becomes yours when
            you accept.
          </span>
          <Button variant="primary" onClick={() => setDialog("accept")}>
            Accept job
          </Button>
        </div>
      )}
      {isOwner && offeredTo && offeredTo !== account && (
        <div className="callout handover" role="region" aria-label="Job handover">
          <Icon name="user" size={16} />
          <span>
            Handing over to <Address value={offeredTo} />. It stays yours, and you keep full control, until they accept.
          </span>
          <Button onClick={() => setDialog("withdraw-offer")}>Withdraw offer</Button>
        </div>
      )}

      <AssignedKeeper job={job} now={now} />

      <div className="bento">
        <ScheduleCard job={job} now={now} />

        <Card title="Funding">
          <div className="big-figure">
            {formatAmount(job.balance)} <span>XLM</span>
          </div>
          <Meter value={Number(left)} max={Math.max(Number(left), 10)} label="Runs funded" />
          <Facts
            items={[
              [
                "Fee per run",
                job.max_fee_per_run
                  ? `${formatAmount(job.fee_per_run)} to ${formatAmount(job.max_fee_per_run)} XLM`
                  : `${formatAmount(job.fee_per_run)} XLM`,
              ],
              ...(job.max_fee_per_run ? ([["Fee if run now", `${formatAmount(currentFee(job, now))} XLM`]] as [string, string][]) : []),
              ["Runs funded", left.toString()],
              ["Lasts about", left > 0n ? formatDuration(job.interval * left) : "—"],
            ]}
          />
        </Card>

        <Card title="Conditions">
          <Facts
            items={[
              ["Owner", <Address key="o" value={job.owner} />],
              ["Runs", job.max_runs ? `${job.runs} of ${job.max_runs}` : `${job.runs}, no limit`],
              ["Ends", job.end_at ? relative(job.end_at, now) : "Never"],
              ["Resolver", job.resolver ? <Address key="r" value={job.resolver} /> : "None"],
              [
                "Follows",
                job.after != null ? (
                  <Link key="a" to={{ name: "job", id: BigInt(job.after) }}>
                    Job #{String(job.after)}
                  </Link>
                ) : (
                  "No other job"
                ),
              ],
              ["Keepers", job.keepers?.length ? `${job.keepers.length} allowed` : "Any staked keeper"],
              ["Failed in a row", String(job.failures ?? 0)],
              [
                "State",
                job.active ? (
                  <Badge key="s" tone="green">Active</Badge>
                ) : (job.failures ?? 0) > 0 ? (
                  <Badge key="s" tone="red">Paused after failures</Badge>
                ) : (
                  <Badge key="s" tone="gray">Paused by owner</Badge>
                ),
              ],
            ]}
          />
        </Card>
        <Card title="Call" className="span-2">
          <Facts
            items={[
              ["Contract", <Address key="t" value={job.target} />],
              ["Function", <span key="f" className="mono">{job.function}</span>],
            ]}
          />
          <div className="args">
            <div className="args-label">Arguments</div>
            {job.args.length === 0 ? (
              <p className="muted-cell">None</p>
            ) : (
              <ol>
                {job.args.map((arg, i) => (
                  <li key={i}>
                    <span className="arg-index">{i}</span>
                    <ArgValue value={arg} />
                  </li>
                ))}
              </ol>
            )}
          </div>
        </Card>

        <RunHistory job={job} />
      </div>

      <div className="action-bar">
        <Button variant="primary" icon="coin" className="grow-btn" onClick={() => requireWallet("fund")}>
          Fund job
        </Button>
        {isOwner && <Button icon="dots" aria-label="Manage job" onClick={() => setDialog("manage")} />}
      </div>

      <Modal open={dialog === "manage"} onClose={() => setDialog(null)} title={`Manage job #${job.id}`} sheet>
        <div className="sheet-section sheet-links">
          <button type="button" className="sheet-row" onClick={() => setDialog("edit")}>
            <span className="choice-icon">
              <Icon name="edit" size={17} />
            </span>
            <span className="sheet-row-text">
              <strong>Edit job</strong>
              <small>Change its fee, schedule, limits or resolver</small>
            </span>
          </button>
          <button type="button" className="sheet-row" disabled={job.balance === 0n} onClick={() => setDialog("withdraw")}>
            <span className="choice-icon">
              <Icon name="arrowLeft" size={17} />
            </span>
            <span className="sheet-row-text">
              <strong>Withdraw funds</strong>
              <small>Move part of the balance back to you</small>
            </span>
          </button>
          <button type="button" className="sheet-row" onClick={() => setDialog("pause")}>
            <span className="choice-icon">
              <Icon name={job.active ? "pause" : "play"} size={17} />
            </span>
            <span className="sheet-row-text">
              <strong>{job.active ? "Pause job" : "Resume job"}</strong>
              <small>{job.active ? "Keepers stop running it until you resume" : "Keepers run it again from its next time"}</small>
            </span>
          </button>
          <button type="button" className="sheet-row" onClick={() => setDialog("transfer")}>
            <span className="choice-icon">
              <Icon name="user" size={17} />
            </span>
            <span className="sheet-row-text">
              <strong>Transfer job</strong>
              <small>Offer it to another account, which then accepts</small>
            </span>
          </button>
          <button type="button" className="sheet-row danger" onClick={() => setDialog("cancel")}>
            <span className="choice-icon">
              <Icon name="trash" size={17} />
            </span>
            <span className="sheet-row-text">
              <strong>Cancel and refund</strong>
              <small>Delete the job and refund {formatAmount(job.balance)} XLM</small>
            </span>
          </button>
        </div>
      </Modal>

      {cron && (
        <>
          {isOwner && <EditJobModal open={dialog === "edit"} onClose={() => setDialog(null)} job={job} />}
          {isOwner && feeSuggestion && (
            <ConfirmModal
              open={dialog === "raise-fee"}
              onClose={() => setDialog(null)}
              title={`Raise the fee of job #${job.id}?`}
              description={`Each run will pay ${formatAmount(feeSuggestion.suggestedStroops)} XLM instead of ${formatAmount(job.fee_per_run)} XLM. Nothing else changes.`}
              action="Update fee"
              success="Fee updated"
              send={async () => {
                // `job.args` are decoded and have lost their types; send them back exactly as stored.
                const args = await cron.getJobArgs(job.id);
                if (!args) throw new Error(`Job #${job.id} no longer exists.`);
                const fee = feeSuggestion.suggestedStroops;
                return cron.updateJob(job.id, {
                  function: job.function,
                  args,
                  // Calendar jobs store their period but must be sent with interval 0.
                  interval: job.schedule.tag === "Interval" ? job.interval : 0n,
                  schedule: job.schedule,
                  fee_per_run: fee,
                  // A ceiling below the new base fee would be refused; 0 stays a flat fee.
                  max_fee_per_run: job.max_fee_per_run !== 0n && job.max_fee_per_run < fee ? fee : job.max_fee_per_run,
                  max_runs: job.max_runs,
                  end_at: job.end_at,
                  resolver: job.resolver,
                  keepers: job.keepers,
                  after: job.after,
                });
              }}
            />
          )}
          <AmountModal
            open={dialog === "fund"}
            onClose={() => setDialog(null)}
            title={`Fund job #${job.id}`}
            description={`Each run costs ${formatAmount(job.fee_per_run)} XLM. Anyone can fund any job.`}
            action="Add funds"
            success="Funds added"
            send={(amount) => cron.fundJob(job.id, amount)}
          />
          <AutoFundingModal
            open={dialog === "auto-fund"}
            onClose={() => setDialog(null)}
            jobId={job.id}
            send={(amount, belowRuns) => cron.setAutoFunding(job.id, amount, belowRuns)}
          />
          <AmountModal
            open={dialog === "withdraw"}
            onClose={() => setDialog(null)}
            title="Withdraw funds"
            description="Move part of this job's balance back to your account. The job keeps running while funds last."
            action="Withdraw"
            success="Funds withdrawn"
            max={job.balance}
            maxLabel="Job balance"
            send={(amount) => cron.withdrawJobBalance(job.id, amount)}
          />
          <ConfirmModal
            open={dialog === "pause"}
            onClose={() => setDialog(null)}
            title={job.active ? "Pause this job?" : "Resume this job?"}
            description={
              job.active
                ? "Keepers won't run it until you resume. The balance and schedule are kept."
                : "Keepers will run it again from its next scheduled time."
            }
            action={job.active ? "Pause job" : "Resume job"}
            success={job.active ? "Job paused" : "Job resumed"}
            send={() => cron.setJobActive(job.id, !job.active)}
          />
          <TransferModal
            open={dialog === "transfer"}
            onClose={() => setDialog(null)}
            jobId={job.id}
            balance={job.balance}
            owner={job.owner}
            send={(to) => cron.proposeJobOwner(job.id, to)}
          />
          <ConfirmModal
            open={dialog === "withdraw-offer"}
            onClose={() => setDialog(null)}
            title="Withdraw the handover?"
            description="The offer is cancelled and the job stays yours. You can offer it again later."
            action="Withdraw offer"
            success="Offer withdrawn"
            send={() => cron.proposeJobOwner(job.id, account!)}
          />
          <ConfirmModal
            open={dialog === "accept"}
            onClose={() => setDialog(null)}
            title={`Accept job #${job.id}?`}
            description={`You become its owner: you can fund, withdraw its ${formatAmount(job.balance)} XLM balance, pause, change or cancel it.`}
            action="Accept job"
            success="The job is yours"
            send={() => cron.acceptJobOwner(job.id)}
          />
          <ConfirmModal
            open={dialog === "cancel"}
            onClose={() => setDialog(null)}
            danger
            title="Cancel this job?"
            description="The job is deleted and its remaining balance is refunded to you. This can't be undone."
            action={`Cancel and refund ${formatAmount(job.balance)} XLM`}
            success="Job cancelled and refunded"
            send={async () => {
              const sent = await cron.cancelJob(job.id);
              setTimeout(() => navigate({ name: "my-jobs" }), 1_500);
              return sent;
            }}
          />
        </>
      )}
    </>
  );
}

function ScheduleCard({ job, now }: { job: Job; now: bigint }) {
  const status = jobStatus(job, now);
  const live = status === "due" || status === "scheduled";
  // The next few eligible times, assuming a keeper runs each on time.
  const upcoming = live
    ? Array.from({ length: 3 }, (_, i) => {
        const first = job.next_run > now ? job.next_run : now;
        return first + job.interval * BigInt(i);
      }).filter((t) => !job.end_at || t < job.end_at)
    : [];

  return (
    <Card title="Schedule" className="span-2">
      <div className="schedule">
        <div>
          <div className="schedule-label">{status === "due" ? "Due" : "Next run"}</div>
          <div className="big-figure">{live ? relative(job.next_run, now) : "Not running"}</div>
          <div className="muted-cell">
            {live ? new Date(Number(job.next_run) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : explain(status)}
          </div>
        </div>
        <div>
          <div className="schedule-label">Runs</div>
          <div className="big-figure small-text">{describeSchedule(job)}</div>
          <div className="muted-cell">{job.runs === 1 ? "1 run" : `${job.runs} runs`} so far</div>
        </div>
      </div>
      {upcoming.length > 0 && (
        <ol className="timeline" aria-label="Upcoming runs">
          {upcoming.map((t, i) => (
            <li key={t.toString()}>
              <span className="dot" />
              <span>{new Date(Number(t) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
              <span className="muted-cell">{i === 0 && status === "due" ? "waiting for a keeper" : relative(t, now)}</span>
            </li>
          ))}
        </ol>
      )}
      {status === "due" && job.next_run + job.interval < now && (
        <p className="note">
          <Icon name="info" size={15} />
          <span>
            This job has been due for {formatDuration(now - job.next_run)} and no keeper has run it yet. You can run it yourself from the{" "}
            <Link to={{ name: "keeper" }}>keeper console</Link>.
          </span>
        </p>
      )}
    </Card>
  );
}

function explain(status: string): string {
  switch (status) {
    case "paused":
      return "Paused by its owner";
    case "failing":
      return "Paused itself after failed runs; the owner can resume it";
    case "underfunded":
      return "Balance can't cover another run";
    case "expired":
      return "Past its end time";
    case "completed":
      return "Used all of its runs";
    default:
      return "";
  }
}

function ArgValue({ value }: { value: unknown }) {
  if (typeof value === "string" && /^[GC][A-Z2-7]{55}$/.test(value)) return <Address value={value} />;
  if (typeof value === "bigint" || typeof value === "number") {
    return (
      <span className="mono">
        {value.toString()}
        <span className="arg-type">integer</span>
      </span>
    );
  }
  if (value instanceof Uint8Array) {
    return <span className="mono">0x{[...value].map((b) => b.toString(16).padStart(2, "0")).join("")}</span>;
  }
  if (typeof value === "string" || typeof value === "boolean") return <span className="mono">{String(value)}</span>;
  return <span className="mono">{JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v))}</span>;
}

