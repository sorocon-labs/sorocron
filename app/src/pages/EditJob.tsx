import { useEffect, useMemo, useState } from "react";
import { describeSchedule, formatAmount, type Job, type JobUpdate } from "@sorocron/sdk";
import { DatePicker } from "../components/DatePicker";
import { Modal, TxStatus, useTx } from "../components/Modal";
import { Button, Field, Switch, TextInput } from "../components/ui";
import { useRegistry } from "../state/registry";
import { ScheduleFields, checkFees, checkLimits, checkSchedule, scheduleForm, type ScheduleForm } from "./jobForm";

/**
 * Changes a job's fee, schedule, run limit, end date and resolver in place
 * (#226), with the New Job form's checks, instead of cancelling and
 * recreating it. The call, its arguments, the keeper allowlist and the job
 * it follows are sent back unchanged.
 */
export function EditJobModal({ open, onClose, job }: { open: boolean; onClose: () => void; job: Job }) {
  const { cron, config } = useRegistry();
  const tx = useTx();

  const [when, setWhen] = useState<ScheduleForm>(() => scheduleForm(job));
  const [fee, setFee] = useState("");
  const [rampFee, setRampFee] = useState(false);
  const [maxFee, setMaxFee] = useState("");
  const [limitRuns, setLimitRuns] = useState(false);
  const [maxRuns, setMaxRuns] = useState("");
  const [endAt, setEndAt] = useState<Date | null>(null);
  const [resolver, setResolver] = useState("");

  // Start from the job as it is now each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    tx.reset();
    setWhen(scheduleForm(job));
    setFee(formatAmount(job.fee_per_run));
    setRampFee(job.max_fee_per_run > 0n);
    setMaxFee(job.max_fee_per_run > 0n ? formatAmount(job.max_fee_per_run) : "");
    setLimitRuns(job.max_runs > 0);
    setMaxRuns(job.max_runs > 0 ? String(job.max_runs) : "");
    setEndAt(job.end_at > 0n ? new Date(Number(job.end_at) * 1000) : null);
    setResolver(job.resolver ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const check = useMemo(() => {
    const timing = checkSchedule(when, config);
    const fees = checkFees(fee, rampFee, maxFee);
    const limits = checkLimits({ limitRuns, maxRuns, endAt, startAt: null, resolver, runsSoFar: job.runs });
    const errors: Record<string, string> = { ...timing.errors, ...fees.errors, ...limits.errors };
    // A limit or end date that's already passed only matters when it changes:
    // a finished job can still have its fee or resolver edited.
    if (limits.endAt === job.end_at) delete errors.endAt;
    if (limits.maxRuns === job.max_runs) delete errors.maxRuns;
    const update: JobUpdate = {
      function: job.function,
      args: [], // the stored arguments, read when sending
      interval: timing.interval,
      schedule: timing.schedule,
      fee_per_run: fees.feePerRun,
      max_fee_per_run: fees.maxFeePerRun,
      max_runs: limits.maxRuns,
      end_at: limits.endAt,
      resolver: limits.resolver ?? null,
      keepers: job.keepers ?? null,
      after: job.after ?? null,
    };
    const sameSchedule =
      update.schedule.tag === job.schedule.tag &&
      JSON.stringify(update.schedule.values ?? []) === JSON.stringify(job.schedule.values ?? []) &&
      (update.schedule.tag !== "Interval" || update.interval === job.interval);
    const changed =
      !sameSchedule ||
      update.fee_per_run !== job.fee_per_run ||
      update.max_fee_per_run !== job.max_fee_per_run ||
      update.max_runs !== job.max_runs ||
      update.end_at !== job.end_at ||
      (update.resolver ?? null) !== (job.resolver ?? null);
    return { errors, update, changed, period: timing.period };
  }, [when, fee, rampFee, maxFee, limitRuns, maxRuns, endAt, resolver, config, job]);

  const pending = tx.phase === "pending";
  const done = tx.phase === "done";
  const valid = Object.keys(check.errors).length === 0;

  const save = () =>
    tx.run(async () => {
      // `job.args` are decoded and have lost their types; send them back exactly as stored.
      const args = await cron!.getJobArgs(job.id);
      if (!args) throw new Error(`Job #${job.id} no longer exists.`);
      return cron!.updateJob(job.id, { ...check.update, args });
    });

  return (
    <Modal
      open={open}
      onClose={onClose}
      locked={pending}
      title={`Edit job #${job.id}`}
      description="Change what it pays and when it runs. The call and its arguments stay the same; to change those, cancel and create a new job."
      footer={
        done ? (
          <Button variant="primary" onClick={onClose} data-autofocus>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!cron || !valid || !check.changed || pending} onClick={() => void save()}>
              {pending ? "Confirming…" : "Save changes"}
            </Button>
          </>
        )
      }
    >
      {!done && (
        <div className="form">
          <Field label="Fee per run" error={check.errors.fee} hint="Paid to the keeper. It must cover their network fee." htmlFor="edit-fee">
            <TextInput id="edit-fee" value={fee} onChange={setFee} inputMode="decimal" suffix="XLM" disabled={pending} />
          </Field>
          <div className="field">
            <Switch checked={rampFee} onChange={setRampFee} label="Pay more when a run is late" />
            {rampFee && (
              <div className="nested">
                <Field label="Highest fee" error={check.errors.maxFee} htmlFor="edit-max-fee">
                  <TextInput id="edit-max-fee" value={maxFee} onChange={setMaxFee} inputMode="decimal" suffix="XLM" placeholder="0.5" disabled={pending} />
                </Field>
              </div>
            )}
          </div>

          <ScheduleFields value={when} onChange={setWhen} error={check.errors.every} />
          {when.cadence === "interval" && job.schedule.tag === "Interval" && check.update.interval !== job.interval && !check.errors.every && (
            <p className="field-hint">The next run keeps its time; runs after it are {describeSchedule({ schedule: check.update.schedule, interval: check.period })}.</p>
          )}

          <div className="field">
            <Switch checked={limitRuns} onChange={setLimitRuns} label="Limit the number of runs" />
            {limitRuns && (
              <div className="nested">
                <Field label="Maximum runs" error={check.errors.maxRuns} hint={`It has run ${job.runs} so far.`} htmlFor="edit-max-runs">
                  <TextInput id="edit-max-runs" value={maxRuns} onChange={setMaxRuns} inputMode="numeric" placeholder="12" disabled={pending} />
                </Field>
              </div>
            )}
          </div>
          <Field label="Stop after" error={check.errors.endAt} hint="Leave empty to run until funds or runs are used up.">
            <DatePicker label="Stop after" value={endAt} onChange={setEndAt} placeholder="No end date" />
          </Field>
          <Field
            label="Resolver contract"
            htmlFor="edit-resolver"
            error={check.errors.resolver}
            hint="A contract exposing should_run(job_id) -> bool. Leave empty to run on schedule alone."
          >
            <TextInput id="edit-resolver" mono value={resolver} onChange={setResolver} placeholder="C…" disabled={pending} />
          </Field>
        </div>
      )}
      <TxStatus tx={tx} success="Job updated" />
    </Modal>
  );
}
