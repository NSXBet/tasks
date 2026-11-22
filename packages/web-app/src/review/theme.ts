import { useEffect, useState } from "react";

export type DiffTheme = "dark" | "light";

/** `<html data-theme>` when set, else the OS scheme (the new app has no theme switch yet). */
const rootTheme = (): DiffTheme => {
  if (typeof document === "undefined") return "dark";
  const value = document.documentElement.dataset["theme"];
  if (value === "light" || value === "dark") return value;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
};

/** The diff theme (`pierre-dark` / `pierre-light`), following `<html data-theme>` live. */
export const useAppTheme = (): DiffTheme => {
  const [theme, setTheme] = useState<DiffTheme>(rootTheme);
  useEffect(() => {
    setTheme(rootTheme());
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setTheme(rootTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return theme;
};
