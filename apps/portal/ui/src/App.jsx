import { useCallback, useEffect, useMemo, useState } from "react";
import {
  accountDetail,
  catalogueStatus,
  changeCapability,
  createUseCase,
  currentSession,
  deleteUseCase,
  forceRefresh,
  listAccounts,
  listAudit,
  listUseCases,
  reorderUseCases,
  signIn,
  signOut,
  versionInfo,
  updateUseCase,
  uploadImage,
  provisioningSummary,
  gpuInsights,
  clearGpuQuarantine,
} from "./api.js";

const TABS = [
  { id: "operations", label: "Operations" },
  { id: "accounts", label: "Accounts" },
  { id: "use-cases", label: "Use cases" },
  { id: "audit", label: "Audit" },
  { id: "provisioning", label: "Provisioning" },
  { id: "gpu-insights", label: "GPU insights" },
];

const GPU_WORKLOAD_FILTERS = [
  {
    key: "modelType",
    label: "Model type",
    options: ["text", "text-to-image", "image-to-text", "image-to-image"],
  },
  {
    key: "parameterBand",
    label: "Parameter band",
    options: ["unknown", "0-7B", "8-14B", "15-30B", "31-70B", ">70B"],
  },
  { key: "runtime", label: "Runtime", options: ["vllm", "llamacpp"] },
  {
    key: "quantizationBand",
    label: "Quantization",
    options: ["unknown", "q2", "q3", "q4", "q5", "q6", "q8", "f16", "other"],
  },
  {
    key: "contextBand",
    label: "Context band",
    options: ["unknown", "<=8k", "8-32k", "32-128k", ">128k"],
  },
];

const EMPTY_GPU_FILTERS = {
  machineId: "",
  days: "30",
  ...Object.fromEntries(GPU_WORKLOAD_FILTERS.map(({ key }) => [key, ""])),
};

export function gpuPerformanceEmptyState(profileSelected, summaries) {
  if (!profileSelected) {
    return "Select every workload dimension to view comparable performance.";
  }
  if (summaries.length === 0) {
    return "No performance samples match this workload in the last 30 days.";
  }
  return null;
}

export function gpuPerformanceRankingState(summary) {
  return summary.sampleCount < 5 || !summary.rankingEligible
    ? "Sparse data: this workload does not meet the five-sample ranking threshold."
    : "Ranking eligible";
}

