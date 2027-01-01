/**
 * Pure domain calculations, cloning, baseline snapshots, and diffing.
 * Zero DOM dependencies and zero side-effect mutations of input objects.
 */

import {
  round2,
  round4,
  fmtMoney,
  getPackageToken,
  normalizeIncExcItems,
  hasMeaningfulProducts,
  deepFreeze,
  isOriginalEntry
} from "./utils.js";

/**
 * Matches the existing Cloudflare Worker / estimator app pricing formula:
 * - "markup" (current default): profit = cost * (pct / 100), sales = cost + profit
 * - "margin" (true gross margin): sales = cost / (1 - pct / 100), profit = sales - cost
 * Flip this single constant ONLY when the backend / estimating app uses the same formula.
 */
export const PRICING_MODE = "markup";

export function clampMarginPct(val) {
  return Math.min(99, Math.max(0, Number(val) || 0));
}

export function computeOrderQty(takeoffQty, moqBoxMultiple) {
  const takeoff = Math.max(0, Number(takeoffQty) || 0);
  const box = Math.max(0, Number(moqBoxMultiple) || 0);
  if (box <= 1e-9 || takeoff <= 1e-9) return round4(takeoff);
  const boxesNeeded = Math.max(1, Math.ceil((takeoff / box) - 1e-9));
  return round4(boxesNeeded * box);
}

export function computeAddOnCost(addOn, parentCost) {
  const calcMode = String(addOn?.calcMode || addOn?.CalcMode || "");
  const qtyRule = String(addOn?.qtyRule || addOn?.QtyRule || "");
  const ruleVal = Number(addOn?.ruleValue ?? addOn?.RuleValue ?? 0) || 0;
  const isTariff = Boolean(addOn?.isTariff) ||
    calcMode === "TariffPercent" ||
    qtyRule.trim().toLowerCase() === "tariffs";

  if (isTariff) {
    return round2(Math.max(0, parentCost) * (Math.max(0, ruleVal) / 100));
  }

  const qty = Math.max(0, Number(addOn?.qty ?? addOn?.Qty ?? 0) || 0);
  const rate = Math.max(0, Number(addOn?.unitCostRate ?? addOn?.UnitCostRate ?? 0) || 0);
  return round2(qty * rate);
}

export function lineSales(cost, pctFraction, isTariff) {
  const c = round2(cost);
  if (isTariff || pctFraction <= 0) return c;
  if (PRICING_MODE === "margin") {
    return round2(c / (1 - Math.min(0.99, pctFraction)));
  }
  return round2(c + round2(c * pctFraction));
}

export function lineProfit(cost, pctFraction, isTariff) {
  const c = round2(cost);
  if (isTariff || pctFraction <= 0) return 0;
  if (PRICING_MODE === "margin") {
    return round2(lineSales(c, pctFraction, false) - c);
  }
  return round2(c * pctFraction);
}

/**
 * Pure totals calculator — never mutates product or add-on objects.
 */
export function computeTotals(session, marginPct) {
  const m = clampMarginPct(marginPct);
  const frac = m / 100;

  let totalCost = 0;
  let totalProfit = 0;
  let totalSales = 0;

  const productSummaries = (session?.products || []).map(p => {
    const parentCost = round2(Number(p.parentCost) || 0);
    const parentProfit = lineProfit(parentCost, frac, false);
    const parentSales = lineSales(parentCost, frac, false);

    let addOnCost = 0;
    let addOnProfit = 0;
    let addOnSales = 0;

    const addOnLines = (p.addOns || []).map(a => {
      const c = computeAddOnCost(a, parentCost);
      const profit = lineProfit(c, frac, a.isTariff);
      const sales = lineSales(c, frac, a.isTariff);
      addOnCost += c;
      addOnProfit += profit;
      addOnSales += sales;
      return { id: a.id, cost: c, profit, sales };
    });

    const pCost = round2(parentCost + addOnCost);
    const pProfit = round2(parentProfit + addOnProfit);
    const pSales = round2(parentSales + addOnSales);

    totalCost += pCost;
    totalProfit += pProfit;
    totalSales += pSales;

    return { productId: p.id, parentCost, parentProfit, parentSales, pCost, pProfit, pSales, addOnLines };
  });

  return {
    marginPct: m,
    totalCost: round2(totalCost),
    totalProfit: round2(totalProfit),
    totalSales: round2(totalSales),
    productSummaries
  };
}

