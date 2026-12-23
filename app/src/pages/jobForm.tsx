/**
 * The parts of a job's settings that both the New Job form and the Edit
 * dialog (#226) ask for: schedule, fees, limits, resolver and keeper
 * allowlist (#228). Each `check…` turns the form's text into contract values
 * and errors keyed by field, so both say the same thing about the same input.
 */
import { formatDuration, parseAmount, schedule as sched, type Config, type Job, type Schedule } from "@sorocron/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { Icon } from "../components/Icon";
import { Select, type Option } from "../components/Select";
import { Button, Field, Segmented, TextInput } from "../components/ui";

export type Errors = Record<string, string>;

// ---------------------------------------------------------------- schedule

export type Unit = "minutes" | "hours" | "days";
export type Cadence = "interval" | "daily" | "weekly" | "monthly";

export const HOURS: Option<string>[] = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: String(h).padStart(2, "0") }));
export const MINUTES: Option<string>[] = Array.from({ length: 12 }, (_, i) => ({ value: String(i * 5), label: String(i * 5).padStart(2, "0") }));
export const WEEKDAYS: Option<string>[] = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((d, i) => ({
  value: String(i),
  label: d,
}));
export const MONTHDAYS: Option<string>[] = Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
const UNIT_SECONDS: Record<Unit, number> = { minutes: 60, hours: 3_600, days: 86_400 };
const UNITS: Option<Unit>[] = [
  { value: "minutes", label: "minutes" },
  { value: "hours", label: "hours" },
  { value: "days", label: "days" },
];

/** How often a job runs, as the form holds it. */
export interface ScheduleForm {
  cadence: Cadence;
  every: string;
  unit: Unit;
  hour: string;
  minute: string;
  weekday: string;
  day: string;
}

export const NEW_SCHEDULE: ScheduleForm = { cadence: "interval", every: "1", unit: "hours", hour: "12", minute: "0", weekday: "0", day: "1" };

/**
 * A job's schedule as the form shows it: an interval in the largest unit it
 * divides into evenly. Calendar minutes that aren't a multiple of 5 (set
 * outside the dashboard) are kept, though the minute list can't show them.
 */
export function scheduleForm(job: Pick<Job, "schedule" | "interval">): ScheduleForm {
  if (job.schedule.tag === "Daily") {
    const [hour, minute] = job.schedule.values;
    return { ...NEW_SCHEDULE, cadence: "daily", hour: String(hour), minute: String(minute) };
  }
  if (job.schedule.tag === "Weekly") {
    const [weekday, hour, minute] = job.schedule.values;
    return { ...NEW_SCHEDULE, cadence: "weekly", weekday: String(weekday), hour: String(hour), minute: String(minute) };
  }
  if (job.schedule.tag === "Monthly") {
    const [day, hour, minute] = job.schedule.values;
    return { ...NEW_SCHEDULE, cadence: "monthly", day: String(day), hour: String(hour), minute: String(minute) };
  }
  const seconds = Number(job.interval);
  const unit = (["days", "hours", "minutes"] as const).find((u) => seconds % UNIT_SECONDS[u] === 0) ?? "minutes";
  return { ...NEW_SCHEDULE, cadence: "interval", every: String(seconds / UNIT_SECONDS[unit]), unit };
}

/**
 * The contract's `interval` and `schedule` for a form, the period between
 * runs, and an `every` error for an interval that's not above zero or below
 * the registry's minimum.
 */
export function checkSchedule(form: ScheduleForm, config?: Config): { errors: Errors; interval: bigint; period: bigint; schedule: Schedule } {
  const errors: Errors = {};
  if (form.cadence === "daily") {
    return { errors, interval: 0n, period: 86_400n, schedule: sched.daily(Number(form.hour), Number(form.minute)) };
  }
  if (form.cadence === "weekly") {
    return { errors, interval: 0n, period: 604_800n, schedule: sched.weekly(Number(form.weekday), Number(form.hour), Number(form.minute)) };
  }
  if (form.cadence === "monthly") {
    const day = Number(form.day);
    if (!Number.isInteger(day) || day < 1 || day > 31) errors.day = "Choose a day from 1 to 31.";
    return { errors, interval: 0n, period: 2_592_000n, schedule: sched.monthly(day, Number(form.hour), Number(form.minute)) };
  }
  const n = Number(form.every);
  const interval = BigInt(Math.round((Number.isFinite(n) ? n : 0) * UNIT_SECONDS[form.unit]));
  if (!(n > 0)) errors.every = "Enter a number above zero.";
  else if (config && config.min_interval > 0n && interval < config.min_interval) {
    errors.every = `The registry's minimum is ${formatDuration(config.min_interval)}.`;
  }
  return { errors, interval, period: interval, schedule: sched.interval() };
}

