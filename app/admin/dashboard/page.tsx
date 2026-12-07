import { notFound } from "next/navigation";
import { getSession } from "@/lib/session";
import { getAddedAdmins, isAdmin, ownerIds } from "@/lib/admin";
import { getWorkflowSnapshot, type CardInfo } from "@/lib/pcoWorkflow";
import { getStaff } from "@/lib/staff";
import { getHidden } from "@/lib/hidden";
import { FAILURE_LABELS, getFailures } from "@/lib/loginFailures";
import { getSessionProblems } from "@/lib/sessionProblems";
import { buildStats } from "@/lib/dashboard";
import { easternDay, inRange, parseRange, presets, prettyDay } from "@/lib/dateRange";
import TopBar from "@/components/TopBar";
import PersonAvatar from "@/components/PersonAvatar";

export const dynamic = "force-dynamic";

const STALL_CHOICES = [7, 14, 30];
const DAY_MS = 86_400_000;

const fmt = (iso: string) =>
  iso
    ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    : "";

function PersonRow({ c, detail, back, isHidden }: { c: CardInfo; detail: string; back: string; isHidden: boolean }) {
  return (
    <li className="chapter">
      <PersonAvatar name={c.name} src={c.avatar} />
      <span className="chapter-title">{c.name}</span>
      <span className="status">{detail}</span>
      <a className="link-btn" href={`/admin?q=${encodeURIComponent(c.name)}`}>Move forward</a>
      <form action="/api/admin/hidden" method="post">
        <input type="hidden" name="action" value={isHidden ? "show" : "hide"} />
        <input type="hidden" name="personId" value={c.personId} />
        <input type="hidden" name="returnTo" value={back} />
        <button type="submit" className="link-btn">{isHidden ? "Unhide" : "Hide"}</button>
      </form>
    </li>
  );
}

