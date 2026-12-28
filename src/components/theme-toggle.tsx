"use client";

import { Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";

export function ThemeToggle() {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem("nightshift-theme");
    const prefers = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = saved === "dark" || (!saved && prefers);
    setDark(isDark);
    document.documentElement.classList.toggle("dark", isDark);
  }, []);

  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("nightshift-theme", next ? "dark" : "light");
  };

  return (
    <button
      onClick={toggle}
      className="btn-quiet !min-h-10 !w-10 !justify-center !px-0 sm:!min-h-9 sm:!w-9"
      aria-label={dark ? "Switch to light" : "Switch to night"}
      title={dark ? "Switch to light" : "Switch to night"}
    >
      {dark ? <Sun size={15} aria-hidden /> : <Moon size={15} aria-hidden />}
    </button>
  );
}
