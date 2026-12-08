// Turns the report a restore (or its preview) sends back into plain lines.
// Kept apart from the component so it can be tested without a browser.

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function describeReport(report) {
  // A field the server leaves out means none.
  const r = new Proxy(report || {}, { get: (o, k) => (k in o ? o[k] : 0) });
  const lines = [];
  const add = (n, text) => { if (n > 0) lines.push(text); };
  add(r.accounts_created, `${plural(r.accounts_created, "account", "accounts")} added` +
    (r.admins_created ? ` (${plural(r.admins_created, "administrator", "administrators")})` : ""));
  add(r.accounts_merged, `${plural(r.accounts_merged, "existing account", "existing accounts")} filled in`);
  add(r.accounts_skipped, `${plural(r.accounts_skipped, "account", "accounts")} left alone because they already exist`);
  add(r.accounts_needing_a_password, `${plural(r.accounts_needing_a_password, "account", "accounts")} added with no password: an administrator must set one before they can sign in`);
  add(r.networks_created, `${plural(r.networks_created, "network", "networks")} added`);
  add(r.networks_matched, `${plural(r.networks_matched, "network", "networks")} already there`);
  add(r.messages_added, `${plural(r.messages_added, "message", "messages")} added to the history`);
  add(r.messages_already_there, `${plural(r.messages_already_there, "message", "messages")} already in the history`);
  add(r.saved_added, `${plural(r.saved_added, "saved message", "saved messages")} added`);
  add(r.scheduled_added, `${plural(r.scheduled_added, "waiting message", "waiting messages")} added`);
  add(r.input_history_added, `${plural(r.input_history_added, "line", "lines")} of typing history added`);
  add(r.reactions_added, `${plural(r.reactions_added, "reaction", "reactions")} added`);
  add(r.read_markers_set, `${plural(r.read_markers_set, "read position", "read positions")} moved forward`);
  if (r.settings_applied) lines.push("your settings were replaced with the ones in the file");
  if (r.directory_settings_applied) lines.push("the directory sign-in settings were replaced with the ones in the file");
  if (!lines.length) lines.push("nothing in the file was new");
  return lines;
}

// The file name the server suggests, or a fallback.
export function fileNameFrom(disposition, fallback) {
  const m = /filename="([^"]+)"/.exec(disposition || "");
  return m ? m[1] : fallback;
}

export const MIN_PASSPHRASE = 10;
