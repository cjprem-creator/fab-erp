// Shared by the browser and the server. Quote cost rolls up the way MRPeasy does:
// material from the BOM, operation cost from the routing, net = material + routing.
// In-house fixed cost = setup minutes / 60 * hourly rate.
// In-house variable cost = cycle minutes / 60 * hourly rate (one unit).
// Subcontract lines keep a direct cost (usually with zero time) when overridden.
// At quantity Q the routing costs fixed + variable * Q, so setup is amortised as fixed / Q.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.Costing = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function round2(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return 0;
    return Math.round(x * 100 + (x >= 0 ? 1e-8 : -1e-8)) / 100;
  }

  function documentTotals(amounts) {
    const subtotal = round2((amounts || []).reduce((sum, value) => sum + num(value), 0));
    const gst = round2(subtotal * 0.1);
    return { subtotal, gst, total: round2(subtotal + gst), rate: 0.1 };
  }

  function lookup(map, id) {
    if (!map || id == null || id === '') return null;
    return map[id] || map[String(id)] || map[Number(id)] || null;
  }

  function operationCost(line, group) {
    const row = line || {};
    const rate = num(group && group.hourly_rate);
    const setupMin = num(row.setup_min);
    const cycleMin = num(row.cycle_min);
    const type = String((group && group.type) || '').toLowerCase() === 'subcontract' ? 'subcontract' : 'in-house';
    const computedFixed = round2((setupMin / 60) * rate);
    const computedVariable = round2((cycleMin / 60) * rate);
    const fixed = row.fixed_override ? round2(row.fixed_cost) : computedFixed;
    const baseVariable = row.variable_override ? round2(row.variable_cost) : computedVariable;
    const piece = row.piece_payment == null || row.piece_payment === '' ? 0 : round2(row.piece_payment);
    return {
      type,
      setupMin,
      cycleMin,
      minutes: round2(setupMin + cycleMin),
      computedFixed,
      computedVariable,
      fixed,
      variable: round2(baseVariable + piece),
      hourlyRate: rate,
    };
  }

  function priceLine(unitCost, pricing) {
    const cost = round2(unitCost);
    const mode = (pricing && (pricing.pricing_mode || pricing.mode)) || 'markup';
    if (mode === 'manual') {
      const sell = Math.max(0, round2(pricing && pricing.unit_price));
      const markup = cost ? round2((sell / cost - 1) * 100) : 0;
      const margin = sell ? round2((sell - cost) / sell * 100) : 0;
      return { unitPrice: sell, markup_pct: markup, margin_pct: margin, mode: 'manual' };
    }
    if (mode === 'margin') {
      let m = num(pricing && pricing.margin_pct);
      if (m >= 100) m = 99.99;
      if (m < -1000) m = -1000;
      m = round2(m);
      const sell = round2(cost / (1 - m / 100));
      const markup = cost ? round2((sell / cost - 1) * 100) : 0;
      return { unitPrice: sell, markup_pct: markup, margin_pct: m, mode: 'margin' };
    }
    let mu = num(pricing && pricing.markup_pct);
    if (mu < -100) mu = -100;
    mu = round2(mu);
    const sell = round2(cost * (1 + mu / 100));
    const margin = sell ? round2((sell - cost) / sell * 100) : 0;
    return { unitPrice: sell, markup_pct: mu, margin_pct: margin, mode: 'markup' };
  }

  // Highest min qty that is still <= the line qty, with a price filled in.
  function sellingPriceForQty(prices, qty) {
    let best = null;
    for (const tier of prices || []) {
      if (!tier || tier.price == null || tier.price === '' || !Number.isFinite(Number(tier.price))) continue;
      const min = tier.min_qty == null || tier.min_qty === '' ? 0 : num(tier.min_qty);
      if (num(qty) + 1e-9 >= min && (best == null || min >= best.min)) best = { min, price: round2(tier.price) };
    }
    return best ? best.price : null;
  }

  function leadDays(offer) {
    if (!offer || offer.lead_time_days == null || offer.lead_time_days === '') return Infinity;
    const days = Number(offer.lead_time_days);
    return Number.isFinite(days) ? days : Infinity;
  }

  // Lowest unit price. Equal prices keep the shorter lead time.
  function cheapestSupplier(stock) {
    const offers = ((stock && stock.suppliers) || []).filter(row => row && row.price != null && row.price !== '' && Number.isFinite(Number(row.price)));
    if (!offers.length) return null;
    return offers.slice().sort((a, b) => {
      const price = num(a.price) - num(b.price);
      if (Math.abs(price) > 1e-9) return price;
      const lead = leadDays(a) - leadDays(b);
      if (lead) return lead;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    })[0];
  }

  function materialUnitCost(stock) {
    const best = cheapestSupplier(stock);
    if (best) return { unitCost: num(best.price), source: 'supplier', supplier_id: Number(best.supplier_id) || null };
    return { unitCost: stock ? num(stock.cost) : 0, source: 'stock', supplier_id: null };
  }

  function quoteLineCost(input) {
    const src = input || {};
    const qtyNum = Number(src.qty);
    const qty = Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : 0;
    const billQty = qty > 0 ? qty : 1;
    const stockById = src.stockById || {};
    const groupsById = src.groupsById || {};
    const bomLines = Array.isArray(src.bomLines) ? src.bomLines : [];
    const routingLines = Array.isArray(src.routingLines) ? src.routingLines : [];

    let rawMaterial = 0;
    const materials = bomLines.map((line, index) => {
      const stock = lookup(stockById, line && line.stock_id);
      const priced = materialUnitCost(stock);
      const unitCost = priced.unitCost;
      const per = num(line && line.quantity);
      const fixed = num(line && line.fixed_quantity);
      const extended = (per * billQty + fixed) * unitCost;
      rawMaterial += extended;
      return {
        index,
        stock_id: line && line.stock_id,
        unitCost,
        source: priced.source,
        supplier_id: priced.supplier_id,
        per,
        fixed,
        lineTotal: round2(extended),
      };
    });

    let fixedIn = 0;
    let varIn = 0;
    let fixedSub = 0;
    let varSub = 0;
    let minutes = 0;
    const operations = routingLines.map((line, index) => {
      const group = lookup(groupsById, line && line.workstation_group_id);
      const op = operationCost(line || {}, group);
      minutes += op.setupMin + op.cycleMin;
      if (op.type === 'subcontract') {
        fixedSub += op.fixed;
        varSub += op.variable;
      } else {
        fixedIn += op.fixed;
        varIn += op.variable;
      }
      return Object.assign({ index, workstation_group_id: line && line.workstation_group_id, description: (line && line.description) || '' }, op);
    });

    fixedIn += num(src.otherFixed);
    varIn += num(src.otherVariable);

    const material = round2(rawMaterial / billQty);
    const labour = round2(varIn);
    const subcontract = round2(varSub + fixedSub / billQty);
    const setup = round2(fixedIn / billQty);
    const unitCost = round2(material + labour + subcontract + setup);
    const priced = priceLine(unitCost, src.pricing || {});
    const routingFixed = round2(fixedIn + fixedSub);
    const routingVariable = round2(varIn + varSub);

    return {
      qty,
      material,
      labour,
      subcontract,
      setup,
      unitCost,
      totalCost: qty > 0 ? round2(unitCost * qty) : 0,
      unitPrice: priced.unitPrice,
      lineTotal: qty > 0 ? round2(priced.unitPrice * qty) : 0,
      markup_pct: priced.markup_pct,
      margin_pct: priced.margin_pct,
      pricing_mode: priced.mode,
      bomCost: round2(rawMaterial),
      routingCost: round2(routingFixed + routingVariable * billQty),
      routingMinutes: round2(minutes),
      routingFixed,
      routingVariable,
      materials,
      operations,
    };
  }

  // Optional helper for the Aston Laser workstation. Uses the Rates screen:
  // laser $/min, setup fee, utilisation, plus a feed (mm/min) and pierce time.
  // Minutes = (cut length / feed) / utilisation + pierces * pierce seconds / 60.
  // Variable cost = those minutes * laser rate. Fixed cost = setup fee.
  // This is an estimate the user applies onto a routing line; it does not run by itself.
  function apLaserEstimate(input) {
    const src = input || {};
    const rates = src.rates || {};
    const laserPerMin = num(rates.laserRate != null ? rates.laserRate : 2.2);
    const setupFee = num(rates.setupFee != null ? rates.setupFee : 80);
    let utilisation = num(rates.utilisation != null ? rates.utilisation : 0.78);
    if (utilisation <= 0 || utilisation > 1) utilisation = 1;
    const feed = num(src.feedMmPerMin != null ? src.feedMmPerMin : (rates.laserFeed != null ? rates.laserFeed : 3000)) || 3000;
    const pierceSec = num(src.pierceSeconds != null ? src.pierceSeconds : (rates.pierceSeconds != null ? rates.pierceSeconds : 1));
    const cutMin = num(src.cutLengthMm) / feed / utilisation;
    const pierceMin = num(src.pierces) * pierceSec / 60;
    const cycleMin = round2(cutMin + pierceMin);
    return {
      cycleMin,
      cutMin: round2(cutMin),
      pierceMin: round2(pierceMin),
      fixed: round2(setupFee),
      variable: round2(cycleMin * laserPerMin),
      laserPerMin,
      utilisation,
      feed,
    };
  }

  return {
    round2,
    documentTotals,
    operationCost,
    priceLine,
    quoteLineCost,
    cheapestSupplier,
    materialUnitCost,
    sellingPriceForQty,
    apLaserEstimate,
  };
});
