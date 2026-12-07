import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getAddedAdmins, isAdmin, ownerIds } from "@/lib/admin";
import { getStaff } from "@/lib/staff";
import { getHidden } from "@/lib/hidden";
import { rateLimit, tooMany } from "@/lib/security";
import { getWorkflowSnapshot } from "@/lib/pcoWorkflow";
import { easternDay, inRange, parseRange } from "@/lib/dateRange";

export const dynamic = "force-dynamic";

// Stops spreadsheet apps from running a cell that starts with = + - @ as a formula.
function cell(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const day = (iso: string) => (iso ? iso.slice(0, 10) : "");

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!(await isAdmin(session))) return NextResponse.json({ error: "Not allowed" }, { status: 403 });

  if (!rateLimit(`admin-export:${session!.personId}`, 6, 60_000)) return tooMany();

  try {
    const { total, cards, workflows } = await getWorkflowSnapshot();
    const campusOf = new Map(workflows.map((w) => [w.id, w.label]));
    // Same rule as the dashboard: admins' own cards are left out unless ?admins=1.
    const includeAdmins = req.nextUrl.searchParams.get("admins") === "1";
    const adminIds = new Set([...ownerIds(), ...(await getAddedAdmins()).map((a) => a.id)]);
    const includeStaff = req.nextUrl.searchParams.get("staff") === "1";
    const staffIds = new Set((await getStaff()).map((s) => s.id));
    const includeHidden = req.nextUrl.searchParams.get("hidden") === "1";
    const hiddenIds = new Set((await getHidden({ fresh: true }).catch(() => getHidden())).map((h) => h.id));
    // Optional date range (?from=&to=): only people who started or completed in it.
    const q = req.nextUrl.searchParams;
    const range = parseRange(q.get("from") ?? undefined, q.get("to") ?? undefined);
    const wf = workflows.some((w) => w.id === q.get("wf")) ? q.get("wf") : null;
    const done = (c: (typeof cards)[number]) => c.completed >= total;
    const finishedOn = (c: (typeof cards)[number]) => (done(c) ? c.movedAt || c.createdAt : "");
    const people = cards.filter(
      (c) =>
        (!wf || c.workflowId === wf) &&
        (!range || inRange(c.createdAt, range) || (done(c) && inRange(finishedOn(c), range))),
    ).filter(
      (c) =>
        !(
          (!includeAdmins && adminIds.has(c.personId)) ||
          (!includeStaff && staffIds.has(c.personId)) ||
          (!includeHidden && hiddenIds.has(c.personId))
        ),
    );
    const rows = [["Name", "Person ID", "Campus workflow", "Sessions finished", "Status", "Joined", "Last moved", "Completed on"]];
    if (range) rows[0].push("Started in range", "Completed in range");
    for (const c of people) {
      rows.push([
        c.name,
        c.personId,
        campusOf.get(c.workflowId) ?? "",
        `${c.completed} of ${total}`,
        c.completed >= total ? "Completed" : "In progress",
        day(c.createdAt),
        day(c.movedAt),
        easternDay(finishedOn(c)),
      ]);
      if (range) {
        rows[rows.length - 1].push(
          inRange(c.createdAt, range) ? "Yes" : "No",
          done(c) && inRange(finishedOn(c), range) ? "Yes" : "No",
        );
      }
    }
    const csv = rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${range ? `pathway-${range.from}-to-${range.to}` : `pathway-progress-${new Date().toISOString().slice(0, 10)}`}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("Export failed:", err);
    return NextResponse.json({ error: "Export failed" }, { status: 500 });
  }
}