export function recalcProductMetrics(product) {
  const netArea = Math.max(0, Number(product.netArea) || 0);
  const wasteRatio = Math.min(0.99, Math.max(0, Number(product.wasteRatio) || 0));
  const moq = Math.max(0, Number(product.moqBoxMultiple) || 0);
  const rate = Math.max(0, Number(product.supplyUnitCostRate) || 0);

  // Additive waste convention: Net Area -> Takeoff Qty -> Order Qty -> Parent Cost
  const takeoffQty = round4(netArea * (1 + wasteRatio));
  const orderQty = computeOrderQty(takeoffQty, moq);
  const parentCost = round2(orderQty * rate);

  product.netArea = netArea;
  product.wasteRatio = wasteRatio;
  product.takeoffQty = takeoffQty;
  product.orderQty = orderQty;
  product.parentCost = parentCost;

  (product.addOns || []).forEach(a => {
    a.cost = computeAddOnCost(a, parentCost);
  });
  return product;
}

export function cloneSession(session) {
  const rawProducts = Array.isArray(session?.products) ? session.products : [];
  const products = rawProducts.map((p, pIdx) => {
    const id = String(p.id || `prod-${pIdx + 1}`);
    const netArea = Number(p.netArea ?? p.takeoffQty) || 0;
    const wasteRatio = Number(p.wasteRatio) || 0;
    const moqBoxMultiple = Number(p.moqBoxMultiple) || 0;
    const supplyUnitCostRate = Number(p.supplyUnitCostRate) || 0;
    const isNew = Boolean(p.isNew);
    const hasExplicitTakeoff = p.takeoffQty !== undefined && p.takeoffQty !== null && p.takeoffQty !== "";
    const takeoffQty = hasExplicitTakeoff
      ? (Number(p.takeoffQty) || 0)
      : round4(netArea * (1 + wasteRatio));
    const orderQty = computeOrderQty(takeoffQty, moqBoxMultiple);
    const parentCost = round2(orderQty * supplyUnitCostRate);

    const addOns = (Array.isArray(p.addOns) ? p.addOns : []).map((a, aIdx) => {
      const clonedAddOn = {
        id: String(a.id || `${id}-addon-${aIdx + 1}`),
        lineId: String(a.lineId || a.id || `${id}-addon-${aIdx + 1}`),
        description: String(a.description || `Line Item ${aIdx + 1}`),
        unit: String(a.unit || "EA"),
        qtyRule: String(a.qtyRule || "Takeoff Qty"),
        baseValueDisplay: String(a.baseValueDisplay || ""),
        qty: Number(a.qty) || 0,
        unitCostRate: Number(a.unitCostRate) || 0,
        calcMode: String(a.calcMode || ""),
        ruleValue: Number(a.ruleValue) || 0,
        isTariff: Boolean(a.isTariff),
        isNew: Boolean(a.isNew),
        cost: 0
      };
      clonedAddOn.cost = computeAddOnCost(clonedAddOn, parentCost);
      return clonedAddOn;
    });

    return {
      id,
      tag: String(p.tag || `ITEM-${pIdx + 1}`),
      description: String(p.description || ""),
      unit: String(p.unit || "EA"),
      netArea,
      moqBoxMultiple,
      wasteRatio,
      takeoffQty,
      orderQty,
      supplyUnitCostRate,
      parentCost,
      assemblyName: String(p.appliedAssemblyName || p.AppliedAssemblyName || p.assemblyName || ""),
      finishName: String(p.appliedFinishName || p.AppliedFinishName || p.finishName || ""),
      comment: String(p.comment || ""),
      isNew,
      addOns
    };
  });

  return {
    ...(session || {}),
    marginPercent: clampMarginPct(session?.marginPercent ?? 18),
    inclusionsExclusions: normalizeIncExcItems(session?.inclusionsExclusions || []),
    products
  };
}

