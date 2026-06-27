"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { CheckCircle2 } from "lucide-react";

type ToastProps = {
  message: string;
  visible: boolean;
  onHide: () => void;
};

export function Toast({ message, visible, onHide }: ToastProps) {
  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0, y: 20, scale: 0.95 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.95 }}
          onAnimationComplete={() => {
            setTimeout(onHide, 2500);
          }}
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full glass-card-strong px-5 py-3 text-sm font-medium text-violet-900 shadow-lg"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          {message}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function useToast() {
  const [message, setMessage] = useState("");
  const [visible, setVisible] = useState(false);

  const show = (msg: string) => {
    setMessage(msg);
    setVisible(true);
  };

  const hide = () => setVisible(false);

  return { message, visible, show, hide };
}
