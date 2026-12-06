/* About page: only the theme toggle. */

import { inject } from "@vercel/analytics";

// Initialize Vercel Web Analytics
inject();

document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("wartime-art-theme", isDark ? "dark" : "light");
});