export function createImmutableBaselineSnapshot(session, fallbackSession = null) {
  const hasExplicitBaseline = Array.isArray(session?.baselineProducts) && session.baselineProducts.length > 0;
  const fallbackHasProducts = Array.isArray(fallbackSession?.products) && fallbackSession.products.length > 0;

  const source =
    (hasExplicitBaseline && (hasMeaningfulProducts(session.baselineProducts) || !hasMeaningfulProducts(session?.products)))
      ? {
          ...session,
          products: session.baselineProducts,
          marginPercent: session.baselineMarginPercent ?? session.marginPercent ?? 18,
          inclusionsExclusions: session.baselineInclusionsExclusions ?? session.inclusionsExclusions ?? []
        }
      : (fallbackHasProducts ? fallbackSession : session);

  const cloned = cloneSession(source || { products: [] });
  return {
    reviewId: String(session?.reviewId || fallbackSession?.reviewId || ""),
    packageId: getPackageToken(session) || getPackageToken(fallbackSession) || "",
    projectId: String(session?.projectId || fallbackSession?.projectId || ""),
    projectName: String(session?.projectName || fallbackSession?.projectName || ""),
    marginPercent: clampMarginPct(
      session?.baselineMarginPercent ??
      fallbackSession?.marginPercent ??
      session?.marginPercent ??
      18
    ),
    sentAt: String(
      session?.baselineSentAt ||
      fallbackSession?.baselineSentAt ||
      fallbackSession?.sentAt ||
      session?.sentAt ||
      ""
    ),
    inclusionsExclusions: normalizeIncExcItems(
      session?.baselineInclusionsExclusions ??
      fallbackSession?.inclusionsExclusions ??
      session?.inclusionsExclusions ??
      []
    ),
    products: cloned.products
  };
}

export function reconcileBaselineWithOriginalEntry(baseline, originalEntry) {
  if (!baseline && !originalEntry) return null;
  if (!baseline) return originalEntry;
  if (!originalEntry || originalEntry.marginPercent == null) return baseline;
  return { ...baseline, marginPercent: originalEntry.marginPercent };
}

export function resolveImmutableBaselineSession(session, historyData = null) {
  const entries = Array.isArray(historyData?.entries) ? historyData.entries : [];
  const historyOriginal = entries.find(
    e => e && isOriginalEntry(e) && hasMeaningfulProducts(e.products)
  );

  const serverBaseline =
    historyData?.baseline &&
    typeof historyData.baseline === "object" &&
    hasMeaningfulProducts(historyData.baseline.products)
      ? {
          ...session,
          projectName: historyData.baseline.projectName || session?.projectName || "",
          packageId: historyData.baseline.packageId || session?.packageId || "",
          products: historyData.baseline.products,
          marginPercent: historyData.baseline.marginPercent ?? session?.baselineMarginPercent ?? session?.marginPercent ?? 18,
          inclusionsExclusions: Array.isArray(historyData.baseline.inclusionsExclusions)
            ? historyData.baseline.inclusionsExclusions
            : (session?.baselineInclusionsExclusions ?? session?.inclusionsExclusions ?? []),
          sentAt: historyData.baseline.sentAt || session?.baselineSentAt || session?.sentAt || ""
        }
      : null;

  const explicitBaseline =
    Array.isArray(session?.baselineProducts) && hasMeaningfulProducts(session.baselineProducts)
      ? {
          ...session,
          products: session.baselineProducts,
          marginPercent: session.baselineMarginPercent ?? session.marginPercent ?? 18,
          inclusionsExclusions: session.baselineInclusionsExclusions ?? session.inclusionsExclusions ?? [],
          sentAt: session.baselineSentAt || session.sentAt || ""
        }
      : null;

  const origMeaningful =
    historyData?.originalSubmission && hasMeaningfulProducts(historyData.originalSubmission.products)
      ? historyData.originalSubmission
      : null;

  const candidate =
    serverBaseline ||
    historyOriginal ||
    origMeaningful ||
    explicitBaseline ||
    session;

  return deepFreeze(cloneSession(candidate || { products: [] }));
}

