const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const {Cloud, summaries} = require("../src/cloud.cjs");
const core = require("../src/core.js");
const {default:worker, digest, token} = require("../../Cloud/worker.mjs");

async function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(path.join(__dirname,"../../Cloud/schema.sql"),"utf8"));
  const secret = token("publish"), other = token("publish");
  db.prepare("INSERT INTO publishers VALUES (8324,?),(123,?)").run(await digest(secret), await digest(other));
  const DB = {prepare(sql) {
    const statement = db.prepare(sql);
    return {bind: (...args) => ({
      first: () => statement.get(...args), run: () => statement.run(...args),
      all: () => ({results:statement.all(...args)})
    })};
  }};
  const origin = "https://fieldscout.example";
  const transport = (url, options) => worker.fetch(new Request(url, options), {DB});
  const call = (credential, route, method="GET", body) => transport(origin + "/v1/events" + route, {
    headers: {Authorization:"Bearer " + credential}, method, body:JSON.stringify(body)
  });
  return {db, secret, other, origin, transport, call};
}

function sheet() {
  const doc = core.createDocument();
  doc.sheetId = crypto.randomUUID();
  doc.teamAnnotations = [{note:"private"}];
  doc.ingestedScanPayloads = ["private"];
  for (const [index,value] of Object.entries({0:"private",1:"3",2:"8324",5:"10",9:"C",10:"20",15:"L2",16:"yes",24:"4",28:"private"}))
    doc.rows[0].values[doc.columns[index].id] = value;
  return doc;
}

test("API restricts keys by team, event and role, rotates and revokes immediately", async () => {
  const {db,secret,other,call} = await fixture();
  const teams = summaries(sheet());
  assert.deepEqual(teams,[{teamNumber:8324,matches:1,projectedEPA:65,averageOffense:65,
    averageAuto:25,averageTeleop:20,averageEndgame:20,averageDefense:4,breakdownRate:1}]);
  const publish = (credential,event,revision=0,data=teams) =>
    call(credential, "/" + event + "/snapshot", "PUT",{revision,teams:data});
  assert.equal((await call("bad","")).status,401);
  assert.equal((await publish(secret,"a",0,[{...teams[0],notes:"private"}])).status,400);
  assert.equal((await publish(secret,"a",0,teams.concat(teams))).status,400);
  for (const e of ["a","b"]) assert.equal((await publish(secret,e)).status,200);
  assert.equal((await publish(other,"a",0,[])).status,200);
  const {key} = await (await call(secret,"/a/keys","POST",{name:"Pit"})).json();
  assert.ok(key.startsWith("fs_read_"));
  assert.notEqual(db.prepare("SELECT digest FROM readers").get().digest,key);
  assert.deepEqual((await (await call(key,"")).json()).events.map(e=>e.event),["a"]);
  assert.equal((await call(key,"/b/teams")).status,403);
  assert.equal((await call(key,"/a/keys")).status,403);
  assert.equal((await publish(key,"a")).status,403);
  assert.deepEqual((await (await call(key,"/a/teams/8324")).json()).team,teams[0]);
  assert.deepEqual((await (await call(other,"/a/teams")).json()).teams,[]);
  const {keys:[entry]} = await (await call(secret,"/a/keys")).json();
  assert.ok(entry.lastUsedAt);
  const route = "/a/keys/" + entry.id;
  assert.equal((await call(other,route,"DELETE")).status,404);
  const rotated = await (await call(secret,route,"POST",{})).json();
  assert.equal((await call(key,"")).status,401);
  assert.equal((await call(rotated.key,"")).status,200);
  assert.equal((await call(secret,route,"DELETE")).status,200);
  assert.equal((await call(rotated.key,"")).status,401);
  assert.equal((await publish(secret,"a",0,[])).status,409);
  assert.equal((await publish(secret,"a",1,[])).status,200);
  assert.equal((await call(secret,"/a/teams/8324")).status,404);
});

