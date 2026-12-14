import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateMatcherPreview, matcherPreviewEnabled } from "../src/lib/data-quality/produce-matcher-preview.ts";

const env = { BOT_SUMMARY_MATCHER_PREVIEW_ENABLED: "true" };
const model = id => new Response(JSON.stringify({ status: "completed", output: [{
  type: "message", role: "assistant", content: [{type:"output_text", text: JSON.stringify({ candidate_id: id })}],
}]}));

test("cannot enable dashboard or action in production", () => {
  assert.equal(matcherPreviewEnabled({...env, VERCEL_ENV:"production"}), false);
  assert.equal(matcherPreviewEnabled({...env, NODE_ENV:"production"}), false);
  assert.equal(matcherPreviewEnabled({VERCEL_ENV:"preview"}), false);
  assert.equal(matcherPreviewEnabled({...env, VERCEL_ENV:"preview", NODE_ENV:"production"}), true);
});

test("known names, bad units and foreign inputs never call GPT", async () => {
  let calls = 0;
  const opts = { key:"placeholder", transport:async () => { calls++; return model("c1"); } };
  assert.deepEqual(await evaluateMatcherPreview("confirmed",opts), {status:"known",name:"ส้มสายน้ำผึ้ง"});
  assert.deepEqual(await evaluateMatcherPreview("unitMismatch",opts), {status:"review"});
  assert.deepEqual(await evaluateMatcherPreview("unrecognized",opts), {status:"unavailable"});
  assert.equal(calls, 0);
});

test("preview sends only controlled fields and accepts only a listed candidate", async () => {
  const result = await evaluateMatcherPreview("expanded", {key:"placeholder", transport:async (url,init) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(init.body);
    assert.equal(body.store, false);
    assert.equal(body.model, "gpt-6-luna");
    assert.deepEqual(Object.keys(JSON.parse(body.input)), ["name","unit","candidates"]);
    return model("c2");
  }});
  assert.deepEqual(result, {status:"suggestion",name:"มะเขือเทศราชินี"});
});

test("missing key, provider error and out-of-list handle do not fabricate a suggestion", async () => {
  assert.deepEqual(await evaluateMatcherPreview("typo",{}), {status:"unavailable"});
  const run = transport => evaluateMatcherPreview("typo",{key:"placeholder",transport});
  assert.deepEqual(await run(async () => model("c2")), {status:"unavailable"});
  assert.deepEqual(await run(async () => model(null)), {status:"review"});
  assert.deepEqual(await run(async () => new Response("",{status:403})), {status:"unavailable"});
});
