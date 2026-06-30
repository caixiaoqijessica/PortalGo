"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Copy, FileSearch } from "lucide-react";
import type { ExtractionDebug } from "@/lib/types";

type ExtractionDebugPanelProps = {
  debug: ExtractionDebug;
};

async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
}

export function ExtractionDebugPanel({ debug }: ExtractionDebugPanelProps) {
  const [open, setOpen] = useState(true);
  const hasTranscript = Boolean(debug.transcript?.trim());

  return (
    <div className="glass-card-strong rounded-2xl border border-violet-200/60 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-3 px-5 py-4 text-left hover:bg-white/40 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <FileSearch className="h-5 w-5 text-violet-500 shrink-0" />
          <div className="min-w-0">
            <p className="font-bold text-violet-950">
              Extraction fact-check
            </p>
            <p className="text-xs text-violet-600 truncate">
              What we read from the video before AI extraction
            </p>
          </div>
        </div>
        {open ? (
          <ChevronUp className="h-5 w-5 text-violet-400 shrink-0" />
        ) : (
          <ChevronDown className="h-5 w-5 text-violet-400 shrink-0" />
        )}
      </button>

      {open && (
        <div className="px-5 pb-5 space-y-4 border-t border-violet-100/80 pt-4">
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-full bg-violet-100 text-violet-700 px-2 py-0.5 font-medium">
              Platform: {debug.platform}
            </span>
            {debug.hasOnScreenText && (
              <span className="rounded-full bg-fuchsia-100 text-fuchsia-800 px-2 py-0.5 font-semibold">
                On-screen text (vision)
              </span>
            )}
            <span className="rounded-full bg-violet-50 text-violet-600 px-2 py-0.5">
              {debug.capturedAt}
            </span>
          </div>

          <DebugBlock
            title="Caption / description"
            emptyHint="No caption was found — extraction relies on on-screen text when available."
            text={debug.caption}
          />

          {hasTranscript && (
            <DebugBlock
              title="Audio → text (transcript)"
              emptyHint="Historical transcript from a prior extraction run."
              text={debug.transcript}
            />
          )}

          <DebugBlock
            title="On-screen text (vision)"
            emptyHint="No on-screen text detected — runs when the caption lacks place names on TikTok/Instagram."
            text={debug.onScreenText}
          />

          <DebugBlock
            title="Combined source (sent to AI)"
            emptyHint="Empty — extraction cannot work without caption or on-screen text."
            text={debug.sourceText}
            monospace
          />
        </div>
      )}
    </div>
  );
}

function DebugBlock({
  title,
  text,
  emptyHint,
  badge,
  monospace,
}: {
  title: string;
  text?: string;
  emptyHint: string;
  badge?: ReactNode;
  monospace?: boolean;
}) {
  const hasText = Boolean(text?.trim());

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-bold text-violet-900">{title}</h3>
          {badge}
        </div>
        {hasText && (
          <button
            type="button"
            onClick={() => copyText(text!)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-violet-600 hover:text-violet-800"
          >
            <Copy className="h-3.5 w-3.5" />
            Copy
          </button>
        )}
      </div>
      {hasText ? (
        <pre
          className={`text-xs leading-relaxed rounded-xl bg-violet-50/80 border border-violet-100 p-3 max-h-48 overflow-y-auto whitespace-pre-wrap ${
            monospace ? "font-mono" : "text-violet-800"
          }`}
        >
          {text}
        </pre>
      ) : (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3">
          {emptyHint}
        </p>
      )}
    </div>
  );
}
