import { useEffect, useRef, useState, useCallback } from "react";
import { Sidebar } from "./Sidebar";
import { AiWidget } from "@/components/ai/AiWidget";
import { AppTabBar } from "./AppTabBar";
import { useFocusTimer } from "./useFocusTimer";

interface MainLayoutProps {
  children: React.ReactNode;
  /** Opens the command palette */
  onSearch: () => void;
}

const AUTO_COLLAPSE_WIDTH = 820;

export function MainLayout({ children, onSearch }: MainLayoutProps) {
  const [collapsed, setCollapsed] = useState(false);
  // tracks whether the current collapsed state was triggered by auto-collapse (not user)
  const autoCollapsedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  useFocusTimer();

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (width < AUTO_COLLAPSE_WIDTH) {
        // Only auto-collapse if not already collapsed by user
        setCollapsed((prev) => {
          if (!prev) autoCollapsedRef.current = true;
          return true;
        });
      } else {
        // Only auto-expand if WE were the ones who collapsed it
        if (autoCollapsedRef.current) {
          autoCollapsedRef.current = false;
          setCollapsed(false);
        }
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const handleCollapsedChange = useCallback((value: boolean) => {
    autoCollapsedRef.current = false; // user took control
    setCollapsed(value);
  }, []);

  return (
    <div ref={containerRef} className="bg-aura flex h-screen overflow-hidden">
      <Sidebar collapsed={collapsed} onCollapsedChange={handleCollapsedChange} />
      <div className="flex min-w-0 flex-1 flex-col">
        <AppTabBar onSearch={onSearch} />
        <div className="relative flex min-h-0 flex-1">
          <main id="main-content" className="relative min-w-0 flex-1 overflow-y-auto">
            {children}
          </main>
          <AiWidget />
        </div>
      </div>
    </div>
  );
}
