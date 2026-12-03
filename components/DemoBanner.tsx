"use client";

import { useDemoMode } from "@/hooks/useDemoMode";

/**
 * Shown on every page while the server runs in demo mode. Demo data is synthetic, and it must never
 * be mistaken for real users or real numbers, least of all by someone watching a screen-share.
 */
export function DemoBanner() {
  const demo = useDemoMode();
  if (!demo) return null;

  return (
    <div
      role="status"
      className="relative z-20 bg-violet-900 px-4 py-1.5 text-center text-xs font-semibold text-white"
    >
      Demo mode: every number, user and video here is synthetic, and nothing leaves this computer. It resets
      when the server restarts.
    </div>
  );
}
