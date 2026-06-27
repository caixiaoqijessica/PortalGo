"use client";

import { motion } from "framer-motion";
import { Compass, Globe, MapPin, Plane } from "lucide-react";

const icons = [
  { Icon: Globe, className: "top-[12%] left-[8%] text-sky-400/60", delay: 0 },
  { Icon: Plane, className: "top-[20%] right-[10%] text-violet-400/50", delay: 0.5 },
  { Icon: MapPin, className: "bottom-[30%] left-[12%] text-rose-400/50", delay: 1 },
  { Icon: Compass, className: "bottom-[18%] right-[15%] text-emerald-400/50", delay: 1.5 },
];

export function FloatingDecor() {
  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden -z-10" aria-hidden>
      {icons.map(({ Icon, className, delay }, i) => (
        <motion.div
          key={i}
          className={`absolute ${className}`}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: [0, -12, 0] }}
          transition={{
            opacity: { duration: 0.8, delay },
            y: { duration: 4 + i, repeat: Infinity, ease: "easeInOut", delay },
          }}
        >
          <Icon className="h-8 w-8 md:h-10 md:w-10" strokeWidth={1.5} />
        </motion.div>
      ))}

      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 h-64 w-64 md:h-96 md:w-96 rounded-full bg-gradient-to-br from-violet-200/30 via-sky-200/20 to-pink-200/30 blur-3xl animate-pulse-glow" />
    </div>
  );
}
