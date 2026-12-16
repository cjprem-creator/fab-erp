const test = require('node:test');
const assert = require('node:assert/strict');
const { syncPartDocuments } = require('../lib/records');

test('BOM and routing numbers follow the part number', () => {
  const data = {
    parts: [{ id: 1, number: 'AP04655', bom_id: 11, routing_id: 21 }],
    boms: [
      { id: 10, number: 'BOM03982', part_id: 1 },
      { id: 11, number: 'BOM04000', part_id: 1 },
    ],
    routings: [
      { id: 20, number: 'R03988', part_id: 1 },
      { id: 21, number: 'R04000', part_id: 1 },
    ],
  };
  syncPartDocuments(data, data.parts[0]);
  assert.equal(data.boms.find(row => row.id === 11).number, 'BOM-AP04655');
  assert.equal(data.boms.find(row => row.id === 10).number, 'BOM-AP04655-2');
  assert.equal(data.routings.find(row => row.id === 21).number, 'RT-AP04655');
  assert.equal(data.routings.find(row => row.id === 20).number, 'RT-AP04655-2');
  syncPartDocuments(data, data.parts[0]);
  assert.equal(data.boms.find(row => row.id === 11).number, 'BOM-AP04655');
  assert.equal(data.routings.find(row => row.id === 20).number, 'RT-AP04655-2');
});

test('a taken suffix is skipped so numbers stay unique', () => {
  const data = {
    parts: [
      { id: 1, number: 'AP04655', bom_id: 10, routing_id: 20 },
      { id: 2, number: 'AP04655-2', bom_id: 12, routing_id: 22 },
    ],
    boms: [
      { id: 10, number: 'old-a', part_id: 1 },
      { id: 11, number: 'old-b', part_id: 1 },
      { id: 12, number: 'BOM-AP04655-2', part_id: 2 },
    ],
    routings: [
      { id: 20, number: 'old-r', part_id: 1 },
      { id: 21, number: 'old-r2', part_id: 1 },
      { id: 22, number: 'RT-AP04655-2', part_id: 2 },
    ],
  };
  syncPartDocuments(data, data.parts[0]);
  assert.equal(data.boms.find(row => row.id === 10).number, 'BOM-AP04655');
  assert.equal(data.boms.find(row => row.id === 11).number, 'BOM-AP04655-3');
  assert.equal(data.routings.find(row => row.id === 21).number, 'RT-AP04655-3');
  assert.equal(data.boms.find(row => row.id === 12).number, 'BOM-AP04655-2');
});

test('renaming the part rewrites every BOM and routing that belongs to it', () => {
  const data = {
    parts: [{ id: 1, number: 'AP09999', bom_id: 10, routing_id: 20 }],
    boms: [
      { id: 10, number: 'BOM-AP04655', part_id: 1 },
      { id: 11, number: 'BOM-AP04655-2', part_id: 1 },
    ],
    routings: [{ id: 20, number: 'RT-AP04655', part_id: 1 }],
  };
  syncPartDocuments(data, data.parts[0]);
  assert.equal(data.boms.find(row => row.id === 10).number, 'BOM-AP09999');
  assert.equal(data.boms.find(row => row.id === 11).number, 'BOM-AP09999-2');
  assert.equal(data.routings[0].number, 'RT-AP09999');
});
