// Turning choices from the directory into the search filters the server wants,
// and reading a saved filter back into a choice. A filter that is not one of
// these shapes is kept as it is and shown as a custom filter, so nothing an
// administrator typed before is lost or rewritten.

// Characters that mean something inside a filter, as the directory expects them.
export const escapeFilter = s => String(s).replace(/[\\*()\0]/g, c => "\\" + c.charCodeAt(0).toString(16).padStart(2, "0"));
const unescapeFilter = s => s.replace(/\\([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

const ATTR = /^[A-Za-z][A-Za-z0-9-]*$/;

// "Sign in with this field": (uid={username})
export const loginFilter = attr => (ATTR.test(attr) ? `(${attr}={username})` : "");
export function loginAttrOf(filter) {
  const m = /^\(([A-Za-z][A-Za-z0-9-]*)=\{username\}\)$/.exec((filter || "").trim());
  return m ? m[1] : null;
}

// "Members of this group". It matches the three ways groups list their members:
// by full name (member, uniqueMember) or by short name (memberUid).
export const groupFilter = name => `(&(cn=${escapeFilter(name)})(|(member={dn})(uniqueMember={dn})(memberUid={username})))`;
export function groupNameOf(filter) {
  const m = /^\(&\(cn=((?:[^()\\*]|\\[0-9a-fA-F]{2})+)\)\(\|\(member=\{dn\}\)\(uniqueMember=\{dn\}\)\(memberUid=\{username\}\)\)\)$/.exec((filter || "").trim());
  return m ? unescapeFilter(m[1]) : null;
}

// What a "who may" choice shows for a saved filter: nothing (empty), a group,
// or a custom filter.
export function whoChoice(filter) {
  const f = (filter || "").trim();
  if (!f) return { kind: "none" };
  const g = groupNameOf(f);
  return g !== null ? { kind: "group", name: g } : { kind: "custom" };
}
