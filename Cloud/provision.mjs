import { token, digest } from "./worker.mjs";

const owner = process.argv[2];
if (!/^[1-9]\d{0,5}$/.test(owner)) throw Error("Supply the scouting team's number");
const secret = token("publish");
console.error("Save this publisher credential privately. It will only appear once.", secret);
console.log("INSERT INTO publishers(owner,digest) VALUES (" + owner + ",'" +
  await digest(secret) + "') ON CONFLICT(owner) DO UPDATE SET digest=excluded.digest;");
