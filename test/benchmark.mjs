import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import { endpoints } from "../src/endpoints/index.ts";
import { bazaar, resource, terms } from "../src/protocol.ts";

// Local CPU for pure product handlers. Network, SQLite and edge CPU accounting are separate.
const e=endpoints[0], payTo="0x"+"1".repeat(40);
const challenge={x402Version:2,resource:resource(e,"https://quiet.test"),accepts:[terms(e,payTo)],extensions:{bazaar:bazaar(e)}};
const samples=[
  {text:("plain text 가나다. ".repeat(1200)).slice(0,8000),expectedPayTo:""},
  {challengeJson:JSON.stringify({body:challenge,headers:{"Payment-Required":Buffer.from(JSON.stringify(challenge)).toString("base64")}}),maxBudgetMicro:"5000",expectedPayTo:payTo,nowUnix:1800000000},
  {format:"csv",content:"Deadline,Amount,Item\n"+Array.from({length:38},(_,i)=>"2026-12-15,5 USDC,Item "+i).join("\n")}
];
for (const [i,value] of samples.entries()) {
  const e=endpoints[i];
  assert.equal(e.openWorldHint, false, "Only local handlers are benchmarked");
  assert.ok(Buffer.byteLength(JSON.stringify(value))<=16384);
  for(let warm=0;warm<30;warm++) e.run(value);
  assert.ok(JSON.stringify(value.challengeJson ?? "").length < 16000);
  const start=process.cpuUsage(), times=[], end=performance.now()+750;
  while(performance.now()<end || times.length<100) {
    const t=performance.now(); e.run(value); times.push(performance.now()-t);
  }
  const cpu=process.cpuUsage(start), mean=(cpu.user+cpu.system)/(1000*times.length);
  times.sort((a,b)=>a-b);
  console.log(`${e.path} | ${Buffer.byteLength(JSON.stringify(value))} B | mean CPU ${mean.toFixed(3)} ms | p95 elapsed ${times[Math.floor(times.length*0.95)].toFixed(3)} ms`);
  assert.ok(mean<5, "Local handler mean exceeded 5 ms");
}
