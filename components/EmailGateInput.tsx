"use client";

import { Mail } from "lucide-react";

type EmailGateInputProps = {
  value: string;
  onChange: (value: string) => void;
  error: string | null;
};

export function EmailGateInput({
  value,
  onChange,
  error,
}: EmailGateInputProps) {
  return (
    <div className="text-left space-y-2">
      <label htmlFor="email-gate" className="sr-only">
        Email address
      </label>
      <div className="relative">
        <Mail className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-violet-400 pointer-events-none" />
        <input
          id="email-gate"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`w-full rounded-2xl border-2 bg-white/80 backdrop-blur-sm pl-12 pr-4 py-3.5 text-violet-950 placeholder:text-violet-400/70 outline-none transition-colors ${
            error
              ? "border-rose-300 focus:border-rose-400"
              : "border-violet-100 focus:border-violet-400"
          }`}
        />
      </div>
      <p className="text-sm text-violet-600/90 px-1">
        100% free — we just need your email to get started.
      </p>
      {error && (
        <p className="text-sm text-rose-600 font-medium px-1" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export const EMAIL_STORAGE_KEY = "portalgo_email";