test("offline edits survive restart and a lost acknowledgement without duplicate publication", async () => {
  const {secret,origin,transport,call} = await fixture();
  let config;
  const storage = {load:()=>config, save:value=>{config=value;}};
  const doc = sheet();
  let online = true;
  const client = new Cloud(storage, async (url,opts) => {
    if (!online) throw Error("offline");
    const response = await transport(url,opts);
    if (opts.method === "PUT") throw Error("lost reply");
    return response;
  });
  await client.start(doc);
  await client.action("connect",{origin,event:"a",secret});
  assert.equal(client.status().auto,false);
  assert.ok(!JSON.stringify(client.status()).includes(secret));
  await client.action("auto",{auto:true});
  online = false;
  await assert.rejects(client.action("sync"));
  assert.equal(client.pending,true);
  online = true;
  await assert.rejects(client.action("sync"));
  clearTimeout(client.timer);
  const restarted = new Cloud(storage,transport);
  await restarted.start(doc);
  assert.ok(restarted.timer);
  await restarted.action("sync");
  assert.equal(restarted.pending,false);
  assert.equal(config.revision,1);
  const changed = structuredClone(doc);
  changed.updatedAt = "next";
  changed.rows[0].values[changed.columns[5].id] = "11";
  restarted.saved(changed);
  await restarted.action("sync");
  const result = await (await call(secret,"/a/teams")).json();
  assert.equal(result.revision,2);
  assert.equal(result.teams[0].averageAuto,26);
  restarted.saved(sheet());
  await assert.rejects(restarted.action("sync"), /Sheet changed/);
  await restarted.action("disconnect");
  assert.equal(config,null);
});

test("automatic sync sends the latest edit and pauses on an external change", async () => {
  const {secret, origin, transport, call} = await fixture();
  const client = new Cloud({load:()=>null, save:()=>{}}, transport);
  const doc = sheet();
  await client.start(doc);
  await client.action("connect", {origin,secret,event:"a"});
  assert.equal(client.timer,null);
  await client.action("auto", {auto:true});
  const timer = client.timer;
  const edit = structuredClone(doc);
  edit.updatedAt = "edited";
  edit.rows[0].values[edit.columns[5].id] = "42";
  client.saved(edit);
  assert.equal(client.timer,timer);
  await new Promise(resolve=>setTimeout(resolve,2100));
  assert.equal(client.pending,false);
  const result = await (await call(secret,"/a/teams")).json();
  assert.equal(result.teams[0].averageAuto,57);
  await call(secret,"/a/snapshot","PUT",{revision:1,teams:[]});
  client.saved(doc);
  await assert.rejects(client.action("sync"), /Event changed/);
  assert.equal(client.timer,null);
  assert.equal(client.pending,true);
  assert.deepEqual((await (await call(secret,"/a/teams")).json()).teams,[]);
});

test("switching events reuses credentials only on the saved server and resets automatic sync", async () => {
  const {secret, origin, transport} = await fixture();
  let requests = 0;
  const client = new Cloud({load:()=>null, save:()=>{}}, (url, opts) => {
    requests++;
    return transport(url, opts);
  });
  await client.start(sheet());
  await client.action("connect", {origin, secret, event:"first"});
  await client.action("auto", {auto:true});
  await client.action("connect", {origin, secret:"", event:"second"});
  assert.equal(client.status().event, "second");
  assert.equal(client.status().auto, false);
  assert.equal(client.timer, null);
  assert.ok(!JSON.stringify(client.status()).includes(secret));
  await assert.rejects(client.action("connect", {origin:origin + ".other", secret:"", event:"third"}), /credential/);
  assert.equal(requests, 2);
  assert.equal(client.status().event, "second");
  await client.action("disconnect");
  await assert.rejects(client.action("connect", {origin, secret:"", event:"third"}), /credential/);
  assert.equal(requests, 2);
});
