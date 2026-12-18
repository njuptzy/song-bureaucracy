import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveEventChangeTypes, resolveLinkChangeType } from "../../src/institution_evolution/evolution_encoding.js";
import { EVOLUTION_RULES, resolveEvolutionRule } from "../../src/institution_evolution/evolution_rules.js";
import { renameIdentity } from "../../src/institution_evolution/relation_graph.js";

test("编号及中文名称与图 4（25 细类编码图谱）的小格逐项对应", () => {
  const figure = readFileSync(new URL("../../../../doc/宋代官制可视化/assets/fig05_25_subtypes_encoding.svg", import.meta.url), "utf8");
  const captions = [...figure.matchAll(/<text\b[^>]*>([^<]+)<\/text>/g)].map(match => match[1]);
  assert.equal(Object.keys(EVOLUTION_RULES).length, 25);
  for (const rule of Object.values(EVOLUTION_RULES)) {
    const n = String(rule.code).padStart(2, "0");
    assert.ok(captions.includes(n) || captions.includes(n + "a"), n);
  }
  assert.equal(resolveLinkChangeType({ subtypeCode: 13, changeType: "名存实废" }), "control_unspecified");
  assert.deepEqual(resolveEventChangeTypes({ changeType: "名存实废" }), ["nominal"]);
});

test("同一事件保留改名、职事移交与共掌的不同编码；只有粗类时保留未细分", () => {
  const record = { atomicOperations: [
    { subtypeCode: 22 },
    { subtypeCode: 15, subtypeLabel: "机构职事移交" },
    { subtypeCode: 15, subtypeLabel: "机构同期共掌" },
  ] };
  assert.deepEqual(resolveEventChangeTypes(record), ["rename", "duty_transfer", "duty_shared"]);
  assert.equal(resolveEvolutionRule({ subtypeCode: 15 }).kind, "duty_coordination");
  assert.equal(resolveEvolutionRule({ subtypeCode: 15, payload: { is_shared: false } }).label, "机构职事移交");
  assert.equal(resolveEvolutionRule({ subtypeCode: 15, payload: { is_shared: true } }).label, "机构同期共掌");
  assert.equal(resolveEvolutionRule({ subtypeCode: 17, subtypeLabel: "官职职事移交" }).label, "官职职事移交");
  assert.equal(resolveEvolutionRule({ subtypeCode: 17, subtypeLabel: "官职同期共掌" }).label, "官职同期共掌");
  assert.equal(resolveEvolutionRule({ subtypeCode: 13 }).kind, "control_unspecified");
  assert.equal(resolveEvolutionRule({ subtypeCode: 13, subtypeLabel: "机构兼管", op: "Detach" }).variant, "concurrent_detach");
  assert.equal(resolveEvolutionRule({ subtypeCode: 24, subtypeLabel: "定额方式变化" }).variant, "quota_regime");
  assert.equal(resolveEvolutionRule({ subtypeCode: 25, subVariant: "25a_grade" }).variant, "grade");
  assert.equal(resolveEvolutionRule({ subtypeCode: 25, subVariant: "25b_nature" }).variant, "nature");
});

test("即使旧类型标为 rename，明确的并入既有机构仍保留独立主体", () => {
  const orgs = [
    { id: 1, intervals: [{ start: 1000, end: 1010 }] },
    { id: 2, intervals: [{ start: 1010, end: 1050 }] },
  ];
  const edge = { source: 1, target: 2, kind: "rename", temporalStatus: "exact", sourceMoment: 1010, targetMoment: 1010 };
  const identify = subtypeCode => renameIdentity({}, orgs, [{ ...edge, subtypeCode }]);
  assert.equal(identify(22)(1), identify(22)(2));
  assert.notEqual(identify(7)(1), identify(7)(2));
});
