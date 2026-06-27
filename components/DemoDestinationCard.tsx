"use client";

import { motion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import type { CityKey } from "@/lib/types";

type DemoDestinationCardProps = {
  name: string;
  tagline: string;
  gradient: string;
  emoji: string;
  city: CityKey;
  onSelect: (city: CityKey) => void;
  index: number;
};

export function DemoDestinationCard({
  name,
  tagline,
  gradient,
  emoji,
  city,
  onSelect,
  index,
}: DemoDestinationCardProps) {
  return (
    <motion.button
      type="button"
      initial={{ opacity: 0, y: 20 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true }}
      transition={{ delay: index * 0.1 }}
      whileHover={{ y: -4, scale: 1.02 }}
      whileTap={{ scale: 0.98 }}
      onClick={() => onSelect(city)}
      className={`glass-card rounded-2xl overflow-hidden text-left w-full group transition-shadow hover:shadow-xl`}
    >
      <div className={`h-28 bg-gradient-to-br ${gradient} flex items-center justify-center text-5xl`}>
        {emoji}
      </div>
      <div className="p-4">
        <h3 className="font-bold text-lg text-violet-950">{name}</h3>
        <p className="text-sm text-violet-600/80 mt-1">{tagline}</p>
        <span className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-violet-600 group-hover:text-violet-800 transition-colors">
          Explore
          <ArrowRight className="h-4 w-4 group-hover:translate-x-0.5 transition-transform" />
        </span>
      </div>
    </motion.button>
  );
}