export function buildOriginalSubmissionHistoryEntry(baseline, session) {
  if (!baseline || !Array.isArray(baseline.products)) return null;
  const pkg = baseline.packageId || getPackageToken(session) || "";
  const marginPct = clampMarginPct(baseline.marginPercent ?? session?.marginPercent ?? 18);
  const calc = computeTotals({ products: baseline.products }, marginPct);
  const submittedAt = baseline.sentAt || session?.baselineSentAt || session?.sentAt || "";
  return {
    revisionId: `orig-${baseline.reviewId || session?.reviewId || ""}-${pkg || "v0"}`,
    revisionNumber: 0,
    isOriginalSubmission: true,
    readOnly: true,
    reviewId: baseline.reviewId || session?.reviewId || "",
    packageId: pkg,
    projectId: baseline.projectId || session?.projectId || "",
    projectName: baseline.projectName || session?.projectName || "",
    marginPercent: marginPct,
    totalCost: calc.totalCost,
    totalProfit: calc.totalProfit,
    totalSales: calc.totalSales,
    totals: {
      totalCost: calc.totalCost,
      totalProfit: calc.totalProfit,
      totalSales: calc.totalSales
    },
    submittedAt,
    status: "ORIGINAL SUBMISSION",
    notes: "Original estimator package (immutable)",
    inclusionsExclusions: normalizeIncExcItems(baseline.inclusionsExclusions || []),
    summary: {
      headline: "Original estimator submission",
      editedProducts: 0,
      addedProducts: 0,
      removedProducts: 0,
      addedAddOns: 0,
      removedAddOns: 0,
      baseCost: calc.totalCost,
      revisedCost: calc.totalCost,
      costDelta: 0,
      salesDelta: 0,
      salesAtBaseMarginDelta: 0,
      salesPreviewDelta: 0,
      notes: ""
    },
    products: cloneSession(baseline).products
  };
}

function getDiffProductKey(product, fallbackIdx = 0) {
  const id = String(product?.id || "").trim();
  if (id) return `id:${id.toLowerCase()}`;
  const tag = String(product?.tag || "").trim().toLowerCase();
  const unit = String(product?.unit || "").trim().toLowerCase();
  return tag ? `tag:${tag}|${unit}` : `idx:${fallbackIdx}`;
}

function getDiffAddOnKey(addOn, fallbackIdx = 0) {
  const key = String(addOn?.lineId || addOn?.id || "").trim();
  if (key) return `id:${key.toLowerCase()}`;
  const desc = String(addOn?.description || "").trim().toLowerCase();
  const rule = String(addOn?.qtyRule || "").trim().toLowerCase();
  return desc ? `desc:${desc}|${rule}` : `idx:${fallbackIdx}`;
}

function approxEqual(a, b, eps = 1e-4) {
  return Math.abs((Number(a) || 0) - (Number(b) || 0)) <= eps;
}

/**
 * Pure diff summary — avoids re-cloning baseline/draft when already normalized.
 * Includes removedProducts and removedAddOns in both totals and headline.
 */
