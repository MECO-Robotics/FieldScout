const core = require("./core.js");

function summaries(document) {
  return core.analyze(document).map(({teamNumber, matches, projectedEPA, averageOffense,
    averageAuto, averageTeleop, averageEndgame, averageDefense, breakdownRate}) => ({
    teamNumber, matches, projectedEPA, averageOffense, averageAuto, averageTeleop,
    averageEndgame, averageDefense, breakdownRate
  }));
}

class Cloud {
  constructor(storage, transport = fetch) {
    this.storage = storage;
    this.transport = transport;
    this.message = "";
  }

  async start(document) {
    this.config = await this.storage.load();
    this.saved(document);
  }

  saved(document) {
    this.document = document;
    if (this.pending && this.timer) return;
    this.schedule(1800);
  }

  get bound() {
    return !!this.config && !!this.document?.sheetId && this.config.sheetId === this.document.sheetId;
  }

  get pending() {
    return this.bound && this.document.updatedAt !== this.config.sent;
  }

  schedule(delay) {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.pending && this.config.auto && !this.blocked && !this.busy) {
      this.timer = setTimeout(() => this.action("sync").catch(() => {}), delay);
      this.timer.unref();
    }
  }

  status() {
    const {origin, event, owner, auto, last} = this.config || {};
    return { origin, event, owner, auto, last, bound: this.bound, pending: this.pending,
      busy: this.busy, message: this.blocked ? "Event changed elsewhere. Reconnect to confirm replacement." : this.message };
  }

  async request(config, route, method = "GET", body) {
    const url = config.origin + "/v1/events" + route;
    let res;
    try {
      res = await this.transport(url, {
        method, redirect: "error", signal: AbortSignal.timeout(12000),
        headers: { Authorization: "Bearer " + config.secret, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch { throw Error("Cannot reach server. Check your connection."); }
    if (!res.ok) {
      if (res.status === 409) this.blocked = true;
      throw Error(({401:"Check the publisher credential.",409:"Event changed elsewhere. Reconnect before replacing it.",
        400:"Invalid name or summary data."})[res.status] || "Server error " + res.status);
    }
    return res.json();
  }

  async action(action, input = {}) {
    if (action === "status") return this.status();
    if (this.busy) throw Error("Please wait for the current request.");
    this.busy = true;
    this.message = "";
    try {
      const config = this.config;
      if (action === "disconnect") {
        await this.storage.save(null);
        this.config = null;
        this.blocked = false;
        return;
      }
      if (action === "connect") {
        const {origin, event} = input;
        // Keep the saved credential in the main process and scoped to its original server.
        const secret = input.secret === "" && config?.origin === origin ? config?.secret : input.secret;
        if (!/^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/i.test(origin) ||
            !/^[a-z0-9_-]{1,48}$/.test(event) || !/^fs_publish_[a-f0-9]{64}$/.test(secret))
          throw Error("Use an HTTPS origin, event code and publisher credential.");
        const sheetId = this.document?.sheetId;
        if (!sheetId) throw Error("Save the sheet first.");
        const {owner, events} = await this.request({origin, secret}, "");
        const revision = events.find(e => e.event === event)?.revision ?? 0;
        const next = {origin, event, secret, owner, revision, sheetId, auto:false};
        await this.storage.save(next);
        this.config = next;
        this.blocked = false;
        return;
      }
      if (!config) throw Error("Connect first.");
      const base = "/" + config.event;
      if (action === "keys") return (await this.request(config, base + "/keys")).keys;
      if (action === "create") return await this.request(config, base + "/keys", "POST", {name:input.name});
      if (action === "rotate" || action === "revoke") {
        if (!/^[0-9a-f-]{36}$/.test(input.id)) throw Error("Invalid key ID");
        return await this.request(config, base + "/keys/" + input.id, action === "rotate" ? "POST" : "DELETE", {});
      }
      if (!this.bound) throw Error("Sheet changed. Reconnect to confirm the event.");
      if (action === "auto") {
        const next = {...config, auto: !!input.auto};
        await this.storage.save(next);
        this.config = next;
      } else if (action === "sync") {
        const sent = this.document.updatedAt;
        const result = await this.request(config, base + "/snapshot", "PUT",
          {revision: config.revision, teams: summaries(this.document)});
        const next = {...config, revision:result.revision, sent, last:new Date().toISOString()};
        await this.storage.save(next);
        this.config = next;
      } else throw Error("Unknown action");
    } catch (error) {
      this.message = error.message;
      throw error;
    } finally {
      this.busy = false;
      this.schedule(this.message ? 30000 : 1800);
    }
  }
}

module.exports = { Cloud, summaries };
