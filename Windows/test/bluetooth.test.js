const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../src/core.js");
const radio = require("../src/bluetooth.js");

function frame(team,points=10) {
  const fields = ["test",12,team,0,0,points,5,3,1,1,450,3,1,300,3,3,1,0,1,5,2,5,4,1,5,1,0,1,"test"];
  return "0123456789ABCDEF|QRSCOUT3-"+Buffer.from(JSON.stringify(fields)).toString("base64url");
}

test("stations, QR fallback, save failures, retry, conflict and sheet boundaries",async()=>{
  const services = new Set(Array.from({length:6},(_,i)=>radio.service("1234567890",i)));
  assert.equal(services.size,6);
  assert.ok(services.has("83241236-9810-4b7a-b445-19aa011cb001"));
  let doc = {...core.createDocument(),sheetId:"test"}, disk;
  const submit = (raw,save=async x=>{disk=structuredClone(x);}) =>
    radio.receive(core,raw,"test",()=>doc,x=>{doc=x;},save);
  for (let i=0;i<6;i++) assert.equal((await submit(frame(90101+i))).reply,"A0123456789ABCDEF");
  assert.equal((await submit(frame(90103))).reply,"D0123456789ABCDEF");
  assert.equal(core.ingestScan(doc,frame(90101).slice(17)).accepted,false);
  assert.ok((await submit(frame(90101,30))).review);
  assert.equal(disk.ingestedScanPayloads.length,6);
  await assert.rejects(submit("0123456789ABCDEF|QRSCOUT3-xxx"));
  await assert.rejects(submit(frame(90107),async()=>{throw Error("disk full");}));
  assert.equal(disk.ingestedScanPayloads.length,6);
  assert.equal((await submit(frame(90107))).reply[0],"D");
  assert.equal(disk.ingestedScanPayloads.length,7);
  if (process.env.QRSCOUT_BLE_FRAME) {
    const raw = process.env.QRSCOUT_BLE_FRAME;
    assert.equal((await submit(raw)).reply,"A"+raw.slice(0,16));
  }
  doc.sheetId = "second";
  await assert.rejects(submit(frame(90108)));
});

test("six simulated GATT devices submit together and each gets its own saved receipt",async()=>{
  const vm = require("node:vm"), fs = require("node:fs");
  const nodes = {};
  const makeNode = () => ({children:[],append(...items){this.children.push(...items);},replaceChildren(){this.children=[];}});
  const document = {createElement:makeNode,getElementById:id=>nodes[id] ||= makeNode()};
  document.getElementById("ble-match").value = "12";
  const writes = [], slots = [];
  const navigator = {bluetooth:{requestDevice:async options=>{
    const i = slots.length;
    assert.equal(options.filters[0].services[0],radio.service("1234567890",i));
    const channel = {
      readValue:async()=>new TextEncoder().encode(frame(90101+i)),
      writeValueWithResponse:async value=>writes.push([i,new TextDecoder().decode(value)])
    };
    const device = {gatt:{connect:async()=>({getPrimaryService:async()=>({getCharacteristic:async()=>channel})}),disconnect(){}}};
    slots.push(device);
    return device;
  }}};
  const env = {document,navigator,TextEncoder,TextDecoder,setTimeout(){},clearTimeout(){},setInterval(){},
    localStorage:{getItem:()=>"1234567890"}};
  vm.runInNewContext(fs.readFileSync(require.resolve("../src/bluetooth.js"),"utf8"),env);
  let doc = {...core.createDocument(),sheetId:"one"}, release;
  const barrier = new Promise(resolve=>{release=resolve;});
  env.FieldScoutBluetooth.bind(()=>doc,async()=>{},raw=>
    radio.receive(core,raw,"one",()=>doc,next=>{doc=next;},async()=>barrier));
  await nodes["ble-start"].onclick();
  for (const row of nodes["ble-list"].children) await row.children[0].onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes.length,6);
  assert.ok(writes.every(([,value])=>value==="H1234567890"));
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(doc.ingestedScanPayloads.length,6);
  assert.equal(new Set(writes.filter(([,v])=>v==="A0123456789ABCDEF").map(([i])=>i)).size,6);
  assert.match(nodes["ble-summary"].textContent,/6\/6/);
  await nodes["ble-start"].onclick();
});
