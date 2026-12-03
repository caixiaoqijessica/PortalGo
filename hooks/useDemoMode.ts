"use client";

import { useEffect, useState } from "react";

let cached: boolean | null = null;

/**
 * Is this server running in demo mode? Asked of the server (`/api/demo/status`) rather than baked
 * into the build, so one build serves both the real app and the demo. Defaults to false until the
 * answer arrives, so a real deployment never flashes demo UI.
 */
export function useDemoMode(): boolean {
  const [demo, setDemo] = useState<boolean>(cached ?? false);

  useEffect(() => {
    if (cached !== null) return;
    let cancelled = false;
    fetch("/api/demo/status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { demo?: boolean } | null) => {
        cached = Boolean(data?.demo);
        if (!cancelled) setDemo(cached);
      })
      .catch(() => {
        cached = false;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return demo;
}
