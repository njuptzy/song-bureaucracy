import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExternalEndpointGroups } from '../../src/institution-evolution/external_endpoints.js';
import { projectInstitutionScope } from '../../src/institution-evolution/institution_scope.js';

const org = (id, title, scopeRole) => ({ id, title, scopeRole, intervals: [] });
const link = (id, source, target) => ({ id, source, target, kind: 'unclassified', moment: null });
const fixture = () => ({
  orgs: [org(60, '中书门下', 'root'), org(96, '舍人院', 'descendant')],
  externalOrgs: [org(97, '中书后省', 'related'), org(845, '中书省', 'related')],
  allLinks: [link(142, 96, 97)],
  relationEvidence: { R142: { quotation: '元丰新官制，废舍人院，改为中书后省。' } },
});

test('舍人院 keeps an external successor entry without manufacturing a strip, date or type', () => {
  const data = fixture(), before = JSON.stringify(data);
  const groups = buildExternalEndpointGroups(data), entry = groups.get(96)[0];
  assert.equal(entry.externalId, 97);
  assert.equal(entry.externalTitle, '中书后省');
  assert.equal(entry.direction, 'outgoing');
  assert.equal(entry.relation, data.allLinks[0]);
  assert.equal(entry.evidence, data.relationEvidence.R142);
  assert.equal(entry.relation.kind, 'unclassified');
  assert.equal(entry.relation.moment, null);
  assert.equal('moment' in entry, false);
  assert.equal(groups.has(97), false);
  assert.equal(JSON.stringify(data), before);
});

test('incoming records belong to their visible target without reversing source and target', () => {
  const data = fixture(); data.allLinks = [link(8, 845, 96)];
  const entry = buildExternalEndpointGroups(data).get(96)[0];
  assert.equal(entry.direction, 'incoming');
  assert.equal(entry.source, 845); assert.equal(entry.target, 96);
  assert.equal(entry.externalTitle, '中书省');
});

test('all links survive renderer filtering; internal and wholly external links do not create entries', () => {
  const data = fixture(); data.links = [];
  data.allLinks.push(link(1, 60, 96), link(2, 97, 845), link(3, 96, 999));
  assert.deepEqual([...buildExternalEndpointGroups(data).keys()], [96]);
  assert.equal(buildExternalEndpointGroups(data).get(96).length, 1);
});

test('duplicates are removed per branch; multiple endpoints and different evidence records remain', () => {
  const data = fixture();
  data.allLinks.push({ ...data.allLinks[0] }, link(142, 96, 845), link(143, 96, 97));
  assert.deepEqual(buildExternalEndpointGroups(data).get(96).map(e => [e.id, e.externalId]),
    [[142, 97], [142, 845], [143, 97]]);
});

test('omitted external strips retain evidence entries; invalid IDs are not invented', () => {
  const data = fixture(); data.externalOrgs[0].displayOmission = { status: 'outside_range' };
  data.allLinks.push({ source: 96, target: 97 }, link(5, null, 97), link(6, 96, null), link(0, 96, 97));
  assert.equal(buildExternalEndpointGroups(data).get(96).length, 1);
});

test('scope projection works for arbitrary institutions and retains original hierarchy membership', () => {
  const original = { orgs: [org(100, '甲', 'root'), org(200, '乙', 'descendant'), org(300, '丙', 'related')],
    links: [link(456, '200', '300')], staff: [] };
  const projected = projectInstitutionScope(original);
  const groups = buildExternalEndpointGroups(projected);
  assert.equal(groups.get(200)[0].externalTitle, '丙');
  assert.deepEqual(projected.orgs.map(o => o.id), [100, 200]);
  assert.equal(groups.get(200)[0].evidence, original.links[0]);
  assert.deepEqual(buildExternalEndpointGroups({}), new Map());
});
