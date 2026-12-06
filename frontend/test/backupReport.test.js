import { test } from "node:test";
import assert from "node:assert/strict";
import { describeReport, fileNameFrom, MIN_PASSPHRASE } from "../src/backupReport.js";

test("a report is described in plain words, and only what happened is mentioned", () => {
  const lines = describeReport({ networks_created: 1, networks_matched: 2, messages_added: 1200, accounts_created: 3, admins_created: 1 });
  assert.deepEqual(lines, [
    "3 accounts added (1 administrator)",
    "1 network added",
    "2 networks already there",
    "1,200 messages added to the history",
  ]);
});

test("singular and plural are right", () => {
  assert.deepEqual(describeReport({ saved_added: 1 }), ["1 saved message added"]);
  assert.deepEqual(describeReport({ saved_added: 2 }), ["2 saved messages added"]);
});

test("a file with nothing new says so", () => {
  assert.deepEqual(describeReport({}), ["nothing in the file was new"]);
});

test("accounts that have no password are called out", () => {
  const l = describeReport({ accounts_created: 1, accounts_needing_a_password: 1 });
  assert.ok(l.some(x => /must set one/.test(x)));
});

test("settings being replaced is stated", () => {
  const l = describeReport({ settings_applied: true, directory_settings_applied: true });
  assert.equal(l.length, 2);
});

test("the file name comes from the server, with a fallback", () => {
  assert.equal(fileNameFrom('attachment; filename="a.gz"', "x"), "a.gz");
  assert.equal(fileNameFrom(null, "x"), "x");
});

test("the passphrase minimum matches the server's", () => {
  assert.equal(MIN_PASSPHRASE, 10);
});
