"use client";

import { motion } from "framer-motion";
import { ClipboardPaste, MapPin, Route } from "lucide-react";

const STEPS = [
  {
    icon: ClipboardPaste,
    title: "Paste a travel video",
    description: "Drop in a TikTok, Reel, or Short that sparks your wanderlust.",
    color: "from-sky-400 to-cyan-400",
  },
  {
    icon: MapPin,
    title: "AI finds the places",
    description: "We scan the video and pull out every spot worth visiting.",
    color: "from-violet-400 to-purple-400",
  },
  {
    icon: Route,
    title: "Get a Google Maps-ready itinerary",
    description: "Edit your route, then open it in Maps or share with friends.",
    color: "from-pink-400 to-rose-400",
  },
];

export function HowItWorks() {
  return (
    <section className="px-4 py-16 md:py-24 max-w-5xl mx-auto">
      <div className="text-center mb-12">
        <h2 className="text-2xl md:text-3xl font-bold text-violet-950">
          How it works
        </h2>
        <p className="mt-2 text-violet-600/80">
          Three steps from scroll to stroll
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {STEPS.map((step, i) => (
          <motion.div
            key={step.title}
            initial={{ opacity: 0, y: 24 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.15 }}
            className="glass-card rounded-2xl p-6 text-center"
          >
            <div
              className={`mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br ${step.color} shadow-lg`}
            >
              <step.icon className="h-7 w-7 text-white" />
            </div>
            <span className="text-xs font-bold uppercase tracking-wider text-violet-400">
              Step {i + 1}
            </span>
            <h3 className="mt-2 font-bold text-lg text-violet-950">{step.title}</h3>
            <p className="mt-2 text-sm text-violet-600/80 leading-relaxed">
              {step.description}
            </p>
          </motion.div>
        ))}
      </div>
    </section>
  );
}
