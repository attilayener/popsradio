// The install page (android.html, #431): which GitHub Release holds the newest phone APK.
// The release workflow (.github/workflows/android-phone-release.yml) tags each one
// android-phone-v<n> and attaches pops-radio-phone.apk. Plain functions, so the tests reach them.

export const REPO = "cgbarlow/popsradio";
export const ASSET = "pops-radio-phone.apk";
/** Works with no script: GitHub sends it to the Release marked latest, which the workflow sets. */
export const LATEST_URL = `https://github.com/${REPO}/releases/latest/download/${ASSET}`;
export const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=30`;

const TAG = /^android-phone-v(\d+)$/;

/**
 * The newest phone release in GitHub's list of Releases (any order, other Releases mixed in):
 * `{ version, url, published }`, or null if there is none. Drafts, pre-releases and Releases
 * without the APK don't count.
 */
export function newestPhoneRelease(releases) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const m = TAG.exec(r?.tag_name ?? "");
    if (!m || r.draft || r.prerelease) continue;
    const apk = (r.assets ?? []).find((a) => a?.name === ASSET);
    if (!apk?.browser_download_url) continue;
    const version = Number(m[1]);
    if (!best || version > best.version) best = { version, url: apk.browser_download_url, published: r.published_at ?? null };
  }
  return best;
}

/** "Version 12, from 6 December 2026" for under the button; the date in the reader's own words. */
export function versionText(release, locale = "en-NZ") {
  const when = release.published ? new Date(release.published) : null;
  const date = when && !Number.isNaN(when.getTime())
    ? `, from ${when.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" })}`
    : "";
  return `Version ${release.version}${date}`;
}
