import { useMemo, useState } from "react";
import { PAGE_SIZE, formatAmount, jobStatus, type Job } from "@sorocron/sdk";
import { Icon } from "../components/Icon";
import { JobTable } from "../components/JobTable";
import { Button, Card, Empty, PageHeader, Segmented, Skeleton, Stat } from "../components/ui";
import { Link, navigate, useRoute } from "../router";
import { useAllJobs } from "../state/jobs";
import { useNow, useRegistry } from "../state/registry";
import { useWallet } from "../state/wallet";
import { downloadCsv, jobsToCsv } from "./jobsCsv";

type Filter = "all" | "due" | "scheduled" | "attention" | "inactive";

const MATCH: Record<Filter, (status: string) => boolean> = {
  all: () => true,
  due: (s) => s === "due",
  scheduled: (s) => s === "scheduled",
  // Failing jobs paused themselves after repeated errors: the owner has to act.
  attention: (s) => s === "underfunded" || s === "expired" || s === "failing",
  inactive: (s) => s === "paused" || s === "completed",
};

function useFiltered(jobs: Job[], now: bigint, filter: Filter, query: string) {
  return useMemo(() => {
    const q = query.trim().toLowerCase();
    return jobs
      .filter((job) => MATCH[filter](jobStatus(job, now)))
      .filter(
        (job) =>
          !q ||
          job.id.toString() === q.replace(/^#/, "") ||
          job.function.toLowerCase().includes(q) ||
          job.target.toLowerCase().includes(q) ||
          job.owner.toLowerCase().includes(q),
      )
      .sort((a, b) => Number(b.id - a.id));
  }, [jobs, now, filter, query]);
}

function JobBrowser({
  jobs,
  loading,
  emptyAction,
  routeName,
}: {
  jobs: Job[];
  loading: boolean;
  emptyAction?: React.ReactNode;
  routeName: "jobs" | "my-jobs";
}) {
  const { account } = useWallet();
  const now = useNow();
  const route = useRoute();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const visible = useFiltered(jobs, now, filter, query);
  const count = (f: Filter) => jobs.filter((j) => MATCH[f](jobStatus(j, now))).length;

  const urlPage = route.name === routeName ? (route.page ?? 1) : 1;
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const page = Math.min(urlPage, totalPages);
  const startIndex = (page - 1) * PAGE_SIZE;
  const pageJobs = visible.slice(startIndex, startIndex + PAGE_SIZE);

  const goTo = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(nextPage, totalPages));
    navigate(clamped > 1 ? { name: routeName, page: clamped } : { name: routeName });
  };

  const changeFilter = (next: Filter) => {
    if (next === filter) return;
    setFilter(next);
    if (urlPage > 1) navigate({ name: routeName });
  };

  const changeQuery = (next: string) => {
    if (next === query) return;
    setQuery(next);
    if (urlPage > 1) navigate({ name: routeName });
  };

  return (
    <section className="card card-flush">
      <div className="toolbar">
        <Segmented
          label="Filter jobs"
          value={filter}
          onChange={changeFilter}
          options={[
            { value: "all", label: "All", count: jobs.length },
            { value: "due", label: "Due", count: count("due") },
            { value: "scheduled", label: "Scheduled", count: count("scheduled") },
            { value: "attention", label: "Attention", count: count("attention") },
            { value: "inactive", label: "Inactive", count: count("inactive") },
          ]}
        />
        <div className="search">
          <Icon name="search" size={16} />
          <input
            className="input"
            placeholder="Search id, function or address"
            aria-label="Search jobs"
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
      </div>
      {loading && jobs.length === 0 ? (
        <div className="pad">
          <Skeleton rows={4} />
        </div>
      ) : visible.length === 0 ? (
        jobs.length === 0 ? (
          <Empty title="No jobs yet" action={emptyAction}>
            Scheduled jobs will show up here.
          </Empty>
        ) : (
          <Empty icon="search" title="No jobs match">
            Try another filter or search term.
          </Empty>
        )
      ) : (
        <>
          <JobTable jobs={pageJobs} now={now} account={account} />
          {totalPages > 1 && (
            <nav className="pagination" aria-label="Pagination">
              <span className="pagination-summary">
                Showing {(startIndex + 1).toLocaleString()}–{(startIndex + pageJobs.length).toLocaleString()} of {visible.length.toLocaleString()}
              </span>
              <div className="pagination-controls">
                <Button size="sm" icon="chevronLeft" disabled={page <= 1} onClick={() => goTo(page - 1)}>
                  Previous
                </Button>
                <Button size="sm" disabled={page >= totalPages} onClick={() => goTo(page + 1)}>
                  Next
                  <Icon name="chevronRight" size={16} />
                </Button>
              </div>
            </nav>
          )}
        </>
      )}
    </section>
  );
}

export function Jobs() {
  const { jobs, loading } = useAllJobs();
  return (
    <>
      <PageHeader
        hideActionsOnMobile
        title="Jobs"
        description="Every live job on the registry. Select one to see its schedule, funding and call."
        actions={
          <Button variant="primary" icon="plus" onClick={() => navigate({ name: "new" })}>
            New job
          </Button>
        }
      />
      <JobBrowser jobs={jobs} loading={loading} routeName="jobs" />
    </>
  );
}

export function MyJobs() {
  const { myJobs, incomingJobs, loading, handovers } = useRegistry();
  const { account, promptConnect } = useWallet();
  const now = useNow();
  // Loaded with `jobs_by_owner`, so this page doesn't need every job (#335).
  const mine = myJobs.filter((j) => j.owner === account);
  // Jobs other owners are handing to this account (v5).
  const incoming = incomingJobs.filter((j) => j.owner !== account && account !== undefined && handovers?.get(j.id) === account);
  const escrow = mine.reduce((sum, j) => sum + j.balance, 0n);
  const attention = mine.filter((j) => MATCH.attention(jobStatus(j, now))).length;
  const newJob = (
    <Button variant="primary" icon="plus" onClick={() => navigate({ name: "new" })}>
      New job
    </Button>
  );

  return (
    <>
      <PageHeader
        hideActionsOnMobile
        title="My jobs"
        description="Jobs owned by your connected account."
        actions={
          account && (
            <>
              {mine.length > 0 && (
                <Button onClick={() => downloadCsv(jobsToCsv(mine, now), "sorocron-jobs.csv")}>
                  Export CSV
                </Button>
              )}
              {newJob}
            </>
          )
        }
      />
      {!account ? (
        <section className="card">
          <Empty
            icon="wallet"
            title="Connect a wallet to see your jobs"
            action={
              <Button variant="primary" onClick={promptConnect}>
                Connect Freighter
              </Button>
            }
          >
            Jobs are tied to the account that created them.
          </Empty>
        </section>
      ) : (
        <>
          {incoming.length > 0 && (
            <Card title="Waiting for you to accept" className="handovers">
              <ul>
                {incoming.map((j) => (
                  <li key={j.id.toString()}>
                    <Icon name="user" size={15} />
                    <span>
                      Job #{j.id.toString()}, <span className="mono">{j.function}()</span> with {formatAmount(j.balance)} XLM
                    </span>
                    <Link to={{ name: "job", id: j.id }}>Review and accept</Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <div className="stats-row three">
            <Stat label="Your jobs" value={mine.length} />
            <Stat label="Escrowed" value={`${formatAmount(escrow)} XLM`} />
            <Stat label="Need attention" value={attention} hint="Out of funds or expired" />
          </div>
          <JobBrowser jobs={mine} loading={loading} emptyAction={newJob} routeName="my-jobs" />
        </>
      )}
    </>
  );
}