/** How often: every interval, or daily or weekly at a UTC time. */
export function ScheduleFields({ value, onChange, error }: { value: ScheduleForm; onChange: (next: ScheduleForm) => void; error?: string }) {
  const set = <K extends keyof ScheduleForm>(key: K) => (v: ScheduleForm[K]) => onChange({ ...value, [key]: v });
  return (
    <>
      <div className="field">
        <span className="field-label">How often</span>
        <Segmented
          label="How often"
          value={value.cadence}
          onChange={set("cadence")}
          options={[
            { value: "interval", label: "Every interval" },
            { value: "daily", label: "Daily" },
            { value: "weekly", label: "Weekly" },
            { value: "monthly", label: "Monthly" },
          ]}
        />
      </div>
      {value.cadence === "interval" ? (
        <Field label="Run every" error={error} htmlFor="every">
          <div className="joined">
            <TextInput id="every" value={value.every} onChange={set("every")} inputMode="decimal" />
            <Select label="Interval unit" value={value.unit} options={UNITS} onChange={set("unit")} />
          </div>
        </Field>
      ) : (
        <Field label="At" hint="Coordinated Universal Time. Calendar jobs never drift, however late a keeper runs them.">
          <div className="calendar-row">
            {value.cadence === "weekly" && <Select className="weekday" label="Weekday" value={value.weekday} options={WEEKDAYS} onChange={set("weekday")} />}
            {value.cadence === "monthly" && <Select className="weekday" label="Day of month" value={value.day} options={MONTHDAYS} onChange={set("day")} />}
            <Select label="Hour" value={value.hour} options={HOURS} onChange={set("hour")} />
            <span className="colon">:</span>
            <Select label="Minute" value={value.minute} options={MINUTES} onChange={set("minute")} />
            <span className="field-hint">UTC</span>
          </div>
        </Field>
      )}
    </>
  );
}

// ---------------------------------------------------------------- fees

/** Fee per run and, when the fee rises with lateness, the highest fee. */
export function checkFees(fee: string, rampFee: boolean, maxFee: string): { errors: Errors; feePerRun: bigint; maxFeePerRun: bigint } {
  const errors: Errors = {};
  let feePerRun = 0n;
  try {
    feePerRun = parseAmount(fee);
    if (feePerRun <= 0n) errors.fee = "Enter an amount above zero.";
  } catch (err) {
    errors.fee = (err as Error).message;
  }
  let maxFeePerRun = 0n;
  if (rampFee) {
    try {
      maxFeePerRun = parseAmount(maxFee);
      if (maxFeePerRun < feePerRun) errors.maxFee = "Must be at least the fee per run.";
    } catch (err) {
      errors.maxFee = (err as Error).message;
    }
  }
  return { errors, feePerRun, maxFeePerRun };
}

// ---------------------------------------------------------------- limits

export interface LimitsForm {
  limitRuns: boolean;
  maxRuns: string;
  endAt: Date | null;
  /** The first run, which the end must come after; `null` is now. */
  startAt: Date | null;
  resolver: string;
  /** Runs a job has made so far; a new limit must allow more. */
  runsSoFar?: number;
}