export function buildRevisionDiffSummary(baseline, revisedProducts, notes = "", options = {}) {
  const baseMargin = clampMarginPct(baseline?.marginPercent ?? 18);
  const revMargin = clampMarginPct(options?.revisedMarginPercent ?? baseMargin);

  const baseProducts = Array.isArray(baseline?.products) ? baseline.products : [];
  const revProducts = Array.isArray(revisedProducts) ? revisedProducts : [];

  const baseByKey = new Map();
  baseProducts.forEach((p, idx) => baseByKey.set(getDiffProductKey(p, idx), p));

  const revKeys = new Set();
  let editedProducts = 0;
  let addedProducts = 0;
  let removedProducts = 0;
  let addedAddOns = 0;
  let removedAddOns = 0;

  revProducts.forEach((rp, idx) => {
    const key = getDiffProductKey(rp, idx);
    revKeys.add(key);
    const bp = baseByKey.get(key);

    if (!bp) {
      addedProducts += 1;
      addedAddOns += (rp.addOns || []).length;
      return;
    }

    const baseAddOnMap = new Map(
      (bp.addOns || []).map((a, aIdx) => [getDiffAddOnKey(a, aIdx), a])
    );
    const revAddOnKeys = new Set();
    let addOnChanged = false;

    (rp.addOns || []).forEach((ra, aIdx) => {
      const aKey = getDiffAddOnKey(ra, aIdx);
      revAddOnKeys.add(aKey);
      const ba = baseAddOnMap.get(aKey);
      if (!ba) {
        addedAddOns += 1;
        addOnChanged = true;
      } else if (
        !approxEqual(ra.qty, ba.qty, 1e-4) ||
        !approxEqual(ra.unitCostRate, ba.unitCostRate, 1e-2) ||
        !approxEqual(ra.ruleValue, ba.ruleValue, 1e-4) ||
        String(ra.description || "").trim() !== String(ba.description || "").trim()
      ) {
        addOnChanged = true;
      }
    });

    (bp.addOns || []).forEach((ba, aIdx) => {
      if (!revAddOnKeys.has(getDiffAddOnKey(ba, aIdx))) {
        removedAddOns += 1;
        addOnChanged = true;
      }
    });

    const changed =
      !approxEqual(rp.netArea, bp.netArea, 1e-4) ||
      !approxEqual(rp.moqBoxMultiple, bp.moqBoxMultiple, 1e-4) ||
      !approxEqual(rp.takeoffQty, bp.takeoffQty, 1e-4) ||
      !approxEqual(rp.orderQty, bp.orderQty, 1e-4) ||
      !approxEqual(rp.wasteRatio, bp.wasteRatio, 1e-6) ||
      !approxEqual(rp.supplyUnitCostRate, bp.supplyUnitCostRate, 1e-2) ||
      String(rp.description || "").trim() !== String(bp.description || "").trim() ||
      String(rp.unit || "").trim() !== String(bp.unit || "").trim() ||
      addOnChanged;

    if (changed) editedProducts += 1;
  });

  baseProducts.forEach((bp, idx) => {
    if (!revKeys.has(getDiffProductKey(bp, idx))) {
      removedProducts += 1;
      removedAddOns += (bp.addOns || []).length;
    }
  });

  const baseCalc = computeTotals({ products: baseProducts }, baseMargin);
  const revCalc = computeTotals({ products: revProducts }, revMargin);
  const revAtBaseCalc = computeTotals({ products: revProducts }, baseMargin);

  const costDelta = round2(revCalc.totalCost - baseCalc.totalCost);
  const salesDelta = round2(revCalc.totalSales - baseCalc.totalSales);
  const salesAtBaseMarginDelta = round2(revAtBaseCalc.totalSales - baseCalc.totalSales);
  const costSign = costDelta >= 0 ? "+" : "-";
  const salesSign = salesDelta >= 0 ? "+" : "-";

  const parts = [
    `${editedProducts} edited`,
    `+${addedProducts} items`
  ];
  if (removedProducts > 0) parts.push(`-${removedProducts} items`);
  parts.push(`+${addedAddOns} add-ons`);
  if (removedAddOns > 0) parts.push(`-${removedAddOns} add-ons`);
  parts.push(`Δ Cost ${costSign}${fmtMoney(Math.abs(costDelta))}`);
  parts.push(`Δ Sales ${salesSign}${fmtMoney(Math.abs(salesDelta))}`);

  return {
    headline: parts.join(" · "),
    editedProducts,
    addedProducts,
    removedProducts,
    addedAddOns,
    removedAddOns,
    baseCost: baseCalc.totalCost,
    revisedCost: revCalc.totalCost,
    baseSales: baseCalc.totalSales,
    revisedSales: revCalc.totalSales,
    costDelta,
    salesDelta,
    salesAtBaseMarginDelta,
    salesPreviewDelta: salesDelta,
    notes: String(notes || "").trim()
  };
}

export function normalizeIncExcSignature(items) {
  return normalizeIncExcItems(items)
    .map(i => `${i.id}|${i.state}|${i.text}|${i.comment || ""}`)
    .join(";;");
}

