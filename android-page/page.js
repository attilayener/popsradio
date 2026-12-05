// The install page (android.html, #431): the site's look controls, and the download button
// pointed at the newest phone Release, with its version. With no script, or if GitHub's API
// doesn't answer, the button keeps its plain link to the latest Release's APK.
import { RELEASES_API, newestPhoneRelease, versionText } from "./release.js?v=431-review";

const $ = (id) => document.getElementById(id);

// ---------- The look: light or dark, and text size, as the site's other pages ----------
const root = document.documentElement;
const save = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } };
const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
function paintControls() {
  const sz = root.dataset.size || "0";
  document.querySelectorAll("[data-set-size]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.setSize === sz)));
  const d = isDark();
  $("themeLbl").textContent = d ? "Light" : "Dark";
  $("themeBtn").setAttribute("aria-label", d ? "Switch to light" : "Switch to dark");
  $("themeIcon").setAttribute("d", d
    ? "M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6 4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z"
    : "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z");
}
document.querySelectorAll("[data-set-size]").forEach((b) => b.addEventListener("click", () => { root.dataset.size = b.dataset.setSize; save("wt-size", b.dataset.setSize); paintControls(); }));
$("themeBtn").addEventListener("click", () => { const t = isDark() ? "light" : "dark"; root.dataset.theme = t; save("wt-theme", t); paintControls(); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintControls);
paintControls();

// ---------- The newest APK ----------
try {
  const res = await fetch(RELEASES_API, { headers: { Accept: "application/vnd.github+json" } });
  const newest = res.ok ? newestPhoneRelease(await res.json()) : null;
  if (newest) {
    $("download").href = newest.url;
    $("version").textContent = versionText(newest, navigator.language || "en-NZ");
  } else if (res.ok) {
    // GitHub answered, and there's no phone Release yet: the plain link would be a 404.
    $("download").removeAttribute("href");
    $("download").setAttribute("aria-disabled", "true");
    $("version").textContent = "The first version isn't out yet. Please check back soon.";
  }
} catch {
  // Offline, or GitHub said no: the plain link stays.
}
