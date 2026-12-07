import test from "node:test";
import assert from "node:assert/strict";
import { escapeFilter, loginFilter, loginAttrOf, groupFilter, groupNameOf, whoChoice } from "../src/directoryPick.js";

test("a group becomes a filter that matches all three kinds of group, and reads back", () => {
  const f = groupFilter("irc");
  assert.equal(f, "(&(cn=irc)(|(member={dn})(uniqueMember={dn})(memberUid={username})))");
  assert.equal(groupNameOf(f), "irc");
  assert.deepEqual(whoChoice(f), { kind: "group", name: "irc" });
});

test("a group name with filter characters is escaped, never taken as part of the filter", () => {
  const name = "ops (west) *";
  const f = groupFilter(name);
  assert.ok(!f.includes("(west)") && !f.includes("*)"), f);
  assert.equal(escapeFilter("a*b(c)d\\e"), "a\\2ab\\28c\\29d\\5ce");
  assert.equal(groupNameOf(f), name);
  assert.equal(groupNameOf(groupFilter("x)(uid=*")), "x)(uid=*");
  assert.ok(!groupFilter("x)(uid=*").includes("(uid=*"));
});

test("a filter typed by hand stays a custom filter and is never rewritten", () => {
  for (const f of ["(memberOf=cn=irc,ou=groups,dc=x)", "(&(cn=irc)(member={dn}))", "(|(cn=a)(cn=b))", "(&(cn=irc)(|(member={dn})(uniqueMember={dn})))"]) {
    assert.deepEqual(whoChoice(f), { kind: "custom" }, f);
  }
  assert.deepEqual(whoChoice(""), { kind: "none" });
  assert.deepEqual(whoChoice("   "), { kind: "none" });
});

test("sign in with a field", () => {
  assert.equal(loginFilter("uid"), "(uid={username})");
  assert.equal(loginAttrOf("(sAMAccountName={username})"), "sAMAccountName");
  assert.equal(loginAttrOf("(&(objectClass=person)(uid={username}))"), null);
  assert.equal(loginAttrOf("(uid=*)"), null);
  assert.equal(loginFilter("bad name)"), "", "a field name that is not a plain name makes no filter");
});
