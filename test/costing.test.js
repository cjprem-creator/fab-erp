const test = require('node:test');
const assert = require('node:assert/strict');
const Costing = require('../public/costing.js');

// AP04655 from the MRPeasy screenshots.
// Zinc sheet 2.5 x 107.304 = 268.26.
// Folding 220 min and 85 min at $120/h = 440 fixed and 170 variable.
// Assembly 1 min and 10 min at $90/h = 1.50 and 15.
// MIG 30 min and 460 min at $100/h = 50 and 766.67.
// Grinding 1 min and 60 min at $90/h = 1.50 and 90.
// Laser and nutserts are subcontract direct costs (100 and 10) with no time.
const groups = {
  1: { id: 1, type: 'subcontract', hourly_rate: 0, laser: true },
  2: { id: 2, type: 'in-house', hourly_rate: 120 },
  3: { id: 3, type: 'subcontract', hourly_rate: 0 },
  4: { id: 4, type: 'in-house', hourly_rate: 90 },
  5: { id: 5, type: 'in-house', hourly_rate: 100 },
  6: { id: 6, type: 'in-house', hourly_rate: 90 },
};

const routingLines = [
  { workstation_group_id: 1, description: '16MM ZA AND 3MM GAL', setup_min: 0, cycle_min: 0, fixed_cost: 0, variable_cost: 100, fixed_override: false, variable_override: true },
  { workstation_group_id: 2, description: '', setup_min: 220, cycle_min: 85, fixed_override: false, variable_override: false },
  { workstation_group_id: 3, description: 'nutserts', setup_min: 0, cycle_min: 0, fixed_cost: 0, variable_cost: 10, fixed_override: false, variable_override: true },
  { workstation_group_id: 4, description: 'NUTSERTS ONLY ON FLOOR', setup_min: 1, cycle_min: 10, fixed_override: false, variable_override: false },
  { workstation_group_id: 5, description: 'weld + Grind', setup_min: 30, cycle_min: 460, fixed_override: false, variable_override: false },
  { workstation_group_id: 6, description: '', setup_min: 1, cycle_min: 60, fixed_override: false, variable_override: false },
];

const bomLines = [{ stock_id: 1, quantity: 2.5, fixed_quantity: 0 }];
const stock = { 1: { id: 1, cost: 107.304 } };

function costAt(qty, pricing) {
  return Costing.quoteLineCost({
    bomLines,
    routingLines,
    stockById: stock,
    groupsById: groups,
    qty,
    otherFixed: 0,
    otherVariable: 0,
    pricing: pricing || { pricing_mode: 'markup', markup_pct: 0 },
  });
}

test('operation costs follow the workstation hourly rate', () => {
  const folding = Costing.operationCost(routingLines[1], groups[2]);
  assert.equal(folding.fixed, 440);
  assert.equal(folding.variable, 170);
  const mig = Costing.operationCost(routingLines[4], groups[5]);
  assert.equal(mig.fixed, 50);
  assert.equal(mig.variable, 766.67);
  const assembly = Costing.operationCost(routingLines[3], groups[4]);
  assert.equal(assembly.fixed, 1.5);
  assert.equal(assembly.variable, 15);
  const grind = Costing.operationCost(routingLines[5], groups[6]);
  assert.equal(grind.fixed, 1.5);
  assert.equal(grind.variable, 90);
  const laser = Costing.operationCost(routingLines[0], groups[1]);
  assert.equal(laser.variable, 100);
  assert.equal(laser.fixed, 0);
  assert.equal(laser.type, 'subcontract');
});

test('AP04655 net cost at qty 1 matches the item card', () => {
  const cost = costAt(1);
  assert.equal(cost.material, 268.26);
  assert.equal(cost.labour, 1041.67);
  assert.equal(cost.subcontract, 110);
  assert.equal(cost.setup, 493);
  assert.equal(cost.unitCost, 1912.93);
  assert.equal(cost.bomCost, 268.26);
  assert.equal(cost.routingCost, 1644.67);
  assert.equal(cost.routingMinutes, 867);
  assert.equal(Costing.round2(cost.bomCost + cost.routingCost), 1912.93);
  assert.equal(Costing.round2(cost.material + cost.labour + cost.subcontract + cost.setup), 1912.93);
  assert.equal(cost.unitPrice, 1912.93);
  assert.equal(cost.lineTotal, 1912.93);
});

test('setup is amortised across the quote quantity', () => {
  const cost = costAt(2);
  assert.equal(cost.material, 268.26);
  assert.equal(cost.labour, 1041.67);
  assert.equal(cost.subcontract, 110);
  assert.equal(cost.setup, 246.5);
  assert.equal(cost.unitCost, 1666.43);
  assert.equal(cost.routingCost, 2796.34);
  assert.equal(cost.totalCost, 3332.86);
});

test('fixed BOM quantity is consumed once, not per parent unit', () => {
  const cost = Costing.quoteLineCost({
    bomLines: [{ stock_id: 1, quantity: 1, fixed_quantity: 4 }],
    routingLines: [],
    stockById: { 1: { cost: 10 } },
    groupsById: {},
    qty: 2,
    pricing: { pricing_mode: 'markup', markup_pct: 0 },
  });
  assert.equal(cost.bomCost, 60);
  assert.equal(cost.material, 30);
  assert.equal(cost.unitCost, 30);
});

