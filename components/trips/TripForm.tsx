"use client";

import { useState, type FormEvent } from "react";
import { checkTripFields, DESTINATION_MAX, MAX_TRIP_DAYS, TRIP_NAME_MAX } from "@/lib/trips/rules";
import type { TripFields } from "@/lib/trips/types";

const INPUT =
  "mt-1 w-full rounded-xl border-2 border-violet-200 bg-white px-3 py-2 text-base font-normal text-violet-950 outline-none focus:border-violet-400";

/** A trip's name, destination and dates, for starting one and for changing it. */
export function TripForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: Pick<TripFields, "name" | "destination" | "startDate" | "dayCount">;
  submitLabel: string;
  /** Save the fields. Resolves to a message to show, or null when it worked. */
  onSubmit: (fields: Partial<TripFields>) => Promise<string | null>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [destination, setDestination] = useState(initial?.destination ?? "");
  const [startDate, setStartDate] = useState(initial?.startDate ?? "");
  const [days, setDays] = useState(initial?.dayCount ? String(initial.dayCount) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const fields = { name, destination, startDate, dayCount: days.trim() ? Number(days) : null };
    // The server checks again; this answers without a round trip.
    const checked = checkTripFields(fields, { partial: true });
    if (!checked.ok) return setError(checked.message);
    setBusy(true);
    setError(null);
    const problem = await onSubmit(checked.value);
    setBusy(false);
    setError(problem);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" noValidate>
      <label className="block text-sm font-semibold text-violet-900">
        Trip name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={TRIP_NAME_MAX} placeholder="Tokyo with friends" className={INPUT} />
      </label>
      <label className="block text-sm font-semibold text-violet-900">
        Where <span className="font-normal text-violet-600">(optional)</span>
        <input value={destination} onChange={(e) => setDestination(e.target.value)} maxLength={DESTINATION_MAX} placeholder="Tokyo, Japan" className={INPUT} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-semibold text-violet-900">
          First day <span className="font-normal text-violet-600">(optional)</span>
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={INPUT} />
        </label>
        <label className="block text-sm font-semibold text-violet-900">
          How many days <span className="font-normal text-violet-600">(optional)</span>
          <input type="number" inputMode="numeric" min={1} max={MAX_TRIP_DAYS} value={days} onChange={(e) => setDays(e.target.value)} className={INPUT} />
        </label>
      </div>
      {error && <p className="text-sm font-medium text-rose-600" role="alert">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className="btn-primary rounded-full px-6 py-2.5">
          {busy ? "Saving…" : submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="btn-secondary rounded-full px-5 py-2.5 text-sm">
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
