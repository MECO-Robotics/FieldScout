window.bindIntegrations = function (save) {
  const dialog = document.getElementById("integrations");
  const el = id => document.getElementById("cloud-" + id);
  const api = window.fieldScoutDesktop.cloud;
  const date = value => value ? new Date(value).toLocaleString() : "Never";
  let status;
  function clearKey() {
    el("result").hidden = true;
    el("key").value = "";
  }
  const origin = () => el("origin").value.trim().replace(/\/$/, "");
  function updateFields() {
    const empty = !el("secret").value.trim();
    const reuse = !!status?.origin && status.origin === origin() && empty;
    el("reuse").hidden = !reuse;
    el("connect").disabled = !!status?.busy || (empty && !reuse);
    el("create").disabled = !!status?.busy || !el("name").value.trim();
  }
  for (const field of ["origin", "secret", "name"]) el(field).oninput = updateFields;
  el("hide").onclick = clearKey;
  async function refresh() {
    status = await api("status");
    const {owner, event, last, bound, pending, busy, message, auto} = status;
    el("controls").hidden = !owner;
    el("active-server").textContent = status.origin || "";
    for (const button of dialog.querySelectorAll("button:not(#close-cloud):not(#cloud-copy)")) {
      button.disabled = !!busy;
    }
    updateFields();
    el("auto").checked = !!auto;
    el("auto").disabled = el("sync").disabled = busy || !bound;
    const state = !bound ? "Sheet changed. Reconnect to publish." :
      busy ? "Connecting…" : message ? "Check settings" : pending ? "Changes pending" : "Up to date";
    el("status").textContent = (owner ?
      `Team ${owner} · ${event} · ${state} · Last sync: ${date(last)}` : "Sync off") + " " + message;
    document.getElementById("open-cloud").textContent = "Settings · " + (owner ? event + " · " + state.split(".")[0] : "Integrations");
  }
  async function list() {
    const keys = await api("keys");
    el("keys").replaceChildren();
    for (const key of keys) {
      const row = document.createElement("div");
      row.className = "cloud-row";
      const name = document.createElement("span");
      name.textContent = key.name;
      const dates = document.createElement("small");
      dates.textContent = `Created ${date(key.createdAt)} · Last used ${date(key.lastUsedAt)}`;
      name.append(dates);
      row.append(name);
      for (const [action,label] of [["rotate","Regenerate"],["revoke","Revoke"]]) {
        const button = document.createElement("button");
        button.className = "secondary";
        button.textContent = label;
        button.onclick = () => {
          if (confirm(label + " " + key.name + "? The old key will stop working.")) run(action, {id:key.id});
        };
        row.append(button);
      }
      el("keys").append(row);
    }
  }
  async function run(action, input) {
    el("error").textContent = "";
    try {
      if (action === "connect") await save();
      if (["disconnect","connect","rotate","revoke","create"].includes(action)) clearKey();
      const result = await api(action, input);
      if (result?.key && dialog.open) {
        el("key").value = result.key;
        el("result").hidden = false;
        el("name").value = "";
      }
      if (action === "connect" || action === "disconnect") el("keys").replaceChildren();
      if (["connect","create","rotate","revoke"].includes(action)) await list();
    } catch (error) { el("error").textContent = error.message; }
    await refresh();
  }
  document.getElementById("open-cloud").onclick = async () => {
    dialog.showModal();
    await refresh();
    el("origin").value = status.origin || "";
    el("event").value = status.event || "";
    updateFields();
    if (status.owner) el("refresh").click();
  };
  document.getElementById("close-cloud").onclick = () => dialog.close();
  dialog.onclose = () => { clearKey(); el("secret").value = ""; };
  el("connect").onclick = () => {
    const secret = el("secret").value.trim();
    el("secret").value = "";
    run("connect", {origin:origin(), event:el("event").value.trim().toLowerCase(), secret});
  };
  el("auto").onchange = () => {
    if (el("auto").checked && !confirm("Automatically replace summaries for " + status.event + " with this sheet?")) {
      el("auto").checked = false;
      return;
    }
    run("auto", {auto:el("auto").checked});
  };
  el("sync").onclick = () => {
    if (confirm("Replace summaries for " + status.event + " with this sheet?")) run("sync");
  };
  el("disconnect").onclick = () => run("disconnect");
  el("refresh").onclick = () => list().catch(error => { el("error").textContent = error.message; });
  el("create").onclick = () => run("create", {name:el("name").value.trim()});
  el("copy").onclick = async () => {
    try { await navigator.clipboard.writeText(el("key").value); }
    catch { el("key").select(); el("error").textContent = "Press Ctrl+C to copy the selected key."; }
  };
  setInterval(refresh, 2500);
};