export default function App() {
  const [session, setSession] = useState(undefined);
  const [tab, setTab] = useState("operations");
  const [hash, setHash] = useState(() => window.location.hash);
  const [error, setError] = useState(null);
  const [builds, setBuilds] = useState(null);

  // `#/accounts/<id>` is the deep dive; every other tab keeps the plain state
  // router it had. A reload of a deep link reopens the same person.
  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const detailRoute = /^#\/accounts\/([^/]+)$/.exec(hash);

  // Which builds are running. Fetched after sign-in only: the route is
  // administrator-only, and a signed-out page has no business asking.
  useEffect(() => {
    if (!session) {
      return;
    }

    let cancelled = false;
    versionInfo()
      .then((info) => {
        if (!cancelled) {
          setBuilds(info);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBuilds({ portal: "unknown", product: null });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [session]);

  useEffect(() => {
    currentSession()
      .then(setSession)
      .catch((failure) => setError(failure.message));
  }, []);

  if (error) {
    return (
      <div className="shell">
        <div className="alert">{error}</div>
      </div>
    );
  }

  if (session === undefined) {
    return <div className="shell muted">Loading…</div>;
  }

  if (session === null) {
    return <SignIn onSignedIn={setSession} />;
  }

  return (
    <div className="shell">
      <header className="brand">
        <h1>Maia LLM backoffice</h1>
        <span>{session.email}</span>
        <span className="build-info" title="This backoffice, and the product it administers">
          {builds ? (
            <>
              portal {builds.portal}
              {" · "}
              {builds.product
                ? `product ${builds.product.version} (${builds.product.mode} GPUs)`
                : "product unreachable"}
            </>
          ) : null}
        </span>
        <span style={{ marginLeft: "auto" }}>
          <button
            className="ghost"
            onClick={async () => {
              await signOut();
              setSession(null);
            }}
          >
            Sign out
          </button>
        </span>
      </header>

      <nav className="tabs" role="tablist">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            role="tab"
            aria-selected={tab === entry.id}
            className="tab"
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </nav>

      {detailRoute ? (
        <AccountDetail accountId={decodeURIComponent(detailRoute[1])} />
      ) : null}
      {!detailRoute && tab === "operations" ? <Operations /> : null}
      {!detailRoute && tab === "accounts" ? <Accounts /> : null}
      {!detailRoute && tab === "use-cases" ? <UseCases /> : null}
      {!detailRoute && tab === "audit" ? <Audit /> : null}
      {!detailRoute && tab === "provisioning" ? <Provisioning /> : null}
      {!detailRoute && tab === "gpu-insights" ? <GpuInsights /> : null}
    </div>
  );
}

function GpuInsights() {
  const [filters, setFilters] = useState(EMPTY_GPU_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState(null);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busyMachineId, setBusyMachineId] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async (nextFilters) => {
    const dimensions = GPU_WORKLOAD_FILTERS.map(({ key }) => nextFilters[key]);
    const selectedDimensions = dimensions.filter(Boolean).length;
    if (selectedDimensions !== 0 && selectedDimensions !== dimensions.length) {
      setData(null);
      setAppliedFilters(null);
      setError("Choose all five workload dimensions, or leave all five empty.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const result = await gpuInsights({
        ...nextFilters,
        machineId: nextFilters.machineId || undefined,
        days: Number(nextFilters.days),
      });
      setData(result);
      setAppliedFilters(nextFilters);
    } catch (failure) {
      setData(null);
      setAppliedFilters(null);
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(EMPTY_GPU_FILTERS);
  }, [load]);

  async function clear(machineId) {
    if (!window.confirm(`Clear the active quarantine for machine ${machineId}?`)) {
      return;
    }

    setBusyMachineId(machineId);
    setError(null);
    setNotice(null);
    try {
      await clearGpuQuarantine(machineId);
      setNotice(`Quarantine cleared for machine ${machineId}.`);
      await load(appliedFilters ?? filters);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusyMachineId(null);
    }
  }

  function updateFilter(key, value) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  const profileSelected =
    appliedFilters !== null &&
    GPU_WORKLOAD_FILTERS.every(({ key }) => Boolean(appliedFilters[key]));

  return (
    <>
      {error ? <div className="alert">{error}</div> : null}
      {notice ? <div className="muted">{notice}</div> : null}
      <section className="card">
        <h2>GPU insights</h2>
        <p className="muted">
          Reliability history covers the selected window. Performance summaries match all five
          normalized workload dimensions and use the latest 30 days.
        </p>
        <form
          className="gpu-insights-filters"
          onSubmit={(event) => {
            event.preventDefault();
            void load(filters);
          }}
        >
          <label>
            Machine ID
            <input
              type="number"
              min="1"
              step="1"
              value={filters.machineId}
              onChange={(event) => updateFilter("machineId", event.target.value)}
              placeholder="All machines"
            />
          </label>
          <label>
            History window
            <select
              value={filters.days}
              onChange={(event) => updateFilter("days", event.target.value)}
            >
              {[7, 30, 90, 365].map((days) => (
                <option key={days} value={days}>
                  {days} days
                </option>
              ))}
            </select>
          </label>
          {GPU_WORKLOAD_FILTERS.map(({ key, label, options }) => (
            <label key={key}>
              {label}
              <select
                value={filters[key]}
                onChange={(event) => updateFilter(key, event.target.value)}
              >
                <option value="">All / not selected</option>
                {options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <div className="row gpu-filter-actions">
            <button type="submit" disabled={loading}>
              {loading ? "Loading…" : "Apply filters"}
            </button>
            <span className="muted">Showing up to 200 recently updated machines.</span>
          </div>
        </form>
      </section>

      <GpuInsightsResults
        data={data}
        profileSelected={profileSelected}
        busyMachineId={busyMachineId}
        onClear={clear}
      />
    </>
  );
}

export function GpuInsightsResults({ data, profileSelected, busyMachineId, onClear }) {
  if (!data) {
    return null;
  }
  if (data.machines.length === 0) {
    return (
      <section className="card">
        <p className="muted">No GPU history matches these filters.</p>
      </section>
    );
  }

  return data.machines.map((machine) => {
    const performanceState = gpuPerformanceEmptyState(
      profileSelected,
      machine.performanceSummaries,
    );
    return (
      <section className="card gpu-machine" key={machine.machineId}>
        <div className="row space-between">
          <h3>
            {machine.gpuName} <span className="muted">· machine {machine.machineId}</span>
          </h3>
          <div className="row">
            <span className={`pill ${machine.quarantined ? "danger" : "ok"}`}>
              {machine.quarantined ? "Quarantined" : machine.status}
            </span>
            {machine.quarantined ? (
              <button
                className="ghost"
                disabled={busyMachineId === machine.machineId}
                onClick={() => onClear(machine.machineId)}
              >
                {busyMachineId === machine.machineId ? "Clearing…" : "Clear quarantine"}
              </button>
            ) : null}
          </div>
        </div>

        <dl className="detail-grid">
          <div>
            <dt>Successful attempts</dt>
            <dd>{machine.successes}</dd>
          </div>
          <div>
            <dt>Failed attempts</dt>
            <dd>{machine.failures}</dd>
          </div>
          <div>
            <dt>Last success</dt>
            <dd>
              {machine.lastSuccessAt ? new Date(machine.lastSuccessAt).toLocaleString() : "—"}
            </dd>
          </div>
          <div>
            <dt>Last failure</dt>
            <dd>
              {machine.lastFailureAt ? new Date(machine.lastFailureAt).toLocaleString() : "—"}
            </dd>
          </div>
          <div>
            <dt>Profile updated</dt>
            <dd>{new Date(machine.updatedAt).toLocaleString()}</dd>
          </div>
        </dl>

        <h4>Provisioning history</h4>
        {machine.reports.length === 0 ? (
          <p className="muted">No provisioning reports in this history window.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Outcome</th>
                <th>Normalized reason</th>
                <th>Elapsed</th>
                <th>Reported</th>
              </tr>
            </thead>
            <tbody>
              {machine.reports.map((report, index) => (
                <tr key={`${report.reportedAt}-${index}`}>
                  <td data-label="Outcome">{report.outcome}</td>
                  <td data-label="Normalized reason">{report.failureReason ?? "—"}</td>
                  <td data-label="Elapsed">
                    {report.elapsedMs === null ? "—" : `${(report.elapsedMs / 1000).toFixed(1)} s`}
                  </td>
                  <td data-label="Reported">{new Date(report.reportedAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <h4>Workload performance</h4>
        {performanceState ? <p className="muted">{performanceState}</p> : null}
        {machine.performanceSummaries.map((summary, index) => (
          <div key={`${summary.runtime}-${index}`}>
            <p className="muted">
              {summary.modelType} · {summary.parameterBand} · {summary.runtime} ·{" "}
              {summary.quantizationBand} · {summary.contextBand}
            </p>
            <p>
              Median {summary.medianTokensPerMinute?.toFixed(1) ?? "—"} tokens/min ·{" "}
              {summary.sampleCount} samples · latest{" "}
              {summary.lastObservedAt ? new Date(summary.lastObservedAt).toLocaleString() : "—"} ·{" "}
              {gpuPerformanceRankingState(summary)}
            </p>
          </div>
        ))}
      </section>
    );
  });
}

/**
 * Who is using the product, and what they may see. Capabilities are granted here
 * and enforced in the product, so a change applies on its next request.
 */
function Accounts() {
  const [page, setPage] = useState(null);
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async (query) => {
    setError(null);
    try {
      setPage(await listAccounts({ query }));
    } catch (failure) {
      setError(
        failure.code === "unavailable"
          ? "The product cannot be reached right now. Check MAIA_INTERNAL_TOKEN and MAIA_WEB_INTERNAL_URL."
          : failure.message,
      );
    }
  }, []);

  useEffect(() => {
    void load("");
  }, [load]);

  async function toggle(account, capability, has) {
    if (has && capability === "operator") {
      const confirmed = window.confirm(
        `Revoke operator from ${account.email}? Their developer settings disappear on the next request.`,
      );
      if (!confirmed) {
        return;
      }
    }

    setBusyId(account.id);
    setError(null);
    setNotice(null);
    try {
      await changeCapability(account.id, has ? { revoke: capability } : { grant: capability });
      setNotice(`${capability} ${has ? "revoked from" : "granted to"} ${account.email}.`);
      await load(search);
    } catch (failure) {
      setError(
        failure.code === "last-operator"
          ? "That is the last operator. Grant somebody else first."
          : failure.message,
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      {error ? <div className="alert">{error}</div> : null}
      {notice ? <div className="muted">{notice}</div> : null}

      <section className="card">
        <h2>Accounts</h2>
        <div className="row">
          <input
            type="search"
            placeholder="Search by address"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void load(search);
              }
            }}
          />
          <button className="ghost" onClick={() => void load(search)}>
            Search
          </button>
          <span className="muted">{page ? `${page.total} accounts` : ""}</span>
        </div>

        {page && page.accounts.length === 0 ? (
          <p className="muted">No account matches that address.</p>
        ) : null}

        {page && page.accounts.length > 0 ? (
          <table className="table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Last seen</th>
                <th>Active runs</th>
                <th>Debug</th>
                <th>Operator</th>
              </tr>
            </thead>
            <tbody>
              {page.accounts.map((account) => {
                const hasDebug = account.capabilities.includes("debug");
                const hasOperator = account.capabilities.includes("operator");
                return (
                  <tr key={account.id}>
                    <td data-label="Account">
                      <a href={`#/accounts/${encodeURIComponent(account.id)}`}>{account.email}</a>
                    </td>
                    <td className="muted" data-label="Last seen">
                      {account.lastSeenAt ? new Date(account.lastSeenAt).toLocaleString() : "never"}
                    </td>
                    <td data-label="Active runs">{account.activeSessions}</td>
                    <td data-label="Debug">
                      <button
                        className="ghost"
                        disabled={busyId === account.id}
                        onClick={() => void toggle(account, "debug", hasDebug)}
                      >
                        {hasDebug ? "Revoke" : "Grant"}
                      </button>
                    </td>
                    <td data-label="Operator">
                      <button
                        className="ghost"
                        disabled={busyId === account.id}
                        onClick={() => void toggle(account, "operator", hasOperator)}
                      >
                        {hasOperator ? "Revoke" : "Grant"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
      </section>
    </>
  );
}

/** Money is stored in millionths of a dollar end to end. */
function usd(micro) {
  if (micro === null || micro === undefined) {
    return "—";
  }
  return `$${(micro / 1_000_000).toFixed(2)}`;
}

function when(value) {
  return value ? new Date(value).toLocaleString() : "—";
}

function duration(seconds) {
  if (seconds === null || seconds === undefined) {
    return "—";
  }
  const minutes = Math.floor(seconds / 60);
  return minutes >= 1 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

/**
 * One person, in one page.
 *
 * The server decides what may be shown: this view renders what it receives and
 * never asks for a secret. Sections are independent so a slow or missing one
 * explains itself instead of blanking the page.
 */
function AccountDetail({ accountId }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [offset, setOffset] = useState(0);

  const limit = 20;

  const load = useCallback(
    async (nextOffset = 0) => {
      setError(null);
      try {
        setDetail(await accountDetail(accountId, { limit, offset: nextOffset }));
        setOffset(nextOffset);
      } catch (failure) {
        if (failure.status === 404) {
          setGone(true);
          setDetail(null);
          return;
        }
        setError(
          failure.code === "unavailable" || failure.status === 503
            ? "The product cannot be reached right now. Check MAIA_INTERNAL_TOKEN and MAIA_WEB_INTERNAL_URL."
            : failure.message,
        );
      }
    },
    [accountId],
  );

  useEffect(() => {
    void load(0);
  }, [load]);

  async function toggle(capability, has) {
    if (has && capability === "operator") {
      const confirmed = window.confirm(
        `Revoke operator from ${detail.account.email}? Their developer settings disappear on the next request.`,
      );
      if (!confirmed) {
        return;
      }
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await changeCapability(accountId, has ? { revoke: capability } : { grant: capability });
      setNotice(`${capability} ${has ? "revoked from" : "granted to"} ${detail.account.email}.`);
      await load(offset);
    } catch (failure) {
      setError(
        failure.code === "last-operator"
          ? "That is the last operator. Grant somebody else first."
          : failure.message,
      );
    } finally {
      setBusy(false);
    }
  }

  if (gone) {
    return (
      <section className="card">
        <a className="back-link" href="#/accounts">
          ← Accounts
        </a>
        <h2>Account no longer exists</h2>
        <p className="muted">
          The product has no account with that id. It may have been deleted since the list was
          loaded.
        </p>
      </section>
    );
  }

  if (!detail) {
    return (
      <section className="card">
        <a className="back-link" href="#/accounts">
          ← Accounts
        </a>
        {error ? <div className="alert">{error}</div> : <p className="muted">Loading…</p>}
      </section>
    );
  }

  const account = detail.account;
  const hasDebug = account.capabilities.includes("debug");
  const hasOperator = account.capabilities.includes("operator");
  const usage = detail.usage;
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.max(1, Math.ceil(detail.history.total / limit));

  return (
    <>
      <a className="back-link" href="#/accounts">
        ← Accounts
      </a>
      {error ? <div className="alert">{error}</div> : null}
      {notice ? <div className="muted">{notice}</div> : null}

      <section className="card">
        <div className="row space-between">
          <div>
            <h2>{account.email}</h2>
            <p className="muted">
              Joined {when(account.createdAt)} · last seen {when(account.lastSeenAt)}
            </p>
          </div>
          <button className="ghost" disabled={busy} onClick={() => void load(offset)}>
            Reload
          </button>
        </div>
        <dl className="detail-grid">
          <div>
            <dt>Account id</dt>
            <dd className="wrap">{account.id}</dd>
          </div>
          <div>
            <dt>Active runs</dt>
            <dd>{account.activeSessions}</dd>
          </div>
          <div>
            <dt>Debug</dt>
            <dd>{hasDebug ? "granted" : "—"}</dd>
          </div>
          <div>
            <dt>Operator</dt>
            <dd>{hasOperator ? "granted" : "—"}</dd>
          </div>
        </dl>
        <div className="row">
          <button className="ghost" disabled={busy} onClick={() => void toggle("debug", hasDebug)}>
            {hasDebug ? "Revoke debug" : "Grant debug"}
          </button>
          <button
            className="ghost"
            disabled={busy}
            onClick={() => void toggle("operator", hasOperator)}
          >
            {hasOperator ? "Revoke operator" : "Grant operator"}
          </button>
        </div>
      </section>

      <section className="card">
        <h2>Running now</h2>
        {detail.now.length === 0 ? (
          <p className="muted">No machine is rented for this account.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Model</th>
                <th>State</th>
                <th>Elapsed</th>
                <th>Accrued</th>
                <th>Machine</th>
              </tr>
            </thead>
            <tbody>
              {detail.now.map((run) => (
                <tr key={run.id}>
                  <td data-label="Model" className="models wrap">
                    {run.modelId}
                  </td>
                  <td data-label="State">{run.state}</td>
                  <td data-label="Elapsed">{duration(run.elapsedSeconds)}</td>
                  <td data-label="Accrued">{usd(run.accruedMicroUsd)}</td>
                  <td data-label="Machine">
                    {run.simulated ? "simulated" : (run.host ?? "unknown")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h2>Usage, last {usage.windowDays} days</h2>
        {usage.available ? (
          <dl className="detail-grid">
            <div>
              <dt>Runs measured</dt>
              <dd>{usage.runs ?? 0}</dd>
            </div>
            <div>
              <dt>Output tokens</dt>
              <dd>{(usage.outputTokens ?? 0).toLocaleString()}</dd>
            </div>
            <div>
              <dt>Average speed</dt>
              <dd>
                {usage.avgTokensPerSecond
                  ? `${usage.avgTokensPerSecond.toFixed(1)} tok/s`
                  : "no measurements"}
              </dd>
            </div>
            <div>
              <dt>Spent</dt>
              <dd>{usd(usage.spendMicroUsd ?? 0)}</dd>
            </div>
            <div>
              <dt>Outcomes</dt>
              <dd>
                {Object.entries(usage.outcomes ?? {})
                  .map(([outcome, count]) => `${count} ${outcome}`)
                  .join(" · ") || "—"}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="muted">
            This account switched usage reporting off, so no token or speed figures are stored.
          </p>
        )}
      </section>

      <section className="card">
        <h2>History</h2>
        <p className="muted">{detail.history.total} runs recorded.</p>
        {detail.history.runs.length === 0 ? (
          <p className="muted">No run has been started yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Started</th>
                <th>Duration</th>
                <th>Rate</th>
                <th>Ended</th>
              </tr>
            </thead>
            <tbody>
              {detail.history.runs.map((run) => (
                <tr key={run.id}>
                  <td data-label="Model" className="models wrap">
                    {run.modelId}
                  </td>
                  <td data-label="Started">{when(run.startedAt)}</td>
                  <td data-label="Duration">{duration(run.durationSeconds)}</td>
                  <td data-label="Rate">{usd(run.rateMicroUsd ?? run.hourlyRateMicroUsd)}/h</td>
                  <td data-label="Ended">
                    {run.state === "ended" || run.state === "cancelled" || run.state === "failed"
                      ? `${run.state}${run.endReason ? ` (${run.endReason})` : ""}`
                      : run.state}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {detail.history.total > limit ? (
          <div className="row">
            <button
              className="ghost"
              disabled={offset === 0}
              onClick={() => void load(Math.max(0, offset - limit))}
            >
              Newer
            </button>
            <span className="muted">
              page {page} of {pages}
            </span>
            <button
              className="ghost"
              disabled={offset + limit >= detail.history.total}
              onClick={() => void load(offset + limit)}
            >
              Older
            </button>
          </div>
        ) : null}
      </section>

      <section className="card">
        <h2>Stored data</h2>
        <dl className="detail-grid">
          <div>
            <dt>Conversations</dt>
            <dd>{detail.storage.conversations}</dd>
          </div>
          <div>
            <dt>Messages</dt>
            <dd>{detail.storage.messages}</dd>
          </div>
          <div>
            <dt>Images</dt>
            <dd>{detail.storage.images}</dd>
          </div>
          <div>
            <dt>Oldest</dt>
            <dd>{when(detail.storage.oldestAt)}</dd>
          </div>
          <div>
            <dt>Newest</dt>
            <dd>{when(detail.storage.newestAt)}</dd>
          </div>
        </dl>
        <p className="muted">
          Counts only. Conversation titles, message text and image files never leave the product.
        </p>
      </section>

      <section className="card">
        <h2>Settings</h2>
        <dl className="detail-grid">
          {Object.entries(detail.settings).map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd className="wrap">
                {value === null || value === undefined
                  ? "—"
                  : typeof value === "object"
                    ? JSON.stringify(value)
                    : String(value)}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="card">
        <h2>Provider keys</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Provider</th>
              <th>Saved</th>
              <th>Status</th>
              <th>Last verified</th>
            </tr>
          </thead>
          <tbody>
            {detail.credentials.map((entry) => (
              <tr key={entry.provider}>
                <td data-label="Provider">{entry.provider}</td>
                <td data-label="Saved">{entry.present ? "yes" : "no"}</td>
                <td data-label="Status">{entry.status}</td>
                <td data-label="Last verified">{when(entry.lastVerifiedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted">
          Presence and verification only. The key itself is never readable here, by design.
        </p>
      </section>
    </>
  );
}

function SignIn({ onSignedIn }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="card signin"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const session = await signIn(email, password);
          onSignedIn(session);
        } catch (failure) {
          setError(failure.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Sign in</h2>
      {error ? <div className="alert">{error}</div> : null}
      <label>
        Email
        <input
          type="email"
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
      </label>
      <label style={{ marginTop: "0.75rem" }}>
        Password
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </label>
      <div className="row" style={{ marginTop: "1rem" }}>
        <button type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </div>
    </form>
  );
}

function Operations() {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      setStatus(await catalogueStatus());
    } catch (failure) {
      setError(failure.message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      await forceRefresh();
      await load();
    } catch (failure) {
      setError(
        failure.code === "refresh_in_progress"
          ? "A refresh is already running. Wait for it to finish."
          : failure.message,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error ? <div className="alert">{error}</div> : null}

      <section className="card">
        <h2>Catalogue snapshot</h2>
        <div className="row">
          <span className={status?.snapshot ? "pill ok" : "pill warn"}>
            {status?.snapshot ? `v${status.snapshot.version}` : "not built"}
          </span>
          {status?.snapshot ? (
            <span className="muted">
              {status.snapshot.modelCount} models · {status.snapshot.supportedCount} supported ·{" "}
              {status.ageMinutes} min old
            </span>
          ) : (
            <span className="muted">No snapshot has been published yet.</span>
          )}
          <span style={{ marginLeft: "auto" }}>
            <button onClick={refresh} disabled={busy}>
              {busy ? "Refreshing…" : "Force refresh"}
            </button>
          </span>
        </div>
      </section>

      <section className="card">
        <h2>Recent runs</h2>
        <table>
          <thead>
            <tr>
              <th>Started</th>
              <th>Trigger</th>
              <th>Outcome</th>
              <th>Models</th>
              <th>Failed</th>
              <th>Error</th>
            </tr>
          </thead>
          <tbody>
            {(status?.runs ?? []).map((run) => (
              <tr key={run.id}>
                <td data-label="Started">{new Date(run.startedAt).toLocaleString()}</td>
                <td data-label="Trigger">{run.trigger}</td>
                <td data-label="Outcome">
                  <span className={run.outcome === "success" ? "pill ok" : "pill danger"}>
                    {run.outcome}
                  </span>
                </td>
                <td data-label="Models">{run.models}</td>
                <td data-label="Failed">{run.failed}</td>
                <td className="muted" data-label="Error">
                  {run.error ?? ""}
                </td>
              </tr>
            ))}
            {status && status.runs.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted" data-label="Runs">
                  No runs yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>
    </>
  );
}

const emptyDraft = {
  id: null,
  title: "",
  description: "",
  modelsText: "",
  imageUrl: "",
  enabled: true,
  version: 0,
};

function UseCases() {
  const [useCases, setUseCases] = useState([]);
  const [draft, setDraft] = useState(emptyDraft);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setUseCases(await listUseCases());
    } catch (failure) {
      setError(failure.message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const models = useMemo(
    () =>
      draft.modelsText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    [draft.modelsText],
  );

  function edit(useCase) {
    setDraft({
      id: useCase.id,
      title: useCase.title,
      description: useCase.description,
      modelsText: useCase.models.map((model) => model.id).join("\n"),
      imageUrl: useCase.imageUrl ?? "",
      enabled: useCase.enabled,
      version: useCase.version,
    });
    setNotice(null);
    setError(null);
  }

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const payload = {
      title: draft.title,
      description: draft.description,
      models,
      imageUrl: draft.imageUrl || null,
      enabled: draft.enabled,
      ...(draft.id ? { version: draft.version } : {}),
    };

    try {
      if (draft.id) {
        await updateUseCase(draft.id, payload);
        setNotice("Saved.");
      } else {
        await createUseCase(payload);
        setNotice("Created.");
      }
      setDraft(emptyDraft);
      await load();
    } catch (failure) {
      setError(
        failure.code === "conflict"
          ? "Someone else changed this use case. Reload it before saving."
          : failure.message,
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove(useCase) {
    if (!window.confirm(`Delete "${useCase.title}"?`)) {
      return;
    }
    await deleteUseCase(useCase.id);
    await load();
  }

  async function move(index, delta) {
    const next = [...useCases];
    const target = index + delta;
    if (target < 0 || target >= next.length) {
      return;
    }
    [next[index], next[target]] = [next[target], next[index]];
    setUseCases(next);
    await reorderUseCases(next.map((useCase) => useCase.id));
  }

  async function attachImage(file) {
    if (!file) {
      return;
    }
    const dataUrl = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(file);
    });
    const [meta, base64] = dataUrl.split(",");
    const contentType = meta.slice(meta.indexOf(":") + 1).split(";")[0];

    try {
      const { url } = await uploadImage(contentType, base64);
      setDraft((current) => ({ ...current, imageUrl: url }));
      setError(null);
    } catch (failure) {
      setError(failure.message);
    }
  }

  return (
    <>
      {error ? <div className="alert">{error}</div> : null}
      {notice ? <div className="card muted">{notice}</div> : null}

      <div className="grid-2">
        <section className="card">
          <h2>Basic-mode use cases</h2>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Title</th>
                <th>Models</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {useCases.map((useCase, index) => (
                <tr key={useCase.id}>
                  <td data-label="Order">
                    <button className="ghost" onClick={() => move(index, -1)} aria-label="Move up">
                      ↑
                    </button>
                    <button className="ghost" onClick={() => move(index, 1)} aria-label="Move down">
                      ↓
                    </button>
                  </td>
                  <td data-label="Use case">
                    <strong>{useCase.title}</strong>
                    <div>
                      <span className={useCase.enabled ? "pill ok" : "pill warn"}>
                        {useCase.enabled ? "enabled" : "disabled"}
                      </span>{" "}
                      <span className="pill">v{useCase.version}</span>
                    </div>
                  </td>
                  <td data-label="Models">
                    <ul className="models">
                      {useCase.models.map((model) => (
                        <li key={model.id}>
                          {model.id}{" "}
                          {model.missing ? (
                            <span className="pill danger">missing</span>
                          ) : model.supported ? (
                            <span className="pill ok">{model.engine}</span>
                          ) : (
                            <span className="pill warn">unsupported</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="row" data-label="Actions">
                    <button className="ghost" onClick={() => edit(useCase)}>
                      Edit
                    </button>
                    <button className="danger" onClick={() => remove(useCase)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
              {useCases.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted" data-label="Use cases">
                    No use cases yet. Create the first one on the right.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </section>

        <form className="card" onSubmit={save}>
          <h2>{draft.id ? "Edit use case" : "New use case"}</h2>

          <label>
            Title
            <input
              value={draft.title}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              minLength={3}
              maxLength={120}
              required
            />
          </label>

          <label style={{ marginTop: "0.7rem" }}>
            Description
            <textarea
              value={draft.description}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              minLength={10}
              maxLength={2000}
              required
            />
          </label>

          <label style={{ marginTop: "0.7rem" }}>
            Models, in preference order (one id per line)
            <textarea
              value={draft.modelsText}
              onChange={(event) => setDraft({ ...draft, modelsText: event.target.value })}
              placeholder={
                "Qwen/Qwen2.5-7B-Instruct\nhuihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF"
              }
              required
            />
          </label>
          <p className="muted">
            The catalogue picks the first entry that the snapshot marks supported; unsupported
            entries stay here and are skipped, never silently dropped.
          </p>

          <label style={{ marginTop: "0.7rem" }}>
            Image (PNG, JPEG or WebP, max 2 MB)
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => attachImage(event.target.files?.[0])}
            />
          </label>
          {draft.imageUrl ? <img className="preview" src={draft.imageUrl} alt="" /> : null}

          <label className="row" style={{ marginTop: "0.7rem" }}>
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
              style={{ width: "auto" }}
            />
            Enabled
          </label>

          <div className="row" style={{ marginTop: "1rem" }}>
            <button type="submit" disabled={busy}>
              {busy ? "Saving…" : draft.id ? "Save changes" : "Create"}
            </button>
            {draft.id ? (
              <button type="button" className="ghost" onClick={() => setDraft(emptyDraft)}>
                Cancel
              </button>
            ) : null}
          </div>
        </form>
      </div>
    </>
  );
}

function Audit() {
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    listAudit()
      .then(setEntries)
      .catch((failure) => setError(failure.message));
  }, []);

  return (
    <section className="card">
      {error ? <div className="alert">{error}</div> : null}
      <h2>Audit trail</h2>
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Target</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry, index) => (
            <tr key={`${entry.occurredAt}-${index}`}>
              <td data-label="When">{new Date(entry.occurredAt).toLocaleString()}</td>
              <td className="muted" data-label="Actor">
                {entry.actorKind}
                {entry.actorId ? `:${entry.actorId.slice(0, 8)}` : ""}
              </td>
              <td data-label="Action">{entry.action}</td>
              <td className="models" data-label="Target">
                {entry.target ?? ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * Releases by day and reason (feature 011).
 *
 * Counts only: the product's projection contains no account, machine, model or
 * address, so this view cannot leak one. Every cell carries `data-label` so the
 * phone tier stacks it like every other table here.
 */
function Provisioning() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    provisioningSummary(days)
      .then((result) => {
        if (!cancelled) {
          setData(result?.summary ?? null);
        }
      })
      .catch((failure) => {
        if (!cancelled) {
          setError(failure.message);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [days]);

  return (
    <section className="panel">
      <h2>Provisioning</h2>
      <p className="muted">
        How many runs were released, and why. Counts only — no account, machine or model is named.
      </p>

      <label className="inline-field">
        <span>Window</span>
        <select value={days} onChange={(event) => setDays(Number(event.target.value))}>
          <option value={7}>7 days</option>
          <option value={30}>30 days</option>
          <option value={90}>90 days</option>
        </select>
      </label>

      {error ? <div className="alert">{error}</div> : null}

      {data && data.total === 0 ? <p className="muted">No releases in this window.</p> : null}

      {data && data.total > 0 ? (
        <table>
          <thead>
            <tr>
              <th>Day</th>
              <th>Releases</th>
              <th>Reasons</th>
            </tr>
          </thead>
          <tbody>
            {data.days.map((day) => (
              <tr key={day.day}>
                <td data-label="Day">{day.day}</td>
                <td data-label="Releases">{day.total}</td>
                <td data-label="Reasons">
                  {day.reasons
                    .map((entry) => `${entry.reason.replace(/_/g, " ")} ×${entry.count}`)
                    .join(" · ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