export function normalizeProductsSignature(products) {
  return (Array.isArray(products) ? products : []).map((p, pIdx) => {
    const addOnsSig = (Array.isArray(p?.addOns) ? p.addOns : []).map((a, aIdx) => [
      String(a?.id || a?.lineId || `a${aIdx}`),
      String(a?.description || "").trim(),
      String(a?.unit || "EA").trim(),
      round4(a?.qty ?? 0),
      round2(a?.unitCostRate ?? 0),
      String(a?.calcMode || ""),
      round4(a?.ruleValue ?? 0),
      a?.isTariff ? 1 : 0,
      a?.isNew ? 1 : 0
    ].join("~")).join(",");

    return [
      String(p?.id || `p${pIdx}`),
      String(p?.tag || "").trim(),
      String(p?.description || "").trim(),
      String(p?.unit || "EA").trim(),
      round4(p?.netArea ?? p?.takeoffQty ?? 0),
      round4(p?.moqBoxMultiple ?? 0),
      round4(p?.wasteRatio ?? 0),
      round4(p?.takeoffQty ?? 0),
      round4(p?.orderQty ?? 0),
      round2(p?.supplyUnitCostRate ?? 0),
      p?.isNew ? 1 : 0,
      addOnsSig
    ].join("|");
  }).join("||");
}

/**
 * Pure saveable-change predicate — zero DOM reads.
 */
export function hasSaveableRevisionChanges({
  baseline,
  draft,
  diff,
  notes = "",
  incExcNote = "",
  lastDraft = null
}) {
  if (!baseline || !draft) return false;

  const hasLineChanges =
    (diff?.editedProducts || 0) > 0 ||
    (diff?.addedProducts || 0) > 0 ||
    (diff?.removedProducts || 0) > 0 ||
    (diff?.addedAddOns || 0) > 0 ||
    (diff?.removedAddOns || 0) > 0;

  const baseMargin = Number(baseline.marginPercent ?? 18);
  const draftMargin = Number(draft.marginPercent ?? baseMargin);
  const marginChanged = Math.abs(draftMargin - baseMargin) > 1e-9;

  const cleanNotes = String(notes || "").trim();
  const cleanIncExcNote = String(incExcNote || "").trim();
  const draftIncSig = normalizeIncExcSignature(draft.inclusionsExclusions);
  const baseIncSig = normalizeIncExcSignature(baseline.inclusionsExclusions);
  const incExcChanged = draftIncSig !== baseIncSig;

  const hasAnyChange = hasLineChanges || marginChanged || cleanNotes.length > 0 || cleanIncExcNote.length > 0 || incExcChanged;
  if (!hasAnyChange) return false;

  if (lastDraft) {
    const sameMargin = Math.abs(Number(lastDraft.marginPercent ?? draftMargin) - draftMargin) <= 1e-9;
    const sameNotes = String(lastDraft.notes || "").trim() === cleanNotes;
    const sameIncNote = String(lastDraft.incExcNote || "").trim() === cleanIncExcNote;
    const sameInc = normalizeIncExcSignature(lastDraft.inclusionsExclusions) === draftIncSig;
    const sameProducts = normalizeProductsSignature(lastDraft.products) === normalizeProductsSignature(draft.products);
    if (sameMargin && sameNotes && sameIncNote && sameInc && sameProducts) {
      return false;
    }
  }

  return true;
}

export function enrichProductsWithTotals(session, products, marginPct) {
  const calc = computeTotals({ products }, marginPct);
  const summaryById = new Map(calc.productSummaries.map(ps => [ps.productId, ps]));
  const enrichedProducts = products.map(p => {
    const ps = summaryById.get(p.id);
    const addOnMap = new Map((ps?.addOnLines || []).map(al => [al.id, al]));
    return {
      ...p,
      parentProfit: ps?.parentProfit ?? 0,
      parentSales: ps?.parentSales ?? 0,
      productTotalCost: ps?.pCost ?? p.parentCost ?? 0,
      productTotalProfit: ps?.pProfit ?? 0,
      productTotalSales: ps?.pSales ?? 0,
      addOns: (p.addOns || []).map(a => {
        const al = addOnMap.get(a.id);
        return {
          ...a,
          cost: al?.cost ?? a.cost ?? 0,
          profit: al?.profit ?? 0,
          sales: al?.sales ?? 0
        };
      })
    };
  });
  return {
    enrichedProducts,
    totals: {
      totalCost: calc.totalCost,
      totalProfit: calc.totalProfit,
      totalSales: calc.totalSales
    },
    calc
  };
}