test('a document adds 10 percent GST to the ex-GST line totals', () => {
  const totals = Costing.documentTotals([100, 50.5]);
  assert.equal(totals.subtotal, 150.5);
  assert.equal(totals.gst, 15.05);
  assert.equal(totals.total, 165.55);
  assert.equal(totals.rate, 0.1);
  const empty = Costing.documentTotals([]);
  assert.equal(empty.subtotal, 0);
  assert.equal(empty.gst, 0);
  assert.equal(empty.total, 0);
});

test('markup and margin both price the same unit cost', () => {
  const markup = costAt(1, { pricing_mode: 'markup', markup_pct: 20 });
  assert.equal(markup.unitPrice, 2295.52);
  assert.equal(markup.lineTotal, 2295.52);
  const margin = costAt(1, { pricing_mode: 'margin', margin_pct: 20 });
  assert.equal(margin.unitPrice, 2391.16);
  const manual = costAt(1, { pricing_mode: 'manual', unit_price: 2500 });
  assert.equal(manual.unitPrice, 2500);
  assert.equal(manual.markup_pct, 30.69);
});

test('a direct cost override is kept when the rate would say otherwise', () => {
  const cost = Costing.operationCost(
    { setup_min: 60, cycle_min: 60, fixed_cost: 15, variable_cost: 10, fixed_override: true, variable_override: true },
    { type: 'in-house', hourly_rate: 120 }
  );
  assert.equal(cost.computedFixed, 120);
  assert.equal(cost.computedVariable, 120);
  assert.equal(cost.fixed, 15);
  assert.equal(cost.variable, 10);
});

test('routing cost at a quantity is fixed plus variable times quantity', () => {
  const cost = Costing.quoteLineCost({
    bomLines: [],
    routingLines: [{ workstation_group_id: 2, setup_min: 220, cycle_min: 85, fixed_override: false, variable_override: false }],
    stockById: {},
    groupsById: groups,
    qty: 4,
    pricing: { pricing_mode: 'markup', markup_pct: 0 },
  });
  assert.equal(cost.routingFixed, 440);
  assert.equal(cost.routingVariable, 170);
  assert.equal(cost.routingCost, 1120);
  assert.equal(cost.setup, 110);
  assert.equal(cost.unitCost, 280);
  assert.equal(cost.totalCost, 1120);
});

test('other fixed and variable costs join setup and labour', () => {
  const cost = Costing.quoteLineCost({
    bomLines: [],
    routingLines: [],
    stockById: {},
    groupsById: {},
    qty: 2,
    otherFixed: 50,
    otherVariable: 8,
    pricing: { pricing_mode: 'markup', markup_pct: 0 },
  });
  assert.equal(cost.setup, 25);
  assert.equal(cost.labour, 8);
  assert.equal(cost.unitCost, 33);
  assert.equal(cost.routingCost, 66);
});

test('selling price tier uses the highest qualifying minimum quantity', () => {
  const prices = [{ min_qty: 0, price: 100 }, { min_qty: 10, price: 80 }, { min_qty: 50, price: null }];
  assert.equal(Costing.sellingPriceForQty(prices, 1), 100);
  assert.equal(Costing.sellingPriceForQty(prices, 10), 80);
  assert.equal(Costing.sellingPriceForQty(prices, 80), 80);
});

test('a material uses its stock cost until a supplier price exists', () => {
  const plain = Costing.quoteLineCost({
    bomLines: [{ stock_id: 1, quantity: 2, fixed_quantity: 0 }],
    routingLines: [],
    stockById: { 1: { id: 1, cost: 10, suppliers: [] } },
    groupsById: {},
    qty: 1,
    pricing: { pricing_mode: 'markup', markup_pct: 0 },
  });
  assert.equal(plain.material, 20);
  assert.equal(plain.materials[0].source, 'stock');

  const priced = Costing.quoteLineCost({
    bomLines: [{ stock_id: 1, quantity: 2, fixed_quantity: 0 }],
    routingLines: [],
    stockById: {
      1: {
        id: 1,
        cost: 10,
        suppliers: [
          { id: 1, supplier_id: 7, price: 8, lead_time_days: 2 },
          { id: 2, supplier_id: 8, price: 8, lead_time_days: 5 },
          { id: 3, supplier_id: 9, price: 9, lead_time_days: 1 },
        ],
      },
    },
    groupsById: {},
    qty: 1,
    pricing: { pricing_mode: 'markup', markup_pct: 0 },
  });
  assert.equal(priced.material, 16);
  assert.equal(priced.materials[0].source, 'supplier');
  assert.equal(priced.materials[0].supplier_id, 7);
  const best = Costing.cheapestSupplier(priced && {
    suppliers: [
      { id: 2, supplier_id: 8, price: 4, lead_time_days: 9 },
      { id: 1, supplier_id: 7, price: 4, lead_time_days: 3 },
    ],
  });
  assert.equal(best.supplier_id, 7);
});

test('AP Laser estimate uses the laser rate, feed, utilisation and setup fee', () => {
  const estimate = Costing.apLaserEstimate({
    cutLengthMm: 3000,
    pierces: 10,
    feedMmPerMin: 3000,
    pierceSeconds: 1,
    rates: { laserRate: 2.2, setupFee: 80, utilisation: 0.78 },
  });
  assert.equal(estimate.fixed, 80);
  assert.equal(estimate.variable, 3.19);
  assert.equal(estimate.cycleMin, 1.45);
});
