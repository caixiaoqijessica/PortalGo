"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CalendarDays, Navigation, TriangleAlert, X } from "lucide-react";
import { trackEvent } from "@/lib/analytics";
import {
  MAX_PLAN_DAYS,
  MAX_PLAN_PLACES,
  PACES,
  buildDayRouteUrl,
  dateOfDay,
  leftOutReason,
  planDays,
  scheduleDay,
  suggestDays,
  weekdayOf,
  type LeftOutReason,
  type Pace,
  type PlanOptions,
  type PlannedDay,
  type PlannedStop,
} from "@/lib/day-planner";
import type { DayNote } from "@/lib/plan-notes";
import { loadPlan, savePlan, type SavedPlan } from "@/lib/plan-store";
import { formatDuration, formatTime, formatTimeRange } from "@/lib/time-estimate";
import type { Place } from "@/lib/types";

const LEFT_OUT: Record<LeftOutReason, string> = {
  shut: "This place is closed for good or for now",
  closed_on_dates: "Closed on your dates",
  no_room: "Not in the plan",
};

const DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function issueText(stop: PlannedStop): string | null {
  if (stop.issue === "closed") return "Closed on this day";
  if (stop.issue === "closed_by_then") return "Closed at this time";
  if (stop.issue === "closes_early") return `Closes at ${formatTime(stop.endMinutes)}, so a shorter visit`;
  return null;
}

/** Tomorrow, on the visitor's own calendar. */
function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

