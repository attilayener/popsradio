// The install page's choice of Release (#431).   node --test android-page/release.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newestPhoneRelease, versionText, ASSET, LATEST_URL } from "./release.js";

const release = (tag, { draft = false, prerelease = false, asset = ASSET, published = "2026-12-06T01:00:00Z" } = {}) => ({
  tag_name: tag,
  draft,
  prerelease,
  published_at: published,
  assets: asset ? [{ name: "pops-radio-phone.apk.sha256", browser_download_url: `https://example.test/${tag}/sha` }, { name: asset, browser_download_url: `https://example.test/${tag}/apk` }] : [],
});

test("the highest android-phone-v<n> wins, whatever the list's order", () => {
  const got = newestPhoneRelease([release("android-phone-v9"), release("android-phone-v12"), release("android-phone-v10")]);
  assert.deepEqual(got, { version: 12, url: "https://example.test/android-phone-v12/apk", published: "2026-12-06T01:00:00Z" });
});

test("other Releases, drafts, pre-releases and Releases without the APK don't count", () => {
  const got = newestPhoneRelease([
    release("hack-day-evidence"),
    release("android-phone-v20", { draft: true }),
    release("android-phone-v19", { prerelease: true }),
    release("android-phone-v18", { asset: "something-else.apk" }),
    release("android-phone-v17", { asset: null }),
    release("android-phone-v3x"),
    release("ios-v30"),
    release("android-phone-v4"),
  ]);
  assert.equal(got.version, 4);
});

test("no phone release, or not a list, is null: the page keeps its plain link", () => {
  assert.equal(newestPhoneRelease([]), null);
  assert.equal(newestPhoneRelease([release("hack-day-evidence")]), null);
  assert.equal(newestPhoneRelease({ message: "API rate limit exceeded" }), null);
  assert.equal(newestPhoneRelease(null), null);
});

test("the page's plain link, for no script, is the latest Release's APK", () => {
  assert.equal(LATEST_URL, "https://github.com/cgbarlow/popsradio/releases/latest/download/pops-radio-phone.apk");
  const page = readFileSync(new URL("../android.html", import.meta.url), "utf8");
  assert.ok(page.includes(`id="download" class="btn primary" href="${LATEST_URL}"`), "android.html's button has the plain link");
});

test("the version line names the version and its day", () => {
  assert.equal(versionText({ version: 12, published: "2026-12-06T01:00:00Z" }), "Version 12, from 6 December 2026");
  assert.equal(versionText({ version: 3, published: null }), "Version 3");
  assert.equal(versionText({ version: 3, published: "not a date" }), "Version 3");
});