export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{ days?: string; session?: string; wf?: string; admins?: string; staff?: string; hidden?: string; just?: string; view?: string; from?: string; to?: string }>;
}) {
  const session = await getSession();
  if (!(await isAdmin(session))) notFound();

  const params = await searchParams;
  const days = STALL_CHOICES.includes(Number(params.days)) ? Number(params.days) : 14;

  let snapshot;
  try {
    snapshot = await getWorkflowSnapshot();
  } catch (err) {
    console.error("Dashboard failed to load:", err);
    return (
      <>
        <TopBar />
        <main className="page">
          <p><a className="back" href="/admin">&larr; Admin</a></p>
          <div className="card">
            <h1>Dashboard</h1>
            <p className="notice" role="alert">
              We couldn't load progress from Planning Center. Please refresh in a minute.
            </p>
          </div>
        </main>
      </>
    );
  }

  const { total, titles, workflows } = snapshot;
  const wf = workflows.some((w) => w.id === params.wf) ? (params.wf as string) : "";
  // Admins' own cards are mostly test runs, so they're left out unless asked for.
  const showAdmins = params.admins === "1";
  const adminIds = new Set([...ownerIds(), ...(await getAddedAdmins()).map((a) => a.id)]);
  // Staff are hidden the same way, with their own switch.
  const showStaff = params.staff === "1";
  const staffIds = new Set((await getStaff()).map((s) => s.id));
  // People an admin hid with the Hide link: also left out unless asked for.
  const showHidden = params.hidden === "1";
  const hiddenIds = new Set((await getHidden({ fresh: true }).catch(() => getHidden())).map((h) => h.id));
  // What was just hidden or unhidden counts immediately, even if storage hasn't caught up.
  const just = /^(hide|show):(\d+)$/.exec(params.just ?? "");
  if (just) (just[1] === "hide" ? hiddenIds.add(just[2]) : hiddenIds.delete(just[2]));
  const isOut = (id: string) =>
    (!showAdmins && adminIds.has(id)) || (!showStaff && staffIds.has(id)) || (!showHidden && hiddenIds.has(id));
  const visible = snapshot.cards.filter((c) => !isOut(c.personId));
  const hiddenCount = showAdmins ? 0 : snapshot.cards.filter((c) => adminIds.has(c.personId)).length;
  const hiddenStaff = showStaff
    ? 0
    : snapshot.cards.filter((c) => staffIds.has(c.personId) && !adminIds.has(c.personId)).length;
  const hiddenPeople = showHidden
    ? 0
    : snapshot.cards.filter((c) => hiddenIds.has(c.personId) && !adminIds.has(c.personId) && !staffIds.has(c.personId)).length;
  // Picked date range (?from=&to=), kept when other links on the page are clicked.
  const range = parseRange(params.from, params.to);
  const rangeQuery = range ? `&from=${range.from}&to=${range.to}` : "";
  const toggleHref = (admins: boolean, staff: boolean, hidden: boolean) =>
    `/admin/dashboard?days=${days}${wf ? `&wf=${wf}` : ""}${admins ? "&admins=1" : ""}${staff ? "&staff=1" : ""}${hidden ? "&hidden=1" : ""}${rangeQuery}`;
  const exportQuery = [showAdmins && "admins=1", showStaff && "staff=1", showHidden && "hidden=1"].filter(Boolean).join("&");
  const cards = wf ? visible.filter((c) => c.workflowId === wf) : visible;
  const adminQuery =
    (showAdmins ? "&admins=1" : "") + (showStaff ? "&staff=1" : "") + (showHidden ? "&hidden=1" : "") + rangeQuery;
  const weekAgo = Date.now() - 7 * DAY_MS;
  const failures = (await getFailures()).filter((f) => Date.parse(f.at) > weekAgo).reverse();
  const failureCounts = new Map<string, number>();
  for (const f of failures) failureCounts.set(f.reason, (failureCounts.get(f.reason) ?? 0) + 1);
  // Possible duplicates: one person with more than one card, or two profiles with the same name.
  const cardsByPerson = new Map<string, CardInfo[]>();
  // Across every campus workflow, so a duplicate in another campus still shows when filtering.
  for (const c of visible) cardsByPerson.set(c.personId, [...(cardsByPerson.get(c.personId) ?? []), c]);
  const profilesByName = new Map<string, Map<string, CardInfo>>();
  for (const c of visible) {
    const key = c.name.trim().toLowerCase();
    if (!key || key === "(unknown)") continue;
    const profiles = profilesByName.get(key) ?? new Map<string, CardInfo>();
    if (!profiles.has(c.personId)) profiles.set(c.personId, c);
    profilesByName.set(key, profiles);
  }
  const multiCard = [...cardsByPerson.values()].filter((list) => list.length > 1);
  const sameName = [...profilesByName.values()].filter((m) => m.size > 1).map((m) => [...m.values()]);
  const campusLabel = new Map(workflows.map((w) => [w.id, w.label]));
  const where = (c: CardInfo) =>
    `${c.completed >= total ? "Completed" : `Session ${c.completed + 1}`} (${campusLabel.get(c.workflowId) ?? "workflow"})`;
  const pcoProfile = (id: string) => `https://people.planningcenteronline.com/people/AC${id}`;
  const sessionProblems = (await getSessionProblems()).filter((p) => Date.parse(p.at) > weekAgo).reverse();
  const mins = (sec: number) => `${Math.max(1, Math.round(sec / 60))} min`;
  const stats = buildStats(cards, titles, days);
  const wfQuery = (wf ? `&wf=${wf}` : "") + adminQuery;
  // Clicking one of the four boxes at the top lists the people behind that number.
  const VIEWS = ["started", "progress", "completed", "stalled"] as const;
  type View = (typeof VIEWS)[number];
  const view: View | null = VIEWS.find((v) => v === params.view) ?? null;
  const picked = Number(params.session);
  const detail = !view && Number.isInteger(picked) && picked >= 1 && picked <= total ? picked : null;
  const hereParams = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (k !== "just" && typeof v === "string" && v) hereParams.set(k, v);
  const back = `/admin/dashboard?${hereParams.toString()}${view || detail ? "#people" : ""}`;

  const DAY = 86_400_000;
  const now = Date.now();
  const quietDays = (c: CardInfo) => Math.max(0, Math.floor((now - Date.parse(c.movedAt || c.createdAt)) / DAY));
  const byTime = (a: CardInfo, b: CardInfo, key: "createdAt" | "movedAt", dir: 1 | -1) =>
    dir * ((Date.parse(a[key]) || 0) - (Date.parse(b[key]) || 0));
  const viewRows: { c: CardInfo; detail: string }[] =
    view === "started"
      ? [...cards].sort((a, b) => byTime(b, a, "createdAt", 1)).map((c) => ({
          c,
          detail: `${c.completed >= total ? "Finished" : `On session ${c.completed + 1}`} · joined ${fmt(c.createdAt)}`,
        }))
      : view === "progress"
        ? cards
            .filter((c) => c.completed < total)
            .sort((a, b) => byTime(a, b, "movedAt", 1)) // quiet the longest first
            .map((c) => ({ c, detail: `Session ${c.completed + 1} · quiet ${quietDays(c)} ${quietDays(c) === 1 ? "day" : "days"}` }))
        : view === "completed"
          ? cards
              .filter((c) => c.completed >= total)
              .sort((a, b) => byTime(b, a, "movedAt", 1))
              .map((c) => ({ c, detail: `Finished ${fmt(c.movedAt || c.createdAt)}` }))
          : view === "stalled"
            ? stats.stalled.map((c) => ({ c, detail: `Session ${Math.min(c.completed + 1, total)} · ${c.days} days` }))
            : [];
  const VIEW_LIMIT = 200;
  const viewTitle: Record<View, string> = {
    started: "Everyone who started",
    progress: "In progress",
    completed: "Completed Pathway",
    stalled: `Stalled ${days}+ days`,
  };
  const tileHref = (v: View) => `/admin/dashboard?view=${v}&days=${days}${wfQuery}#people`;
  // "By date range": who started, and who completed, between two days (this month until one is picked).
  const rangePresets = presets();
  const shownRange = range ?? { from: rangePresets[0].from, to: rangePresets[0].to };
  const isDone = (c: CardInfo) => c.completed >= total;
  const startedInRange = cards
    .filter((c) => inRange(c.createdAt, shownRange))
    .sort((a, b) => byTime(a, b, "createdAt", 1));
  const completedInRange = cards
    .filter((c) => isDone(c) && inRange(c.movedAt || c.createdAt, shownRange))
    .sort((a, b) => byTime(a, b, "movedAt", 1));
  const startedAndDone = startedInRange.filter(isDone).length;
  const RANGE_LIMIT = 200;
  const keepParams = { days: String(days), wf, admins: showAdmins ? "1" : "", staff: showStaff ? "1" : "", hidden: showHidden ? "1" : "" };
  const rangeHref = (from: string, to: string) =>
    `/admin/dashboard?days=${days}${wf ? `&wf=${wf}` : ""}${showAdmins ? "&admins=1" : ""}${showStaff ? "&staff=1" : ""}${showHidden ? "&hidden=1" : ""}&from=${from}&to=${to}#range`;
  const rangeExport = `/api/admin/export?from=${shownRange.from}&to=${shownRange.to}${wf ? `&wf=${wf}` : ""}${exportQuery ? `&${exportQuery}` : ""}`;
  const campusName = (c: CardInfo) => campusLabel.get(c.workflowId) ?? "workflow";
  const maxWeek = Math.max(1, ...stats.weeks.map((w) => Math.max(w.joined, w.moved)));

  return (
    <>
      <TopBar />
      <main className="page">
        <p><a className="back" href="/admin">&larr; Admin</a></p>
        <div className="card">
          <div className="dash-head">
            <h1>Dashboard</h1>
            <a className="btn btn-dark" href={`/api/admin/export${exportQuery ? `?${exportQuery}` : ""}`}>Download Spreadsheet</a>
          </div>
          <p className="muted">Live from your Pathway workflow in Planning Center. Refreshes every minute.</p>
          <p className="muted">
            {showAdmins ? (
              <>
                Including admins. <a href={toggleHref(false, showStaff, showHidden)}>Hide admins</a>
              </>
            ) : (
              <>
                Admins are hidden{hiddenCount > 0 ? ` (${hiddenCount} left out)` : ""}.{" "}
                <a href={toggleHref(true, showStaff, showHidden)}>Show admins</a>
              </>
            )}
            <br />
            {showStaff ? (
              <>
                Including staff. <a href={toggleHref(showAdmins, false, showHidden)}>Hide staff</a>
              </>
            ) : (
              <>
                Staff are hidden{hiddenStaff > 0 ? ` (${hiddenStaff} left out)` : ""}.{" "}
                <a href={toggleHref(showAdmins, true, showHidden)}>Show staff</a>
              </>
            )}
            <br />
            {showHidden ? (
              <>
                Showing hidden people. <a href={toggleHref(showAdmins, showStaff, false)}>Hide them again</a>
              </>
            ) : (
              <>
                {hiddenPeople > 0
                  ? `People you hid are left out (${hiddenPeople}). `
                  : "Use Hide on a person's row to leave them out. "}
                {hiddenPeople > 0 && <a href={toggleHref(showAdmins, showStaff, true)}>Show hidden</a>}
              </>
            )}
          </p>

          {workflows.length > 1 && (
            <nav className="dash-filter" aria-label="Filter by campus">
              <a href={`/admin/dashboard?days=${days}${adminQuery}`} className={wf === "" ? "is-current" : undefined}>All</a>
              {workflows.map((w) => (
                <a
                  key={w.id}
                  href={`/admin/dashboard?wf=${w.id}&days=${days}${adminQuery}`}
                  className={wf === w.id ? "is-current" : undefined}
                >
                  {w.label}
                </a>
              ))}
            </nav>
          )}

          <div className="dash-tiles">
            <a className={`dash-tile${view === "started" ? " is-open" : ""}`} href={tileHref("started")} aria-current={view === "started" ? "true" : undefined}>
              <strong>{stats.started}</strong><span>Started</span>
            </a>
            <a className={`dash-tile${view === "progress" ? " is-open" : ""}`} href={tileHref("progress")} aria-current={view === "progress" ? "true" : undefined}>
              <strong>{stats.inProgress}</strong><span>In progress</span>
            </a>
            <a className={`dash-tile${view === "completed" ? " is-open" : ""}`} href={tileHref("completed")} aria-current={view === "completed" ? "true" : undefined}>
              <strong>{stats.finishedAll}</strong><span>Completed Pathway</span>
            </a>
            <a className={`dash-tile${view === "stalled" ? " is-open" : ""}`} href={tileHref("stalled")} aria-current={view === "stalled" ? "true" : undefined}>
              <strong>{stats.stalled.length}</strong><span>Stalled {days}+ days</span>
            </a>
          </div>
          <p className="muted dash-tiles-hint">Click a box to see who is in it.</p>

          {view && (
            <section id="people" className="session-section dash-view">
              <div className="dash-view-head">
                <h2>{viewTitle[view]} ({viewRows.length})</h2>
                <a className="link-btn" href={`/admin/dashboard?days=${days}${wfQuery}`}>Close</a>
              </div>
              {viewRows.length === 0 ? (
                <p className="muted">No one here right now.</p>
              ) : (
                <ul className="chapters">
                  {viewRows.slice(0, VIEW_LIMIT).map(({ c, detail: d }) => (
                    <PersonRow back={back} isHidden={hiddenIds.has(c.personId)} key={c.cardId} c={c} detail={d} />
                  ))}
                </ul>
              )}
              {viewRows.length > VIEW_LIMIT && (
                <p className="muted">Showing the first {VIEW_LIMIT}. Download the spreadsheet for everyone.</p>
              )}
            </section>
          )}

          <h2 id="range">By date range</h2>
          <p className="muted">
            Who started and who completed Pathway between two dates
            {wf ? ` at ${campusLabel.get(wf)}` : ""}. Dates are Eastern time and include both days.
          </p>
          <form className="dash-range" method="get" action="/admin/dashboard#range">
            {Object.entries(keepParams).map(([k, v]) => v && <input key={k} type="hidden" name={k} value={v} />)}
            <label>
              From <input type="date" name="from" defaultValue={shownRange.from} required />
            </label>
            <label>
              To <input type="date" name="to" defaultValue={shownRange.to} required />
            </label>
            <button type="submit" className="btn btn-dark">Show</button>
          </form>
          <nav className="dash-filter" aria-label="Quick date ranges">
            {rangePresets.map((p) => (
              <a
                key={p.label}
                href={rangeHref(p.from, p.to)}
                className={p.from === shownRange.from && p.to === shownRange.to ? "is-current" : undefined}
              >
                {p.label}
              </a>
            ))}
          </nav>
          <p className="dash-range-summary">
            <strong>{prettyDay(shownRange.from)}</strong> to <strong>{prettyDay(shownRange.to)}</strong>:{" "}
            <strong>{startedInRange.length}</strong> started, <strong>{completedInRange.length}</strong> completed
            {startedInRange.length > 0 && ` (${startedAndDone} of those who started in this range have finished)`}.{" "}
            <a href={rangeExport}>Download this range</a>
          </p>
          <details className="dash-range-list">
            <summary>Started ({startedInRange.length})</summary>
            {startedInRange.length === 0 ? (
              <p className="muted">No one started in this range.</p>
            ) : (
              <ul className="chapters">
                {startedInRange.slice(0, RANGE_LIMIT).map((c) => (
                  <PersonRow
                    back={back}
                    isHidden={hiddenIds.has(c.personId)}
                    key={c.cardId}
                    c={c}
                    detail={`Joined ${prettyDay(easternDay(c.createdAt))} · ${isDone(c) ? "Finished" : `On session ${c.completed + 1}`} · ${campusName(c)}`}
                  />
                ))}
              </ul>
            )}
          </details>
          <details className="dash-range-list">
            <summary>Completed ({completedInRange.length})</summary>
            {completedInRange.length === 0 ? (
              <p className="muted">No one completed Pathway in this range.</p>
            ) : (
              <ul className="chapters">
                {completedInRange.slice(0, RANGE_LIMIT).map((c) => (
                  <PersonRow
                    back={back}
                    isHidden={hiddenIds.has(c.personId)}
                    key={c.cardId}
                    c={c}
                    detail={`Finished ${prettyDay(easternDay(c.movedAt || c.createdAt))} · joined ${prettyDay(easternDay(c.createdAt))} · ${campusName(c)}`}
                  />
                ))}
              </ul>
            )}
          </details>
          {(startedInRange.length > RANGE_LIMIT || completedInRange.length > RANGE_LIMIT) && (
            <p className="muted">Lists show the first {RANGE_LIMIT}. Download this range for everyone.</p>
          )}

          <h2>Sessions</h2>
          <p className="muted">People who finished each session. Click a session to see who.</p>
          <ul className="dash-sessions">
            {stats.sessions.map((s) => (
              <li key={s.number}>
                <a
                  className={`dash-session${detail === s.number ? " is-open" : ""}`}
                  href={`/admin/dashboard?session=${s.number}&days=${days}${wfQuery}#people`}
                >
                  <span className="dash-session-title">{s.title}</span>
                  <span className="dash-bar" aria-hidden="true">
                    <span style={{ width: `${s.pctOfStarted}%` }} />
                  </span>
                  <span className="dash-session-nums">
                    <strong>{s.finished}</strong> finished · {s.pctOfStarted}% of started
                    {s.pctOfPrevious !== null && s.number > 1 && ` · ${s.pctOfPrevious}% continued`}
                    {s.onNow > 0 && ` · ${s.onNow} on it now`}
                  </span>
                </a>
              </li>
            ))}
          </ul>

          {detail !== null && (
            <section id="people" className="session-section">
              <h2>{titles[detail - 1]}</h2>
              <h3>Finished ({stats.sessions[detail - 1].finished})</h3>
              <ul className="chapters">
                {cards
                  .filter((c) => c.completed >= detail)
                  .slice(0, 100)
                  .map((c) => (
                    <PersonRow back={back} isHidden={hiddenIds.has(c.personId)} key={c.cardId} c={c} detail={`${c.completed} of ${total} done`} />
                  ))}
              </ul>
              <h3>On it now ({stats.sessions[detail - 1].onNow})</h3>
              <ul className="chapters">
                {cards
                  .filter((c) => c.completed === detail - 1)
                  .slice(0, 100)
                  .map((c) => (
                    <PersonRow back={back} isHidden={hiddenIds.has(c.personId)} key={c.cardId} c={c} detail={c.movedAt ? `since ${fmt(c.movedAt)}` : ""} />
                  ))}
              </ul>
            </section>
          )}

          <h2>Activity</h2>
          <p className="muted">
            This week: <strong>{stats.thisWeek.joined}</strong> joined,{" "}
            <strong>{stats.thisWeek.moved}</strong> moved to a new session. The "moved" bars count each
            person's most recent move, so older weeks understate past activity.
          </p>
          <div className="dash-weeks" role="img" aria-label="Weekly joined and moved counts for the last 12 weeks">
            {stats.weeks.map((w) => (
              <div className="dash-week" key={w.label}>
                <div className="dash-week-bars">
                  <span className="bar-joined" style={{ height: `${(w.joined / maxWeek) * 100}%` }} title={`${w.joined} joined`} />
                  <span className="bar-moved" style={{ height: `${(w.moved / maxWeek) * 100}%` }} title={`${w.moved} moved`} />
                </div>
                <span className="dash-week-label">{w.label}</span>
              </div>
            ))}
          </div>
          <p className="dash-legend">
            <span className="swatch swatch-joined" /> Joined <span className="swatch swatch-moved" /> Moved forward
          </p>

          <h2>Stalled</h2>
          <p className="muted">
            People who haven't moved in{" "}
            {STALL_CHOICES.map((d, i) => (
              <span key={d}>
                {i > 0 && " · "}
                {d === days ? (
                  <strong>{d} days</strong>
                ) : (
                  <a href={`/admin/dashboard?days=${d}${detail ? `&session=${detail}` : ""}${wfQuery}`}>{d} days</a>
                )}
              </span>
            ))}
            .
          </p>
          {stats.stalled.length === 0 ? (
            <p className="muted">No one is stalled. 🎉</p>
          ) : (
            <ul className="chapters">
              {stats.stalled.slice(0, 50).map((c) => (
                <PersonRow
                  back={back}
                  isHidden={hiddenIds.has(c.personId)}
                  key={c.cardId}
                  c={c}
                  detail={`Session ${Math.min(c.completed + 1, total)} · ${c.days} days`}
                />
              ))}
            </ul>
          )}
          {stats.stalled.length > 50 && (
            <p className="muted">Showing the 50 longest. Download the spreadsheet for everyone.</p>
          )}

          <h2 id="signin-problems">Sign-in problems, last 7 days ({failures.length})</h2>
          {failures.length === 0 ? (
            <p className="muted">None. Nobody has had trouble signing in this week.</p>
          ) : (
            <>
              <ul className="chapters">
                {[...failureCounts.entries()]
                  .sort((a, b) => b[1] - a[1])
                  .map(([reason, n]) => {
                    const info = FAILURE_LABELS[reason as keyof typeof FAILURE_LABELS];
                    return (
                      <li key={reason} className="chapter">
                        <span className="chapter-title">
                          {info.label}
                          <small className="chapter-hint">{info.hint}</small>
                        </span>
                        <span className="status">{n}</span>
                      </li>
                    );
                  })}
              </ul>
              <h3>Most recent</h3>
              <ul className="chapters">
                {failures.slice(0, 25).map((f, i) => (
                  <li key={f.at + i} className="chapter">
                    <span className="chapter-title">
                      {FAILURE_LABELS[f.reason].label}
                      {f.email && <small className="chapter-hint">{f.email}</small>}
                    </span>
                    <span className="status">
                      {new Date(f.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="muted">Email addresses are shown partly hidden. Times are Eastern. The log keeps the last 30 days.</p>
            </>
          )}

          <h2 id="duplicates">Possible duplicates ({multiCard.length + sameName.length})</h2>
          {multiCard.length + sameName.length === 0 ? (
            <p className="muted">None found.</p>
          ) : (
            <>
              <p className="muted">
                Progress only moves one card, so a duplicate can look stuck while the person is further along.
                Check these in Planning Center and remove or merge the extra one.
              </p>
              <ul className="chapters">
                {multiCard.slice(0, 50).map((list) => (
                  <li key={`p${list[0].personId}`} className="chapter">
                    <PersonAvatar name={list[0].name} src={list[0].avatar} />
                    <span className="chapter-title">
                      {list[0].name}
                      <small className="chapter-hint">{list.length} cards: {list.map(where).join(", ")}</small>
                    </span>
                    <a className="link-btn" href={pcoProfile(list[0].personId)} target="_blank" rel="noopener noreferrer">Open in Planning Center</a>
                  </li>
                ))}
                {sameName.slice(0, 50).map((list) => (
                  <li key={`n${list[0].personId}`} className="chapter">
                    <PersonAvatar name={list[0].name} src={list[0].avatar} />
                    <span className="chapter-title">
                      {list[0].name}
                      <small className="chapter-hint">
                        {list.length} profiles with this name: {list.map(where).join(", ")}. Could be two people, or one person twice.
                      </small>
                    </span>
                    <span className="status">
                      {list.map((c, i) => (
                        <a key={c.personId} href={pcoProfile(c.personId)} target="_blank" rel="noopener noreferrer">
                          {i > 0 ? " · " : ""}Profile {i + 1}
                        </a>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}

          <h2 id="session-problems">Session problems, last 7 days ({sessionProblems.length})</h2>
          {sessionProblems.length === 0 ? (
            <p className="muted">None. Every finished video was saved this week.</p>
          ) : (
            <>
              <p className="muted">
                Videos someone reached the end of that didn't count. &quot;Not enough watch time&quot; usually means they
                skipped ahead, or watched part on another device.
              </p>
              <ul className="chapters">
                {sessionProblems.slice(0, 25).map((p, i) => (
                  <li key={p.at + i} className="chapter">
                    <span className="chapter-title">
                      {p.name || `Person ${p.personId}`}
                      <small className="chapter-hint">
                        Session {p.session} ·{" "}
                        {p.reason === "not_watched"
                          ? `not enough watch time (${mins(p.watched)} of ${mins(p.required)} needed)`
                          : "couldn't save to Planning Center"}
                      </small>
                    </span>
                    <span className="status">
                      {new Date(p.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </main>
    </>
  );
}
