import { test, expect } from "bun:test";
import { rankProductWords, type MatchingCatalogEntry } from "./product-word-matching";
import { adviseProductMatch } from "./product-matching-advice";

const catalog: MatchingCatalogEntry[] = [
  { id: "syn-a", name: "ผลไม้สมมติอรุณ", unit: "โล", category: "ผลไม้", aliases: ["อรุณสมมติ"] },
  { id: "syn-b", name: "ผลไม้สมมติจันทร์", unit: "โล", category: "ผลไม้" },
  { id: "syn-c", name: "ผลไม้สมมติอรุณ", unit: "ลูก", category: "ผลไม้" },
];
test("actual ranker exact and approved alias reach advice without provider", async () => {
  let calls = 0;
  for (const name of ["ผลไม้สมมติอรุณ", "อรุณสมมติ"]) {
    const ranking = rankProductWords({name, unit:"โล", category:"ผลไม้"}, catalog);
    expect(ranking.status).toBe("exact");
    expect(ranking.candidates[0]?.score).toBe(100);
    const result = await adviseProductMatch(ranking, {enabled:true,environment:"synthetic",provider:()=>{calls++;return null;}});
    expect(result.decision).toBe("exact_known");
    expect(result.candidateId).toBe("syn-a");
  }
  expect(calls).toBe(0);
});
test("actual fuzzy ranking is accepted and remains human review, without AI by default", async () => {
  const ranking = rankProductWords({name:"syntheticfrut",unit:"kg"}, [{id:"syn-1",name:"syntheticfruit",unit:"kg",category:"fruit"}]);
  expect(ranking.status).toBe("review");
  expect(ranking.candidates[0]?.score).toBeGreaterThanOrEqual(60);
  const result = await adviseProductMatch(ranking);
  expect(result.reason).not.toBe("invalid_input");
  expect(result.decision).toBe("suggested");
  expect(result.candidateId).toBe("syn-1");
  expect(result.needsHumanReview).toBe(true);
});
test("actual exact-name conflict abstains, and wrong units cannot match", async () => {
  const conflict = rankProductWords({name:"ผลไม้สมมติอรุณ",unit:"โล"}, [...catalog,{id:"syn-conflict",name:"ผลไม้สมมติอรุณ",unit:"โล",category:"ผลไม้"}]);
  expect(conflict.status).toBe("review");
  const result=await adviseProductMatch(conflict);
  expect(result.decision).toBe("abstain");
  expect(result.reason).toBe("ambiguous");
  const wrongUnit=rankProductWords({name:"ผลไม้สมมติอรุณ",unit:"หวี"},catalog);
  expect(wrongUnit.status).toBe("no_match");
  expect((await adviseProductMatch(wrongUnit)).candidateId).toBeNull();
});
test("synthetic provider receives no local catalog strings and cannot override a clear leader",async()=>{
  const ranking=rankProductWords({name:"syntheticfrut",unit:"kg"},[{id:"syn-1",name:"syntheticfruit",unit:"kg",category:"fruit"}]);
  let calls=0;
  const result=await adviseProductMatch(ranking,{enabled:true,environment:"synthetic",provider:(input: any)=>{
    calls++;
    expect(JSON.stringify(input)).not.toMatch(/syntheticfruit|syn-1|"kg"|"fruit"/);
    return {candidateId:input.candidates[0].id};
  }});
  expect(calls).toBe(1);
  expect(result.candidateId).toBe("syn-1");
  expect(result.needsHumanReview).toBe(true);
});
