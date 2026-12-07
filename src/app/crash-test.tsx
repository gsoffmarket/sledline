"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { AccountReport, CrashReport, Run, ScenarioSummary } from "@/crash";
import type { Margin } from "@/fork";
import text from "./en.json";
import { SignFix } from "./sign-fix";

type Stage = { stage: string; atMs: number };
type ErrorCode = keyof typeof text.errors;
type State =
  | { status: "idle" }
  | { status: "running"; stages: Stage[] }
  | { status: "failed"; code: ErrorCode }
  | { status: "done"; stages: Stage[]; report: CrashReport };

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
const gapPercent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York", timeZoneName: "short" });

/** CrashTest owns the wallet form, the streamed progress and the report. `children` is the hero copy. */
export function CrashTest({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });

  const run = useCallback(async (address: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("wallet", address);
    window.history.replaceState(null, "", url);
    const stages: Stage[] = [];
    setState({ status: "running", stages });
    try {
      const response = await fetch(`/api/v1/crash?wallet=${encodeURIComponent(address)}`);
      if (!response.ok || !response.body) {
        const problem = (await response.json().catch(() => ({}))) as { code?: string };
        setState({ status: "failed", code: errorCode(problem.code) });
        return;
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffered += value;
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          if (!line) continue;
          const event = JSON.parse(line) as { type: "stage"; stage: string; atMs: number } | { type: "report"; report: CrashReport } | { type: "error"; code: string };
          if (event.type === "stage") {
            stages.push({ stage: event.stage, atMs: event.atMs });
            setState({ status: "running", stages: [...stages] });
          } else if (event.type === "report") {
            setState({ status: "done", stages, report: event.report });
            return;
          } else {
            setState({ status: "failed", code: errorCode(event.code) });
            return;
          }
        }
      }
      setState({ status: "failed", code: "network" });
    } catch {
      setState({ status: "failed", code: "network" });
    }
  }, []);

  useEffect(() => {
    const preset = new URL(window.location.href).searchParams.get("wallet");
    if (!preset) return;
    setWallet(preset);
    void run(preset);
  }, [run]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const address = wallet.trim();
    if (address) void run(address);
  };

  return (
    <>
      <div className="wrap">
        <section className="hero" id="test" aria-labelledby="hero-title">
          <div>{children}</div>
          <form className="test-form" onSubmit={submit}>
            <label htmlFor="wallet" className="mono">{text.form.label}</label>
            <div className="test-row">
              <input
                id="wallet"
                name="wallet"
                value={wallet}
                onChange={(event) => setWallet(event.target.value)}
                placeholder={text.form.placeholder}
                autoComplete="off"
                spellCheck={false}
                required
                aria-describedby="wallet-hint"
              />
              <button className="button" type="submit" disabled={state.status === "running"}>
                {state.status === "running" ? text.form.running : text.form.submit}
              </button>
            </div>
            <span id="wallet-hint" className="muted small">{text.form.hint}</span>
          </form>
        </section>
      </div>
      <div aria-live="polite">
        {state.status === "running" && <Progress stages={state.stages} />}
        {state.status === "failed" && (
          <div className="wrap"><p className="alert" role="alert">{text.errors[state.code]}</p></div>
        )}
        {state.status === "done" && <Report report={state.report} />}
      </div>
    </>
  );
}

function errorCode(code: string | undefined): ErrorCode {
  return code && code in text.errors ? (code as ErrorCode) : "fork-failed";
}

function Progress({ stages }: { stages: Stage[] }) {
  const [startedAt] = useState(() => performance.now());
  const [elapsedMs, setElapsedMs] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setElapsedMs(performance.now() - startedAt), 100);
    return () => clearInterval(timer);
  }, [startedAt]);
  return (
    <section className="section" aria-label={text.stages.title}>
      <div className="wrap">
        <ol className="stages">
          {stages.map((stage, index) => (
            <li key={stage.stage} data-current={index === stages.length - 1}>
              <time className="mono">{(stage.atMs / 1000).toFixed(1)}s</time>
              <span>{stage.stage}</span>
            </li>
          ))}
        </ol>
        {/* Hidden from assistive tech: it sits in a live region and would be announced every tick. */}
        <div className="running" aria-hidden="true">
          <div className="running-bar" />
          <time className="mono muted">{(elapsedMs / 1000).toFixed(1)}s</time>
        </div>
      </div>
    </section>
  );
}

function Report({ report }: { report: CrashReport }) {
  const scenarios = new Map(report.scenarios.map((scenario) => [scenario.id, scenario]));
  return (
    <>
      {report.accounts.map((account) => (
        <Account key={account.subaccount} account={account} scenarios={scenarios} authority={report.authority} />
      ))}
      <div className="wrap">
        <p className="muted small">{text.report.testedAt.replace("{time}", date.format(new Date(report.testedAt)))}</p>
      </div>
    </>
  );
}

