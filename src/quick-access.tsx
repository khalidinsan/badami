import React from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "framer-motion";
import { QuickAccessPage } from "@/components/quick-access/QuickAccessPage";
import { initTheme } from "@/lib/theme";
import "./index.css";

// A page of its own instead of a route: it opens at once, and the stores of the
// app, which load every item, never run next to it.
document.addEventListener("contextmenu", (e) => e.preventDefault());
initTheme();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      <QuickAccessPage />
    </MotionConfig>
  </React.StrictMode>,
);
