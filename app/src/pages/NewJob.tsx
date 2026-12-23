import { useEffect, useMemo, useState } from "react";
import {
  depositFor,
  describeSchedule,
  formatAmount,
  formatDuration,
  parseArg,
  ttlGuardianArgs,
  type ArgType,
  type FeeSuggestion,
  type JobParams,
} from "@sorocron/sdk";
import { StrKey, type xdr } from "@stellar/stellar-sdk";
import { DatePicker, formatDateTime } from "../components/DatePicker";
import { Icon, type IconName } from "../components/Icon";
import { Modal, TxStatus, useTx } from "../components/Modal";
import { Select, type Option } from "../components/Select";
import { Button, Disclosure, Field, PageHeader, Switch, TextInput } from "../components/ui";
import { Link } from "../router";
import { useNetwork } from "../state/network";
import { useRegistry } from "../state/registry";
import { useWallet } from "../state/wallet";
import { JobBatch, maxJobsPerBatch, type DraftJob } from "./JobBatch";
import {
  MAX_JOB_KEEPERS,
  NEW_SCHEDULE,
  KeeperFields,
  ScheduleFields,
  checkFees,
  checkKeepers,
  checkLimits,
  checkSchedule,
  type KeeperRow,
  type ScheduleForm,
} from "./jobForm";

type Template = "counter" | "guardian" | "custom";
const ARG_TYPES: Option<ArgType>[] = (
  [
    ["u32", "Unsigned 32-bit"],
    ["i32", "Signed 32-bit"],
    ["u64", "Unsigned 64-bit"],
    ["i64", "Signed 64-bit"],
    ["u128", "Unsigned 128-bit"],
    ["i128", "Signed 128-bit, token amounts"],
    ["bool", "true or false"],
    ["symbol", "Short identifier"],
    ["string", "Text"],
    ["address", "G… or C… address"],
    ["bytes", "Hex bytes"],
  ] as const
).map(([value, hint]) => ({ value, label: value, hint }));

const STEPS = [
  { key: "action", title: "Action", hint: "What to call" },
  { key: "schedule", title: "Schedule", hint: "When it runs" },
  { key: "funding", title: "Funding", hint: "What it pays" },
  { key: "review", title: "Review", hint: "Sign and schedule" },
] as const;

const TEMPLATES: { value: Template; icon: IconName; title: string; body: string }[] = [
  { value: "custom", icon: "code", title: "Contract call", body: "Any function on any contract, with typed arguments." },
  { value: "guardian", icon: "shield", title: "Keep a contract alive", body: "Extend a contract's TTL daily so it's never archived." },
  { value: "counter", icon: "bolt", title: "Demo counter", body: "Call increment(1) on the example counter. Good for a first try." },
];

interface ArgRow {
  id: number;
  type: ArgType;
  value: string;
}

