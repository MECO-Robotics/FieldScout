(function (root) {
  "use strict";
  const mailbox = "83240000-9810-4b7a-b445-19aa011cb002";
  const stations = ["Red 1", "Red 2", "Red 3", "Blue 1", "Blue 2", "Blue 3"];
  const service = (code, i) => "8324" + code.slice(0,3) + (i+1) + "-9810-4b7a-b445-19aa011cb001";

  async function receive(core, frame, sheet, current, apply, save) {
    const parts = /^([0-9A-F]{16})\|(QRSCOUT3-[A-Za-z0-9_-]+)$/.exec(frame);
    if (!parts || parts[2].length > 245 || current().sheetId !== sheet) throw Error("Check entry and sheet");
    const { fields } = core.parseScan(parts[2]);
    const match = Number(fields[1]), team = Number(fields[2]);
    if (![match,team].every(n => Number.isSafeInteger(n) && n > 0)) throw Error("Check match and team");
    const result = core.ingestScan(current(), parts[2]);
    if (result.conflict) return { reply:"C"+parts[1], match, team, review:true };
    if (result.accepted) apply(result.document);
    // A retry may be an in-memory duplicate of a row whose disk write failed.
    await save(current());
    if (current().sheetId !== sheet) throw Error("Sheet changed");
    return { reply:(result.accepted ? "A":"D")+parts[1], match, team };
  }

  function bind(current, save, ingest) {
    const $ = id => document.getElementById(id);
    let active = null;
    function report() {
      if (!active) return;
      const match = Number($("ble-match").value);
      const seen = active.received.get(match) || new Set();
      $("ble-summary").textContent = seen.size + "/6 Bluetooth receipts this session";
      active.slots.forEach((slot,i) => {
        slot.info.textContent = [slot.status, seen.has(i) ? "Received" : "Missing", slot.latest].filter(Boolean).join(" · ");
      });
    }
    function stop() {
      const previous = active;
      active = null;
      for (const slot of previous?.slots || []) {
        clearTimeout(slot.timer);
        slot.device?.gatt.disconnect();
      }
      $("ble-list").replaceChildren();
      $("ble-start").textContent = "Start Bluetooth";
      $("ble-code").textContent = "";
      $("ble-controls").hidden = true;
    }
    function live(session) {
      if (session !== active) return false;
      if (current().sheetId !== session.sheet) { stop(); return false; }
      return true;
    }
    async function poll(session, i) {
      if (!live(session)) return;
      const slot = session.slots[i];
      const write = msg => slot.channel.writeValueWithResponse(new TextEncoder().encode(msg));
      let delay = 3000;
      try {
        if (!slot.device.gatt.connected || !slot.channel) {
          const server = await slot.device.gatt.connect();
          if (!live(session)) { server.disconnect(); return; }
          const svc = await server.getPrimaryService(service(session.code,i));
          slot.channel = await svc.getCharacteristic(mailbox);
          if (!live(session)) return;
          await write("H"+session.code);
        }
        const frame = new TextDecoder().decode(await slot.channel.readValue());
        if (!live(session)) return;
        slot.status = "Connected";
        if (frame !== "-") {
          const receipt = await ingest(frame,session.sheet);
          if (!live(session)) return;
          slot.latest = "M"+receipt.match+" · "+receipt.team+(receipt.review?" · Review QR":" · Saved");
          if (!receipt.review) {
            if (!session.received.has(receipt.match)) session.received.set(receipt.match,new Set());
            session.received.get(receipt.match).add(i);
          }
          await write(receipt.reply);
          delay = 200;
        }
      } catch (error) {
        if (!live(session)) return;
        slot.status = "Retrying · " + error.message;
        slot.channel = null;
        slot.device.gatt.disconnect();
        delay = 5000;
      }
      if (live(session)) {
        report();
        slot.timer = setTimeout(()=>poll(session,i),delay);
      }
    }
    async function pair(session,i) {
      const slot = session.slots[i];
      if (session.pairing) return;
      session.pairing = true;
      slot.button.disabled = true;
      slot.status = "Searching…";
      report();
      try {
        slot.device = await navigator.bluetooth.requestDevice({ filters:[{services:[service(session.code,i)]}] });
        if (live(session)) poll(session,i);
      } catch {
        slot.status = "Check iPad and code";
        slot.button.disabled = false;
        report();
      } finally { session.pairing = false; }
    }
    $("ble-match").oninput = report;
    $("ble-start").onclick = async () => {
      if (active) { stop(); return; }
      $("ble-start").disabled = true;
      try {
        if (!navigator.bluetooth) throw Error("Bluetooth unavailable. Use QR.");
        const sheet = current().sheetId;
        if (!sheet) throw Error("Save the sheet first.");
        await save(current());
        if (current().sheetId !== sheet) return;
        const key = "Bluetooth.room."+sheet;
        let code = localStorage.getItem(key);
        if (!code) {
          code = Array.from(crypto.getRandomValues(new Uint32Array(10)),n=>n%10).join("");
          localStorage.setItem(key,code);
        }
        const session = { sheet, code, received:new Map(), slots:[] };
        active = session;
        $("ble-start").textContent = "Stop Bluetooth";
        $("ble-code").textContent = "Sheet code "+code+" · Set up each iPad, then select its station below.";
        $("ble-controls").hidden = false;
        stations.forEach((name,i)=>{
          const row = document.createElement("div"), button = document.createElement("button"), info = document.createElement("span");
          button.className = "secondary";
          button.textContent = "Pair "+(i+1)+" · "+name;
          button.onclick = ()=>pair(session,i);
          session.slots.push({button,info,status:"Waiting"});
          row.append(button,info);
          $("ble-list").append(row);
        });
        report();
      } catch (error) { stop(); $("ble-code").textContent = error.message; }
      finally { $("ble-start").disabled = false; }
    };
    setInterval(()=>{if (active) live(active);},1000);
  }
  const api = {service,receive,bind};
  if (typeof module !== "undefined") module.exports = api;
  else root.FieldScoutBluetooth = api;
})(globalThis);
