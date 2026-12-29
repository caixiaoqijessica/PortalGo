"use client";

import { Link2 } from "lucide-react";

type URLInputProps = {
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  placeholder?: string;
  /** Selects the whole link on focus, so pasting replaces it. */
  selectOnFocus?: boolean;
};

export function URLInput({
  value,
  onChange,
  error,
  placeholder = "Paste a TikTok, Instagram Reel, or YouTube Shorts link…",
  selectOnFocus = false,
}: URLInputProps) {
  return (
    <div className="w-full">
      <div
        className={`glass-card-strong flex items-center gap-3 rounded-2xl px-4 py-3 md:px-5 md:py-4 transition-shadow ${
          error ? "ring-2 ring-rose-300" : "focus-within:ring-2 focus-within:ring-violet-300"
        }`}
      >
        <Link2 className="h-5 w-5 shrink-0 text-violet-400" />
        <input
          type="url"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={selectOnFocus ? (e) => e.currentTarget.select() : undefined}
          placeholder={placeholder}
          className="w-full bg-transparent text-base md:text-lg text-violet-950 placeholder:text-violet-400/70 outline-none"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "url-error" : undefined}
        />
      </div>
      {error && (
        <p id="url-error" className="mt-2 text-sm text-rose-600 px-1">
          {error}
        </p>
      )}
    </div>
  );
}
