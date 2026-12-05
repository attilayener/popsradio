// The service for the beta's tests (#331, #332): accounts-world's, with Stewards, and
// helpers to apply as the beta page does and to call the Steward routes.
import { world } from "./accounts-world.mjs";

export const STEWARD = "steve@example.com";
export const SITE = "https://popsradio.chrisbarlow.nz";

/** A complete Application, as the beta page sends it. */
export const APPLICATION = {
  name: "Pat Example",
  email: "Pat@Example.com",
  country: "NZ",
  city: "Dunedin",
  heard: "A friend at bowls",
  group: "family",
  size: 6,
  ages: "8 to 91",
  languages: "English, te reo Māori",
  radios: ["browser", "r1"],
  wifi: "yes",
  hopes: "Nan can't manage her phone, and misses the grandkids.",
  feedback: true,
  call: false,
  consent: true,
  turnstile: "good",
};

/** An answer's status and JSON, if it has any. */
export const json = async (r) => ({ status: r.status, ...(r.status === 204 || !(r.headers.get("content-type") ?? "").includes("json") ? {} : await r.json()) });

/**
 * A service with Stewards: `apply` sends an Application as the beta page does, from `ip`;
 * `steward` calls /portal/api/beta as a Steward (or `as` someone else); `rows` and `record`
 * are the directory's Applications and Steward record as stored.
 */
export function beta(vars = {}) {
  const w = world({ STEWARDS: `${STEWARD} service:steward-script.access`, ...vars });
  const apply = (body = APPLICATION, { ip = "203.0.113.7", headers = {} } = {}) =>
    w.call("/beta/apply", { method: "POST", body, headers: { Origin: SITE, "CF-Connecting-IP": ip, ...headers } });
  const steward = (path, { as = STEWARD, ...rest } = {}) => w.call(`/portal/api/beta${path}`, { as, ...rest }).then(json);
  w.env.DIRECTORY.get(); // its tables exist before anything is asked of it
  const rows = () => w.directorySql().exec("SELECT * FROM applications").toArray();
  const record = () => w.directorySql().exec("SELECT * FROM steward_record ORDER BY rowid").toArray();
  return { w, apply, steward, rows, record };
}