/** "Plan my days": turns the selected places into a day-by-day plan that can be adjusted. */
export function DayPlanner({
  listId,
  destination,
  places,
  selected,
  isDemo,
}: {
  listId: string;
  destination: string;
  places: Place[];
  selected: Place[];
  isDemo: boolean;
}) {
  const byId = useMemo(() => new Map(places.map((p) => [p.id, p])), [places]);
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<SavedPlan | null>(null);
  const [pace, setPace] = useState<Pace>("normal");
  /** Null follows the suggestion for the pace and the selected places. */
  const [days, setDays] = useState<number | null>(null);
  const [startDate, setStartDate] = useState("");
  const [writing, setWriting] = useState(false);
  const notesRequest = useRef<AbortController | null>(null);

  // A shared list is first rendered on the server, which has neither the saved plan nor the visitor's
  // date, so both are read after mounting.
  useEffect(() => {
    const saved = loadPlan(listId, new Set(byId.keys()));
    /* eslint-disable react-hooks/set-state-in-effect */
    setStartDate(saved ? (saved.options.startDate ?? "") : tomorrow());
    if (saved) {
      setPlan(saved);
      setOpen(true);
      setPace(saved.options.pace);
      setDays(saved.options.days);
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    return () => notesRequest.current?.abort();
  }, [listId, byId]);

  const update = (next: SavedPlan | null) => {
    setPlan(next);
    savePlan(listId, next);
  };

  const suggested = useMemo(() => suggestDays(selected, pace), [selected, pace]);
  const dayCount = days ?? suggested;

  /** Fills in the AI's day names when they arrive. The plan is already on screen by then. */
  const writeNotes = async (made: SavedPlan) => {
    notesRequest.current?.abort();
    const controller = new AbortController();
    notesRequest.current = controller;
    setWriting(true);
    try {
      const response = await fetch("/api/plan-notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itineraryId: listId, days: made.days }),
        signal: controller.signal,
      });
      if (!response.ok) return;
      const { days: notes } = (await response.json()) as { days: (DayNote | null)[] };
      if (!controller.signal.aborted) update({ ...made, notes });
    } catch {
      // No names or tips: the plan is complete without them.
    } finally {
      if (notesRequest.current === controller) setWriting(false);
    }
  };

  const makePlan = () => {
    const options: PlanOptions = { days: dayCount, pace, startDate: startDate || null };
    const planned = planDays(selected, options);
    const made: SavedPlan = { options, days: planned, notes: planned.map(() => null) };
    update(made);
    trackEvent("plan_created", {
      days: options.days,
      pace,
      places_count: selected.length,
      planned_count: planned.flat().length,
      is_demo: isDemo,
    });
    if (!isDemo && planned.some((day) => day.length)) void writeNotes(made);
  };

  /** A changed day loses its name and tip, which may no longer be true. */
  const edit = (nextDays: string[][], action: string) => {
    if (!plan) return;
    notesRequest.current?.abort();
    setWriting(false);
    update({
      ...plan,
      days: nextDays,
      notes: plan.notes.map((note, i) => (nextDays[i].join() === plan.days[i].join() ? note : null)),
    });
    trackEvent("plan_edited", { action });
  };

  const moveWithin = (day: number, index: number, by: 1 | -1) => {
    if (!plan) return;
    const ids = [...plan.days[day]];
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    edit(plan.days.map((d, i) => (i === day ? ids : d)), "reorder");
  };

  /** `day` null takes the place out of the plan. */
  const moveToDay = (placeId: string, day: number | null) => {
    if (!plan) return;
    const without = plan.days.map((d) => d.filter((id) => id !== placeId));
    edit(without.map((d, i) => (i === day ? [...d, placeId] : d)), day === null ? "remove" : "move_day");
  };

  const schedule = useMemo<PlannedDay[]>(
    () =>
      (plan?.days ?? []).map((ids, i) =>
        scheduleDay(ids.map((id) => byId.get(id)!), weekdayOf(plan!.options.startDate, i), plan!.options.pace)
      ),
    [plan, byId]
  );
  const planned = new Set(plan?.days.flat());
  const leftOut = plan ? selected.filter((p) => !planned.has(p.id)) : [];

  const dayName = (index: number) => {
    const date = dateOfDay(plan?.options.startDate ?? null, index);
    return date ? `Day ${index + 1} · ${DAY_FORMAT.format(date)}` : `Day ${index + 1}`;
  };

  if (!open) {
    return (
      <section className="glass-card-strong rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-violet-950 flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-violet-500" aria-hidden />
            Turn this list into a trip plan
          </h2>
          <p className="text-sm text-violet-600">Nearby places on the same day, open when you get there.</p>
        </div>
        <button type="button" onClick={() => setOpen(true)} className="btn-primary rounded-full px-6 py-3 shrink-0">
          Plan my days
        </button>
      </section>
    );
  }

  const inputClass =
    "h-11 rounded-xl border border-violet-200 bg-white px-3 text-violet-950 outline-none focus:ring-2 focus:ring-violet-400";

  return (
    <section className="glass-card-strong rounded-2xl p-5 md:p-6 space-y-5" aria-labelledby="plan-heading">
      <div className="flex items-start justify-between gap-3">
        <h2 id="plan-heading" className="text-lg font-bold text-violet-950 flex items-center gap-2">
          <CalendarDays className="h-5 w-5 text-violet-500" aria-hidden />
          Plan my days
        </h2>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="p-2 -m-2 text-violet-500 hover:text-violet-800"
          aria-label="Hide the plan"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1 text-sm font-semibold text-violet-700">
          Days
          <select value={dayCount} onChange={(e) => setDays(Number(e.target.value))} className={inputClass}>
            {Array.from({ length: MAX_PLAN_DAYS }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? "day" : "days"}
                {n === suggested ? " (suggested)" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-violet-700">
          First day
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-violet-700">
          Pace
          <select value={pace} onChange={(e) => setPace(e.target.value as Pace)} className={inputClass}>
            {(Object.keys(PACES) as Pace[]).map((key) => (
              <option key={key} value={key}>
                {PACES[key].label} (about {PACES[key].activeMinutes / 60} h a day)
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={makePlan}
          disabled={!selected.length}
          className="btn-primary rounded-full px-6 h-11"
        >
          {plan ? "Plan again" : `Plan ${selected.length} ${selected.length === 1 ? "place" : "places"}`}
        </button>
      </div>
      {!startDate && (
        <p className="text-sm text-violet-600">Without a date, the plan can&apos;t avoid the days a place is closed.</p>
      )}
      {selected.length > MAX_PLAN_PLACES && (
        <p className="text-sm text-amber-800">Only the first {MAX_PLAN_PLACES} selected places can be planned.</p>
      )}

      {plan && (
        <>
          <p className="sr-only" role="status">
            {writing ? "Plan ready. Writing day names." : "Plan ready."}
          </p>
          <ol className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {schedule.map((day, d) => {
              const note = plan.notes[d];
              const route = buildDayRouteUrl(day.stops.map((s) => s.place), destination);
              return (
                <li key={d} className="rounded-2xl bg-white/70 border border-violet-100 p-4 space-y-3 min-w-0">
                  <div>
                    <p className="text-xs font-semibold text-violet-500">{dayName(d)}</p>
                    <h3 className="font-bold text-violet-950 text-lg break-words">
                      {note?.title ??
                        (writing && day.stops.length ? (
                          <span className="text-violet-400 animate-pulse">Naming this day…</span>
                        ) : (
                          `${day.stops.length || "No"} ${day.stops.length === 1 ? "stop" : "stops"}`
                        ))}
                    </h3>
                    {day.stops.length > 0 && (
                      <p className="text-sm text-violet-600">
                        {formatDuration(day.visitMinutes)} at places
                        {day.travelMinutes > 0 && `, about ${formatDuration(day.travelMinutes)} getting around`}
                      </p>
                    )}
                    {day.tooFull && (
                      <p className="mt-1 flex items-center gap-1.5 text-sm font-medium text-amber-800">
                        <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
                        This day is too full. Move a place to another day.
                      </p>
                    )}
                  </div>

                  {day.stops.length ? (
                    <ol className="space-y-2">
                      {day.stops.map((stop, i) => {
                        const { place } = stop;
                        const issue = issueText(stop);
                        return (
                          <li key={place.id}>
                            {i > 0 && (
                              <p className="pl-3 pb-2 text-xs text-violet-500">
                                About {stop.travelMinutes < 60 ? `${stop.travelMinutes} min` : formatDuration(stop.travelMinutes)} to get there
                                {stop.lunchMinutes > 0 && ` · ${formatDuration(stop.lunchMinutes)} for lunch`}
                                {stop.freeMinutes >= 15 && ` · ${formatDuration(stop.freeMinutes)} free`}
                              </p>
                            )}
                            <div className="rounded-xl bg-violet-50/80 p-3">
                              <p className="text-xs font-semibold text-violet-600">
                                {stop.issue === "closed" || stop.issue === "closed_by_then"
                                  ? "No time that works"
                                  : formatTimeRange(stop.startMinutes, stop.endMinutes)}
                              </p>
                              <p className="font-semibold text-violet-950 break-words">{place.name}</p>
                              {issue && <p className="text-sm font-medium text-amber-800">{issue}</p>}
                              <div className="mt-1 flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => moveWithin(d, i, -1)}
                                  disabled={i === 0}
                                  aria-label={`Move ${place.name} earlier`}
                                  className="h-9 w-9 grid place-items-center rounded-lg text-violet-600 hover:bg-white disabled:opacity-30"
                                >
                                  <ArrowUp className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveWithin(d, i, 1)}
                                  disabled={i === day.stops.length - 1}
                                  aria-label={`Move ${place.name} later`}
                                  className="h-9 w-9 grid place-items-center rounded-lg text-violet-600 hover:bg-white disabled:opacity-30"
                                >
                                  <ArrowDown className="h-4 w-4" />
                                </button>
                                <select
                                  value={d}
                                  onChange={(e) => moveToDay(place.id, e.target.value === "" ? null : Number(e.target.value))}
                                  aria-label={`Day for ${place.name}`}
                                  className="ml-auto h-9 rounded-lg border border-violet-200 bg-white px-2 text-sm text-violet-800"
                                >
                                  {plan.days.map((_, n) => (
                                    <option key={n} value={n}>
                                      Day {n + 1}
                                    </option>
                                  ))}
                                  <option value="">Take out</option>
                                </select>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  ) : (
                    <p className="text-sm text-violet-600">A free day. Move a place here if you like.</p>
                  )}

                  {note?.note && <p className="text-sm text-violet-800">Tip: {note.note}</p>}
                  {route && (
                    <a
                      href={route}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => trackEvent("plan_route_opened", { stops: day.stops.length })}
                      className="inline-flex items-center gap-1.5 text-sm font-semibold text-violet-700 hover:text-violet-900"
                    >
                      <Navigation className="h-4 w-4" aria-hidden />
                      Open route in Google Maps
                    </a>
                  )}
                </li>
              );
            })}
          </ol>

          {leftOut.length > 0 && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-3">
              <h3 className="font-bold text-amber-950">
                Left out: {leftOut.length} {leftOut.length === 1 ? "place" : "places"}
              </h3>
              <p className="text-sm text-amber-900">Add them to a day here, or choose more days and plan again.</p>
              <ul className="space-y-2">
                {leftOut.map((place) => (
                  <li key={place.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 text-sm text-amber-950">
                      <span className="font-semibold">{place.name}</span>
                      {" · "}
                      {LEFT_OUT[leftOutReason(place, plan.options)]}
                    </span>
                    <select
                      value=""
                      onChange={(e) => moveToDay(place.id, Number(e.target.value))}
                      aria-label={`Add ${place.name} to a day`}
                      className="h-9 rounded-lg border border-amber-300 bg-white px-2 text-sm text-amber-950"
                    >
                      <option value="" disabled>
                        Add to…
                      </option>
                      {plan.days.map((_, n) => (
                        <option key={n} value={n}>
                          Day {n + 1}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs text-violet-600">
            Times are estimates: getting around is worked out from distance, not live traffic. Check opening hours and
            bookings before you go. This plan is kept in this browser only.
          </p>
        </>
      )}
    </section>
  );
}