/** `max_runs`, `end_at` and `resolver`, with `maxRuns`, `endAt` and `resolver` errors. */
export function checkLimits(form: LimitsForm): { errors: Errors; maxRuns: number; endAt: bigint; resolver: string | undefined } {
  const errors: Errors = {};
  const maxRuns = form.limitRuns ? Number(form.maxRuns) : 0;
  if (form.limitRuns && !(Number.isInteger(maxRuns) && maxRuns > 0)) errors.maxRuns = "Enter a whole number above zero.";
  else if (form.limitRuns && form.runsSoFar && maxRuns <= form.runsSoFar) {
    errors.maxRuns = `It has run ${form.runsSoFar} ${form.runsSoFar === 1 ? "time" : "times"} already, so allow more than that.`;
  }
  if (form.endAt && form.endAt.getTime() <= (form.startAt ?? new Date()).getTime()) {
    errors.endAt = form.startAt ? "Must be after the first run." : "Must be in the future.";
  }
  const resolver = form.resolver.trim();
  if (resolver && !StrKey.isValidContract(resolver)) errors.resolver = "Enter a contract address starting with C.";
  return { errors, maxRuns, endAt: form.endAt ? BigInt(Math.floor(form.endAt.getTime() / 1000)) : 0n, resolver: resolver || undefined };
}

// ---------------------------------------------------------------- keepers

/** The registry's `MAX_JOB_KEEPERS`, for registries without `limits()`. */
export const MAX_JOB_KEEPERS = 10;

export interface KeeperRow {
  id: number;
  value: string;
}

/**
 * The keeper allowlist (#228): `undefined` with no rows (any staked keeper
 * may run the job), otherwise each row's account. Errors are keyed
 * `keeper<id>` per row, and `keepers` for the list as a whole.
 */
export function checkKeepers(rows: KeeperRow[], max = MAX_JOB_KEEPERS): { errors: Errors; keepers: string[] | undefined } {
  const errors: Errors = {};
  const seen = new Set<string>();
  for (const row of rows) {
    const address = row.value.trim();
    if (!address) errors[`keeper${row.id}`] = "Enter a keeper's account address, or remove this row.";
    else if (!StrKey.isValidEd25519PublicKey(address)) errors[`keeper${row.id}`] = "Enter an account address starting with G.";
    else if (seen.has(address)) errors[`keeper${row.id}`] = "This keeper is already on the list.";
    seen.add(address);
  }
  if (rows.length > max) errors.keepers = `A job can name at most ${max} keepers.`;
  return { errors, keepers: rows.length ? rows.map((r) => r.value.trim()) : undefined };
}

/** Rows for the keepers a job already has. */
export const keeperRows = (keepers: readonly string[] | null | undefined): KeeperRow[] => (keepers ?? []).map((value, id) => ({ id, value }));

/** The allowlist as rows of account addresses, up to `max`. */
export function KeeperFields({
  rows,
  onChange,
  errors,
  max = MAX_JOB_KEEPERS,
}: {
  rows: KeeperRow[];
  onChange: (rows: KeeperRow[]) => void;
  /** Errors to show, from `checkKeepers`. */
  errors: Errors;
  max?: number;
}) {
  const nextId = rows.reduce((m, r) => Math.max(m, r.id), -1) + 1;
  return (
    <div className="field">
      <span className="field-label">Keepers allowed to run it</span>
      {rows.length === 0 && <p className="field-hint">Any staked keeper can run this job.</p>}
      {rows.map((row, i) => (
        <div key={row.id} className="arg-row keeper-row">
          <span className="arg-index">{i + 1}</span>
          <div className="arg-value">
            <TextInput
              mono
              aria-label={`Keeper ${i + 1}`}
              value={row.value}
              onChange={(value) => onChange(rows.map((r) => (r.id === row.id ? { ...r, value } : r)))}
              placeholder="G…"
            />
            {errors[`keeper${row.id}`] && <span className="field-error">{errors[`keeper${row.id}`]}</span>}
          </div>
          <button type="button" className="icon-btn" aria-label={`Remove keeper ${i + 1}`} onClick={() => onChange(rows.filter((r) => r.id !== row.id))}>
            <Icon name="close" size={16} />
          </button>
        </div>
      ))}
      <Button size="sm" variant="ghost" icon="plus" className="add-arg" disabled={rows.length >= max} onClick={() => onChange([...rows, { id: nextId, value: "" }])}>
        Add keeper
      </Button>
      {errors.keepers && <span className="field-error">{errors.keepers}</span>}
      <span className="field-hint">
        Only these accounts can run the job, up to {max}. They still need to be staked keepers.
      </span>
    </div>
  );
}
