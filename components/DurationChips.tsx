"use client";

export const DURATION_PRESETS = [
  { label: "30 min", minutes: 30 },
  { label: "1 hr", minutes: 60 },
  { label: "1.5 hr", minutes: 90 },
  { label: "2 hr", minutes: 120 },
] as const;

type DurationChipsProps = {
  value: number;
  onChange: (minutes: number) => void;
  showCustom?: boolean;
};

export function DurationChips({
  value,
  onChange,
  showCustom = true,
}: DurationChipsProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {DURATION_PRESETS.map((preset) => (
        <button
          key={preset.minutes}
          type="button"
          onClick={() => onChange(preset.minutes)}
          className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
            value === preset.minutes
              ? "bg-violet-500 text-white"
              : "bg-violet-100 text-violet-700 hover:bg-violet-200"
          }`}
        >
          {preset.label}
        </button>
      ))}
      {showCustom && (
        <input
          type="number"
          min={5}
          max={480}
          step={5}
          value={value}
          onChange={(e) => onChange(Number(e.target.value) || 30)}
          className="w-16 rounded-lg px-2 py-1 text-xs text-center glass-card outline-none focus:ring-2 focus:ring-violet-300"
          aria-label="Custom duration in minutes"
        />
      )}
    </div>
  );
}