function Account({ account, scenarios, authority }: { account: AccountReport; scenarios: Map<string, ScenarioSummary>; authority: string }) {
  const kind = account.subaccount === 0 ? text.report.cross : text.report.isolated;
  return (
    <section className="section" aria-labelledby={`sub-${account.subaccount}`}>
      <div className="wrap">
        <div className="report-head">
          <h2 id={`sub-${account.subaccount}`} className="heading">
            {text.report.subaccount} {account.subaccount} <span className="muted">· {kind}</span>
          </h2>
          <span className="mono fork-tag">{text.report.forkLabel}</span>
        </div>
        <div className="tiles">
          <Tile label={`${text.report.today}: ${text.report.collateral}`} value={usd.format(account.before.effectiveCollateral)} />
          <Tile label={text.report.maintenance} value={usd.format(account.before.maintenanceMargin)} />
          <Tile label={text.report.positions} value={String(account.before.positionCount)} />
          <Tile label={text.report.breaking.title} value={account.breaking ? gapPercent.format(account.breaking.gap) : "> 60%"} />
        </div>
        <p className="subtle">
          {account.breaking ? text.report.breaking.body.replace("{gap}", gapPercent.format(account.breaking.gap)) : text.report.breaking.none}
        </p>
        <div className="scenarios">
          {account.runs.map((run) => (
            <ScenarioCard key={run.scenarioId} run={run} scenario={scenarios.get(run.scenarioId)} account={account} />
          ))}
          {account.breaking && (
            <ScenarioCard
              run={account.breaking.run}
              account={account}
              scenario={{ id: account.breaking.run.scenarioId, label: `${text.report.breaking.title}: ${gapPercent.format(account.breaking.gap)}`, reopenAt: null, moves: Object.fromEntries(account.exposures.map((exposure) => [exposure.symbol, exposure.side === "long" ? -account.breaking!.gap : account.breaking!.gap])) }}
            />
          )}
        </div>
        <Fix account={account} scenarios={scenarios} authority={authority} />
      </div>
    </section>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="tile">
      <div className="mono subtle">{label}</div>
      <div className="value">{value}</div>
    </div>
  );
}

function ScenarioCard({ run, scenario, account }: { run: Run; scenario: ScenarioSummary | undefined; account: AccountReport }) {
  return (
    <article className="scenario" aria-label={scenario?.label}>
      <div>
        <div className="mono subtle">{scenario?.label}</div>
        {scenario?.reopenAt && <div className="mono muted">{text.report.recordedOn}: {date.format(new Date(scenario.reopenAt))}</div>}
      </div>
      <div>
        <p className="verdict" data-verdict={run.verdict}>{text.report.verdict[run.verdict]}</p>
        <p className="subtle verdict-detail">{text.report.verdictDetail[run.verdict]}</p>
      </div>
      <MarginBar margin={run.afterReopen} label={text.report.afterReopen} />
      <div className="table-scroll">
        <table>
          <thead>
            <tr className="mono"><th>{text.report.market}</th><th>{text.report.side}</th><th className="num">{text.report.notional}</th><th className="num">{text.report.move}</th></tr>
          </thead>
          <tbody>
            {account.exposures.map((exposure) => (
              <tr key={exposure.symbol}>
                <td className="mono">{exposure.symbol}</td>
                <td>{exposure.side}</td>
                <td className="num">{usd.format(exposure.notionalUsd)}</td>
                <td className="num">{percent.format(scenario?.moves[exposure.symbol] ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {run.verdict !== "survives" && (
        <div>
          <div className="mono subtle">{text.report.liquidations}</div>
          <p className="liquidated-list">
            {liquidatedSymbols(run).join(", ") || text.report.none}
            <span className="muted"> · {text.report.positions} {run.afterReopen.positionCount} → {run.end.positionCount}</span>
          </p>
        </div>
      )}
    </article>
  );
}

function liquidatedSymbols(run: Run): string[] {
  return [...new Set(run.liquidations.filter((attempt) => attempt.outcome === "liquidated").map((attempt) => attempt.symbol))];
}

function MarginBar({ margin, label }: { margin: Margin; label: string }) {
  const scale = Math.max(margin.effectiveCollateral, margin.maintenanceMargin, 1) * 1.1;
  const fill = Math.max(0, margin.effectiveCollateral) / scale;
  return (
    <div className="margin-bar" data-short={margin.liquidatable}>
      <div className="mono subtle">{label}</div>
      <div className="track" role="img" aria-label={`${text.report.collateral} ${usd.format(margin.effectiveCollateral)}, ${text.report.maintenance} ${usd.format(margin.maintenanceMargin)}`}>
        <div className="fill" style={{ width: `${fill * 100}%` }} />
        <div className="line" style={{ left: `${(margin.maintenanceMargin / scale) * 100}%` }} />
      </div>
      <div className="mono muted">
        {text.report.collateral} {usd.format(margin.effectiveCollateral)} · {text.report.maintenance} {usd.format(margin.maintenanceMargin)}
      </div>
    </div>
  );
}

function Fix({ account, scenarios, authority }: { account: AccountReport; scenarios: Map<string, ScenarioSummary>; authority: string }) {
  if (!account.fix) return <p className="subtle fix-none">{text.report.fix.none}</p>;
  return (
    <div className="callout fix">
      <span className="mono eyebrow"><span className="dot" aria-hidden="true" />{text.report.fix.title}</span>
      <p className="heading">{text.report.fix.deposit.replace("{amount}", usd.format(account.fix.depositUsd))}</p>
      <div className="table-scroll">
        <table>
          <caption className="mono">{text.report.fix.verified} · {text.report.forkLabel}</caption>
          <thead>
            <tr className="mono"><th>{text.report.scenario}</th><th>{text.report.verdictHeader}</th><th className="num">{text.report.collateral}</th><th className="num">{text.report.maintenance}</th></tr>
          </thead>
          <tbody>
            {account.fix.runs.map((run) => (
              <tr key={run.scenarioId}>
                <td>{scenarios.get(run.scenarioId)?.label}</td>
                <td>{text.report.verdict[run.verdict]}</td>
                <td className="num">{usd.format(run.afterReopen.effectiveCollateral)}</td>
                <td className="num">{usd.format(run.afterReopen.maintenanceMargin)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <SignFix authority={authority} subaccount={account.subaccount} amountUsd={account.fix.depositUsd} amountLabel={usd.format(account.fix.depositUsd)} />
    </div>
  );
}