export function NewJob() {
  const { cron, config, limits: caps } = useRegistry();
  const maxKeepers = caps?.max_job_keepers ?? MAX_JOB_KEEPERS;
  const maxBatch = maxJobsPerBatch(caps);
  const { account, promptConnect } = useWallet();
  const { network } = useNetwork();
  const [step, setStep] = useState(0);
  const [attempted, setAttempted] = useState(false);

  const [template, setTemplate] = useState<Template>("custom");
  const [target, setTarget] = useState("");
  const [fn, setFn] = useState("");
  const [args, setArgs] = useState<ArgRow[]>([]);
  const [guarded, setGuarded] = useState("");

  const [when, setWhen] = useState<ScheduleForm>(NEW_SCHEDULE);
  const [startAt, setStartAt] = useState<Date | null>(null);
  const [endAt, setEndAt] = useState<Date | null>(null);
  const [limitRuns, setLimitRuns] = useState(false);
  const [maxRuns, setMaxRuns] = useState("");
  const [resolver, setResolver] = useState("");
  const [keeperRows, setKeeperRows] = useState<KeeperRow[]>([]);
  const [afterJob, setAfterJob] = useState("");
  const [afterJobError, setAfterJobError] = useState<{ id: string; message: string }>();
  const [rampFee, setRampFee] = useState(false);
  const [maxFee, setMaxFee] = useState("");

  const [fee, setFee] = useState("0.1");
  const [prepaid, setPrepaid] = useState("24");

  // Jobs set aside to schedule together with `create_jobs` (#236).
  const [drafts, setDrafts] = useState<DraftJob[]>([]);

  const [submitOpen, setSubmitOpen] = useState(false);
  const [newId, setNewId] = useState<bigint>();
  const tx = useTx();

  // The example templates need the network's example counter and TTL
  // Guardian; a local deployment may have neither (#225).
  const templates = TEMPLATES.filter(
    (t) => (t.value !== "counter" || network.contracts.counter) && (t.value !== "guardian" || network.contracts.ttlGuardian),
  );
  useEffect(() => {
    if (!templates.some((t) => t.value === template)) setTemplate("custom");
  }, [templates, template]);

  // ---------------------------------------------------------- validation

  const action = useMemo(() => {
    const errors: Record<string, string> = {};
    let encoded: xdr.ScVal[] = [];
    let jobTarget = target.trim();
    let jobFn = fn.trim();
    if (template === "counter") {
      jobTarget = network.contracts.counter ?? "";
      jobFn = "increment";
      encoded = [parseArg("u32", "1")];
    } else if (template === "guardian") {
      jobTarget = network.contracts.ttlGuardian;
      jobFn = "extend";
      if (!StrKey.isValidContract(guarded.trim())) errors.guarded = "Enter a contract address starting with C.";
      else encoded = ttlGuardianArgs(guarded.trim());
    } else {
      if (!StrKey.isValidContract(jobTarget)) errors.target = "Enter a contract address starting with C.";
      if (!/^[A-Za-z0-9_]{1,32}$/.test(jobFn)) errors.fn = "Letters, digits and underscores, up to 32 characters.";
      args.forEach((a) => {
        if (!a.value.trim()) {
          errors[`arg${a.id}`] = "Enter a value.";
          return;
        }
        try {
          encoded.push(parseArg(a.type, a.value));
        } catch (err) {
          errors[`arg${a.id}`] = (err as Error).message;
        }
      });
      if (config && config.max_args > 0 && args.length > config.max_args) {
        errors.args = `This registry allows at most ${config.max_args} arguments.`;
      }
    }
    return { errors, target: jobTarget, fn: jobFn, encoded };
  }, [template, target, fn, args, guarded, config, network]);

  const plan = useMemo(() => {
    const timing = checkSchedule(when, config);
    const limits = checkLimits({ limitRuns, maxRuns, endAt, startAt, resolver });
    const allowed = checkKeepers(keeperRows, maxKeepers);
    const errors: Record<string, string> = { ...timing.errors, ...limits.errors, ...allowed.errors };
    const after = afterJob.trim();
    if (after && !/^\d+$/.test(after)) errors.after = "Enter a job id, like 12.";
    else if (after && afterJobError?.id === after) errors.after = afterJobError.message;
    return {
      errors,
      interval: timing.interval,
      period: timing.period,
      schedule: timing.schedule,
      maxRuns: limits.maxRuns,
      endAt: limits.endAt,
      resolver: limits.resolver,
      keepers: allowed.keepers,
      after: after ? BigInt(after) : undefined,
    };
  }, [when, afterJob, afterJobError, limitRuns, maxRuns, startAt, endAt, resolver, keeperRows, maxKeepers, config]);

  const funding = useMemo(() => {
    const fees = checkFees(fee, rampFee, maxFee);
    const errors: Record<string, string> = { ...fees.errors };
    const runs = Number(prepaid);
    if (!(Number.isInteger(runs) && runs > 0)) errors.prepaid = "Prepay at least one run.";
    const deposit = !errors.fee && !errors.prepaid ? depositFor(runs, fees.feePerRun) : 0n;
    return { errors, feePerRun: fees.feePerRun, maxFeePerRun: fees.maxFeePerRun, runs, deposit };
  }, [fee, prepaid, rampFee, maxFee]);

  const stepErrors = [action.errors, plan.errors, funding.errors, {}];
  const valid = (i: number) => Object.keys(stepErrors[i]).length === 0;
  const show = (errors: Record<string, string>, key: string) => (attempted ? errors[key] : undefined);

  // What a run costs a keeper (#138), estimated by simulating the call once
  // it's valid and the funding step is reached.
  const [estimate, setEstimate] = useState<{ key: string; suggestion?: FeeSuggestion; error?: string }>();
  const callKey = valid(0) ? `${action.target}.${action.fn}(${action.encoded.map((v) => v.toXDR("base64")).join(",")})` : "";
  useEffect(() => {
    if (!callKey || step < 2 || estimate?.key === callKey || typeof cron?.suggestFee !== "function") return;
    let live = true;
    cron.suggestFee({ target: action.target, function: action.fn, args: action.encoded }).then(
      (suggestion) => live && setEstimate({ key: callKey, suggestion }),
      (err: unknown) => live && setEstimate({ key: callKey, error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      live = false;
    };
    // `callKey` stands for the call's target, function and arguments.
  }, [callKey, step, cron, estimate?.key]);
  const suggestion = estimate?.key === callKey ? estimate.suggestion : undefined;
  const estimateFailed = estimate?.key === callKey && estimate.error !== undefined;
  const belowCost = suggestion !== undefined && funding.feePerRun > 0n && funding.feePerRun < suggestion.breakEvenStroops;

  const params: JobParams = {
    target: action.target,
    function: action.fn,
    args: action.encoded,
    interval: plan.interval,
    schedule: plan.schedule,
    start_at: startAt ? BigInt(Math.floor(startAt.getTime() / 1000)) : 0n,
    fee_per_run: funding.feePerRun,
    max_fee_per_run: funding.maxFeePerRun,
    max_runs: plan.maxRuns,
    end_at: plan.endAt,
    resolver: plan.resolver,
    keepers: plan.keepers,
    after: plan.after,
  };
  const scheduleText = describeSchedule({ schedule: plan.schedule, interval: plan.period });

  const next = async () => {
    let verifiedAfter = false;
    if (step === 1 && afterJob.trim() && /^\d+$/.test(afterJob.trim()) && typeof cron?.getJob === "function") {
      const id = afterJob.trim();
      try {
        const followed = await cron.getJob(BigInt(id));
        if (!followed) {
          setAfterJobError({ id, message: "No job exists with that id." });
          setAttempted(true);
          return;
        }
        setAfterJobError(undefined);
        verifiedAfter = true;
      } catch {
        setAfterJobError({ id, message: "Could not verify this job id. Try again." });
        setAttempted(true);
        return;
      }
    }
    const errors = { ...stepErrors[step] };
    if (verifiedAfter) delete errors.after;
    if (Object.keys(errors).length > 0) return setAttempted(true);
    setAttempted(false);
    setStep((s) => Math.min(STEPS.length - 1, s + 1));
  };
  const batchFull = drafts.length >= maxBatch;
  const addToBatch = () => {
    if (batchFull || ![0, 1, 2].every(valid)) return;
    const call = `${params.function}(${params.args.length} ${params.args.length === 1 ? "argument" : "arguments"})`;
    setDrafts([...drafts, { id: Date.now() + drafts.length, params, deposit: funding.deposit, summary: `${call} ${scheduleText}` }]);
    // Keep the form as it is, so the next job can start from this one.
    setAttempted(false);
    setStep(0);
  };
  const goTo = (i: number) => {
    // Only allow jumping back, or forward over steps that are already valid.
    if (i <= step || [...Array(i).keys()].every(valid)) {
      setAttempted(false);
      setStep(i);
    }
  };

  // ---------------------------------------------------------- render

  return (
    <>
      <div className="desktop-only">
        <PageHeader title="New job" description="Schedule a contract call. Keepers run it on time and are paid from the deposit." />
      </div>

      <JobBatch
        drafts={drafts}
        max={maxBatch}
        client={account ? cron : undefined}
        onRemove={(id) => setDrafts(drafts.filter((d) => d.id !== id))}
        onClear={() => setDrafts([])}
      />

      <div className="wizard-progress">
        <div className="wizard-progress-text">
          <span>
            Step {step + 1} of {STEPS.length}
          </span>
          <strong>{STEPS[step].title}</strong>
        </div>
        <div className="wizard-bars" aria-hidden="true">
          {STEPS.map((s, i) => (
            <span key={s.key} className={i <= step ? "on" : ""} />
          ))}
        </div>
      </div>

      <div className="wizard">
        <nav className="stepper" aria-label="Steps">
          <ol>
            {STEPS.map((s, i) => (
              <li key={s.key}>
                <button
                  type="button"
                  className={`${i === step ? "current" : ""} ${i < step ? "complete" : ""}`}
                  aria-current={i === step ? "step" : undefined}
                  onClick={() => goTo(i)}
                >
                  <span className="step-n">{i < step ? <Icon name="check" size={13} /> : i + 1}</span>
                  <span>
                    <strong>{s.title}</strong>
                    <small>{s.hint}</small>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <section className="card wizard-body" key={step}>
          {step === 0 && (
            <div className="form">
              <div className="choice-grid" role="radiogroup" aria-label="Job type">
                {templates.map((t) => (
                  <button
                    key={t.value}
                    type="button"
                    role="radio"
                    aria-checked={template === t.value}
                    className={`choice ${template === t.value ? "selected" : ""}`}
                    onClick={() => setTemplate(t.value)}
                  >
                    <span className="choice-icon">
                      <Icon name={t.icon} size={18} />
                    </span>
                    <strong>{t.title}</strong>
                    <span>{t.body}</span>
                  </button>
                ))}
              </div>

              {template === "custom" && (
                <>
                  <div className="grid-2">
                    <Field label="Contract" error={show(action.errors, "target")} htmlFor="target">
                      <TextInput id="target" mono value={target} onChange={setTarget} placeholder="C…" />
                    </Field>
                    <Field label="Function" error={show(action.errors, "fn")} htmlFor="fn">
                      <TextInput id="fn" mono value={fn} onChange={setFn} placeholder="increment" />
                    </Field>
                  </div>
                  <div className="field">
                    <span className="field-label">Arguments</span>
                    {args.length === 0 && <p className="field-hint">This call takes no arguments.</p>}
                    {args.map((a, i) => (
                      <div key={a.id} className="arg-row">
                        <span className="arg-index">{i}</span>
                        <Select
                          label={`Argument ${i} type`}
                          value={a.type}
                          options={ARG_TYPES}
                          onChange={(type) => setArgs(args.map((x) => (x.id === a.id ? { ...x, type } : x)))}
                        />
                        <div className="arg-value">
                          <TextInput
                            mono
                            aria-label={`Argument ${i} value`}
                            value={a.value}
                            onChange={(value) => setArgs(args.map((x) => (x.id === a.id ? { ...x, value } : x)))}
                            placeholder={a.type === "address" ? "G… or C…" : a.type === "bool" ? "true" : "value"}
                          />
                          {show(action.errors, `arg${a.id}`) && <span className="field-error">{action.errors[`arg${a.id}`]}</span>}
                        </div>
                        <button type="button" className="icon-btn" aria-label={`Remove argument ${i}`} onClick={() => setArgs(args.filter((x) => x.id !== a.id))}>
                          <Icon name="close" size={16} />
                        </button>
                      </div>
                    ))}
                    <Button size="sm" variant="ghost" icon="plus" className="add-arg" onClick={() => setArgs([...args, { id: Date.now(), type: "u32", value: "" }])}>
                      Add argument
                    </Button>
                    {show(action.errors, "args") && <span className="field-error">{action.errors.args}</span>}
                    <span className="field-hint">Types must match the function's signature exactly; u32 and u64 are different arguments on-chain.</span>
                  </div>
                </>
              )}

              {template === "guardian" && (
                <Field
                  label="Contract to keep alive"
                  htmlFor="guarded"
                  error={show(action.errors, "guarded")}
                  hint="Its instance and code TTL are extended to 90 days whenever they drop below 60. Run it daily."
                >
                  <TextInput id="guarded" mono value={guarded} onChange={setGuarded} placeholder="C…" />
                </Field>
              )}

              {template === "counter" && (
                <div className="callout">
                  <Icon name="info" size={16} />
                  <span>
                    Calls <span className="mono">increment(1)</span> on the example counter at <span className="mono">{network.contracts.counter?.slice(0, 6)}…</span>. Useful for
                    trying the flow before automating your own contract.
                  </span>
                </div>
              )}
            </div>
          )}

          {step === 1 && (
            <div className="form">
              <ScheduleFields value={when} onChange={setWhen} error={show(plan.errors, "every")} />
              <div className="grid-2">
                <Field label="First run" hint="Leave empty to start right away.">
                  <DatePicker label="First run" value={startAt} onChange={setStartAt} placeholder="Immediately" />
                </Field>
                <Field label="Stop after" error={show(plan.errors, "endAt")} hint="Leave empty to run until funds or runs are used up.">
                  <DatePicker label="Stop after" value={endAt} onChange={setEndAt} placeholder="No end date" />
                </Field>
              </div>
              <div className="field">
                <Switch checked={limitRuns} onChange={setLimitRuns} label="Limit the number of runs" />
                {limitRuns && (
                  <div className="nested">
                    <Field label="Maximum runs" error={show(plan.errors, "maxRuns")} htmlFor="maxRuns">
                      <TextInput id="maxRuns" value={maxRuns} onChange={setMaxRuns} inputMode="numeric" placeholder="12" />
                    </Field>
                  </div>
                )}
              </div>
              <Disclosure title="Run only when a condition holds">
                <Field
                  label="Resolver contract"
                  htmlFor="resolver"
                  error={show(plan.errors, "resolver")}
                  hint="A contract exposing should_run(job_id) -> bool. The job runs only when it returns true."
                >
                  <TextInput id="resolver" mono value={resolver} onChange={setResolver} placeholder="C…" />
                </Field>
              </Disclosure>
              <Disclosure title="Run after another job">
                <Field
                  label="Job it follows"
                  htmlFor="after"
                  error={show(plan.errors, "after")}
                  hint="This job then runs once after each new run of that job, for example harvest, then compound."
                >
                  <TextInput
                    id="after"
                    value={afterJob}
                    onChange={(value) => {
                      setAfterJob(value);
                      setAfterJobError(undefined);
                    }}
                    inputMode="numeric"
                    placeholder="Job id"
                  />
                </Field>
              </Disclosure>
              <Disclosure title="Only let certain keepers run it">
                <KeeperFields rows={keeperRows} onChange={setKeeperRows} errors={attempted ? plan.errors : {}} max={maxKeepers} />
              </Disclosure>
            </div>
          )}

          {step === 2 && (
            <div className="form">
              <div className="grid-2">
                <Field
                  label="Fee per run"
                  error={show(funding.errors, "fee")}
                  hint={
                    suggestion ? (
                      <>
                        A run costs a keeper about {formatAmount(suggestion.breakEvenStroops)} XLM right now. Suggested:{" "}
                        <button type="button" className="link-btn" onClick={() => setFee(formatAmount(suggestion.suggestedStroops))}>
                          {formatAmount(suggestion.suggestedStroops)} XLM
                        </button>
                      </>
                    ) : estimateFailed ? (
                      "Paid to the keeper, and it must cover their network fee. This call couldn't be simulated, so there's no estimate."
                    ) : (
                      "Paid to the keeper. It must cover their network fee."
                    )
                  }
                  htmlFor="fee"
                >
                  <TextInput id="fee" value={fee} onChange={setFee} inputMode="decimal" suffix="XLM" />
                </Field>
                <Field label="Runs to prepay" error={show(funding.errors, "prepaid")} hint="You can add more or withdraw later." htmlFor="prepaid">
                  <TextInput id="prepaid" value={prepaid} onChange={setPrepaid} inputMode="numeric" />
                </Field>
              </div>
              {belowCost && (
                <div className="callout warning" role="status">
                  <Icon name="alert" size={16} />
                  <span>
                    {formatAmount(funding.feePerRun)} XLM is below the {formatAmount(suggestion.breakEvenStroops)} XLM a run costs a keeper, so keepers will
                    likely skip this job. Try {formatAmount(suggestion.suggestedStroops)} XLM.
                  </span>
                </div>
              )}
              <div className="field">
                <Switch checked={rampFee} onChange={setRampFee} label="Pay more when a run is late" />
                {rampFee && (
                  <div className="nested">
                    <Field
                      label="Highest fee"
                      htmlFor="maxFee"
                      error={show(funding.errors, "maxFee")}
                      hint="The fee rises from the base fee when a run is due to this once it is a full interval late, so keepers prioritise it."
                    >
                      <TextInput id="maxFee" value={maxFee} onChange={setMaxFee} inputMode="decimal" suffix="XLM" placeholder="0.5" />
                    </Field>
                  </div>
                )}
              </div>
              <div className="quick">
                {[10, 24, 100, 365].map((n) => (
                  <button key={n} type="button" className={`chip ${prepaid === String(n) ? "active" : ""}`} onClick={() => setPrepaid(String(n))}>
                    {n} runs
                  </button>
                ))}
              </div>
              <div className="deposit">
                <div>
                  <span className="schedule-label">Deposit</span>
                  <div className="big-figure">
                    {formatAmount(funding.deposit)} <span>XLM</span>
                  </div>
                </div>
                <div>
                  <span className="schedule-label">Covers</span>
                  <div className="big-figure small">
                    {funding.runs > 0 && plan.period > 0n ? `about ${formatDuration(plan.period * BigInt(funding.runs))}` : "—"}
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="review">
              <ReviewSection title="Action" onEdit={() => goTo(0)}>
                <dl className="facts">
                  <div>
                    <dt>Contract</dt>
                    <dd className="mono wrap">{params.target}</dd>
                  </div>
                  <div>
                    <dt>Call</dt>
                    <dd className="mono">
                      {params.function}({params.args.length} {params.args.length === 1 ? "argument" : "arguments"})
                    </dd>
                  </div>
                </dl>
              </ReviewSection>
              <ReviewSection title="Schedule" onEdit={() => goTo(1)}>
                <dl className="facts">
                  <div>
                    <dt>Runs</dt>
                    <dd>{scheduleText.charAt(0).toUpperCase() + scheduleText.slice(1)}</dd>
                  </div>
                  <div>
                    <dt>First run</dt>
                    <dd>{startAt ? formatDateTime(startAt) : "Immediately"}</dd>
                  </div>
                  <div>
                    <dt>Ends</dt>
                    <dd>{endAt ? formatDateTime(endAt) : "No end date"}</dd>
                  </div>
                  <div>
                    <dt>Limit</dt>
                    <dd>{params.max_runs ? `At most ${params.max_runs} runs` : "No limit"}</dd>
                  </div>
                  <div>
                    <dt>Condition</dt>
                    <dd>{params.resolver ? <span className="mono">{params.resolver.slice(0, 8)}…</span> : "None"}</dd>
                  </div>
                  {params.after != null && (
                    <div>
                      <dt>Follows</dt>
                      <dd>Job #{String(params.after)}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Keepers</dt>
                    <dd>
                      {params.keepers?.length
                        ? `${params.keepers.length === 1 ? "1 keeper" : `${params.keepers.length} keepers`} on the allowlist`
                        : "Any staked keeper"}
                    </dd>
                  </div>
                </dl>
              </ReviewSection>
              <ReviewSection title="Funding" onEdit={() => goTo(2)}>
                <dl className="facts">
                  <div>
                    <dt>Fee per run</dt>
                    <dd>
                      {formatAmount(params.fee_per_run)} XLM
                      {params.max_fee_per_run ? `, up to ${formatAmount(params.max_fee_per_run)} when late` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt>Deposit</dt>
                    <dd>
                      <strong>{formatAmount(funding.deposit)} XLM</strong> for {funding.runs} runs
                    </dd>
                  </div>
                </dl>
              </ReviewSection>
            </div>
          )}

          <footer className="wizard-foot">
            {step > 0 ? (
              <Button variant="ghost" icon="arrowLeft" onClick={() => goTo(step - 1)}>
                Back
              </Button>
            ) : (
              <span />
            )}
            {step < STEPS.length - 1 ? (
              <Button variant="primary" onClick={next}>
                Continue <Icon name="arrowRight" size={16} />
              </Button>
            ) : account ? (
              <span style={{ display: "flex", gap: "0.5rem" }}>
              <Button
                variant="ghost"
                icon="plus"
                disabled={batchFull || ![0, 1, 2].every(valid)}
                title={batchFull ? `A batch holds at most ${maxBatch} jobs` : undefined}
                onClick={addToBatch}
              >
                Add to batch
              </Button>
              <Button
                variant="primary"
                disabled={!cron || ![0, 1, 2].every(valid)}
                onClick={() => {
                  tx.reset();
                  setNewId(undefined);
                  setSubmitOpen(true);
                }}
              >
                Schedule job
              </Button>
              </span>
            ) : (
              <Button variant="primary" icon="wallet" onClick={promptConnect}>
                Connect to schedule
              </Button>
            )}
          </footer>
        </section>
      </div>

      <Modal
        open={submitOpen}
        onClose={() => setSubmitOpen(false)}
        locked={tx.phase === "pending"}
        size="sm"
        title={tx.phase === "done" ? "Job scheduled" : "Schedule this job?"}
        description={
          tx.phase === "done"
            ? "Keepers will pick it up at its first run time."
            : `${formatAmount(funding.deposit)} XLM moves from your account into the registry's escrow. Cancel any time for a refund of what's left.`
        }
        footer={
          tx.phase === "done" ? (
            newId !== undefined ? (
              <Link to={{ name: "job", id: newId }} className="btn btn-primary" onClick={() => setSubmitOpen(false)}>
                Open job #{newId.toString()}
              </Link>
            ) : (
              <Button variant="primary" onClick={() => setSubmitOpen(false)}>
                Done
              </Button>
            )
          ) : (
            <>
              <Button variant="ghost" onClick={() => setSubmitOpen(false)} disabled={tx.phase === "pending"}>
                Cancel
              </Button>
              <Button
                variant="primary"
                data-autofocus
                disabled={tx.phase === "pending"}
                onClick={() =>
                  tx.run(async () => {
                    const sent = await cron!.createJob(params, funding.deposit);
                    setNewId(sent.result);
                    return sent;
                  })
                }
              >
                {tx.phase === "pending" ? "Confirming…" : `Deposit ${formatAmount(funding.deposit)} XLM`}
              </Button>
            </>
          )
        }
      >
        <TxStatus tx={tx} success={`Job #${newId ?? ""} is live`} />
      </Modal>
    </>
  );
}

function ReviewSection({ title, onEdit, children }: { title: string; onEdit: () => void; children: React.ReactNode }) {
  return (
    <section className="review-section">
      <header>
        <h2>{title}</h2>
        <button type="button" className="link-btn" onClick={onEdit}>
          Edit
        </button>
      </header>
      {children}
    </section>
  );
}
