import type { Assessment, CheckRecord, CorporateTaxReturn, Db, IndividualTaxReturn, TaxDocument } from "../domain/types";
import { formatAmount } from "../lib/money";
import { activeIncentive, calculateCorporate, calculateIndividual, ruleSetForYear } from "./calc";
import { classForCompany } from "./classification";
import { employmentFromDeclarations } from "./individual";

/**
 * The checking list: what a tax officer confirms before assessing a return. The platform checks
 * what it can from records it already holds; the officer confirms what needs judgement. An item
 * the platform passed counts as done unless the officer records otherwise.
 */
export type CheckItem = {
  key: string;
  title: string;
  /** One line on what to look at. */
  how: string;
  /** The platform's own check, when it can make one. */
  system?: { ok: boolean; evidence: string[] };
  /** The item needs the officer's judgement even when the platform found nothing wrong. */
  needsOfficer: boolean;
  record?: CheckRecord;
  done: boolean;
  issue: boolean;
  /** Documents the officer should open for this item. */
  docIds: string[];
};

type Draft = Omit<CheckItem, "record" | "done" | "issue" | "docIds"> & { docIds?: string[] };

const money = (d: Db, m: number) => formatAmount(m, d.config.reportingCurrency);

/** Documents the taxpayer uploaded with the return or in answer to GMCA's requests. */
export function caseDocuments(d: Db, a: Assessment): TaxDocument[] {
  const requests = d.infoRequests.filter((r) => r.assessmentId === a.id).map((r) => r.id);
  return d.documents.filter((doc) => !doc.generated && (((doc.related.kind === "INDIVIDUAL_RETURN" || doc.related.kind === "CORPORATE_RETURN") && doc.related.id === a.returnId) || (doc.related.kind === "INFO_REQUEST" && requests.includes(doc.related.id))));
}

function documentsItem(d: Db, a: Assessment): Draft {
  const docs = caseDocuments(d, a);
  const open = docs.filter((x) => x.reviewStatus !== "ACCEPTED");
  return {
    key: "documents",
    title: "Supporting documents are reviewed",
    how: "Open each document and mark it accepted, or ask for a better one.",
    system: { ok: open.length === 0, evidence: docs.length ? [`${docs.length - open.length} of ${docs.length} accepted`] : ["No documents were uploaded."] },
    needsOfficer: false,
    docIds: docs.map((x) => x.id)
  };
}

function individualItems(d: Db, a: Assessment, ret: IndividualTaxReturn): Draft[] {
  const t = d.taxpayers.find((x) => x.id === ret.taxpayerId);
  const items: Draft[] = [];
  items.push({
    key: "identity",
    title: "Taxpayer identity is verified",
    how: "The ID was matched with the national record at registration.",
    system: { ok: t?.verification.status === "VERIFIED", evidence: t ? [`${t.verification.provider === "NDI" ? "Bhutan NDI" : "Immigration System"} ${t.verification.status === "VERIFIED" ? "match" : "no match"}${t.verification.reference ? ` (${t.verification.reference})` : ""}`, `Residency recorded by GMCA: ${t.residencyStatus.toLowerCase().replace("_", " ")}`] : ["Taxpayer record missing."] },
    needsOfficer: false
  });

  const missingStatements = ret.incomeSources.filter((s) => !s.bankStatementDocId);
  const missingRelief = ret.reliefs.filter((r) => !r.docIds.length);
  const problems = [...(ret.declarationAccepted ? [] : ["Declaration not signed"]), ...missingStatements.map((s) => `No statement for ${s.description || s.category}`), ...missingRelief.map((r) => `No evidence for the ${r.reliefKey.toLowerCase().replace(/_/g, " ")} relief`)];
  items.push({
    key: "complete",
    title: "The return is complete",
    how: "Declaration signed, and every income source and relief has its document.",
    system: { ok: problems.length === 0, evidence: problems.length ? problems : ["Declaration signed; every income source and relief has a document."] },
    needsOfficer: false
  });

  if (ret.employment.length) {
    const fromEmployers = employmentFromDeclarations(d, ret.taxpayerId, ret.year);
    const sum = (xs: typeof fromEmployers, k: "grossMinor" | "tdsMinor") => xs.reduce((s, x) => s + x[k], 0);
    const months = (xs: typeof fromEmployers) => xs.reduce((s, x) => s + x.months, 0);
    const same = sum(fromEmployers, "grossMinor") === sum(ret.employment, "grossMinor") && sum(fromEmployers, "tdsMinor") === sum(ret.employment, "tdsMinor");
    items.push({
      key: "employment",
      title: "Employment income and TDS match the employer's declarations",
      how: "Compared with the monthly TDS declarations the employer filed for the year.",
      system: {
        ok: same,
        evidence: [
          `Return: ${money(d, sum(ret.employment, "grossMinor"))} pay, ${money(d, sum(ret.employment, "tdsMinor"))} TDS (${months(ret.employment)} months)`,
          `Employer declarations: ${money(d, sum(fromEmployers, "grossMinor"))} pay, ${money(d, sum(fromEmployers, "tdsMinor"))} TDS (${months(fromEmployers)} months)`
        ]
      },
      needsOfficer: false
    });
  }

  if (ret.incomeSources.length) {
    items.push({
      key: "otherIncome",
      title: "Other income agrees with the statements",
      how: "Compare each amount with its bank statement or supporting document.",
      system: { ok: missingStatements.length === 0, evidence: ret.incomeSources.map((s) => `${s.description || s.category}: ${money(d, s.conversion?.reportingMinor ?? s.amountMinor)}${s.classification === "EXEMPT" ? " (declared exempt)" : ""}`) },
      needsOfficer: true,
      docIds: ret.incomeSources.flatMap((s) => [s.bankStatementDocId, ...s.supportingDocIds].filter((x): x is string => !!x))
    });
  }

  if (ret.reliefs.length) {
    const rules = d.ruleSets.find((r) => r.id === ret.calculation?.ruleSetId) ?? ruleSetForYear(d.ruleSets, ret.year);
    const lines = ret.reliefs.map((r) => {
      const rule = rules.reliefs.find((x) => x.key === r.reliefKey);
      const over = rule?.capMinor != null && r.declaredMinor > rule.capMinor;
      return { ok: !!rule?.enabled && !over && r.docIds.length > 0, text: `${rule?.label ?? r.reliefKey}: ${money(d, r.declaredMinor)} claimed${rule?.capMinor != null ? `, limit ${money(d, rule.capMinor)}` : ""}${over ? " (over the limit)" : ""}` };
    });
    items.push({
      key: "reliefs",
      title: "Reliefs claimed are allowed",
      how: "Check each relief is within its limit and its evidence is valid for the year.",
      system: { ok: lines.every((l) => l.ok), evidence: lines.map((l) => l.text) },
      needsOfficer: true,
      docIds: ret.reliefs.flatMap((r) => r.docIds)
    });
  }

  items.push(documentsItem(d, a));

  if (ret.calculation && t) {
    const rules = d.ruleSets.find((r) => r.id === ret.calculation!.ruleSetId) ?? ruleSetForYear(d.ruleSets, ret.year);
    const again = calculateIndividual({ employment: ret.employment, incomeSources: ret.incomeSources, reliefs: ret.reliefs, citizenship: t.category, residency: t.residencyStatus, year: ret.year }, rules, ret.calculation.reportingCurrency);
    const same = again.taxMinor === ret.calculation.taxMinor && again.creditsMinor === ret.calculation.creditsMinor;
    items.push({
      key: "calculation",
      title: "The tax calculation is correct",
      how: "The platform recalculated the return with the rules it was filed under.",
      system: { ok: same, evidence: same ? [`Recalculated with rules ${rules.version}: tax ${money(d, again.taxMinor)}, the same as the return.`] : [`Return: tax ${money(d, ret.calculation.taxMinor)}. Recalculated today: ${money(d, again.taxMinor)}.`, "A difference usually means GMCA recorded a different residency after filing."] },
      needsOfficer: false
    });
  }
  return items;
}

/** Months of the year in which the company had at least one employee on record. */
function payrollMonths(d: Db, companyId: string, year: number) {
  const out: string[] = [];
  for (let m = 1; m <= 12; m++) {
    const period = `${year}-${String(m).padStart(2, "0")}`;
    if (period > d.config.currentPayrollPeriod) break;
    const start = `${period}-01`;
    const end = `${period}-31`;
    if (d.employees.some((e) => e.companyId === companyId && e.startDate <= end && (!e.endDate || e.endDate >= start))) out.push(period);
  }
  return out;
}

function corporateItems(d: Db, a: Assessment, ret: CorporateTaxReturn): Draft[] {
  const c = d.companies.find((x) => x.id === ret.companyId);
  const items: Draft[] = [];
  items.push({
    key: "identity",
    title: "The company is registered and verified",
    how: "The registration number was matched with the Corporate Registry.",
    system: { ok: c?.verification.status === "VERIFIED", evidence: c ? [`Corporate Registry ${c.verification.status === "VERIFIED" ? "match" : "no match"} for ${c.uen}`] : ["Company record missing."] },
    needsOfficer: false
  });
  const problems = [...(ret.declarationAccepted ? [] : ["Declaration not signed"]), ...(ret.auditedFsDocIds.length ? [] : ["Audited financial statements not attached"]), ...(ret.fixedAssetDocIds.length ? [] : ["Fixed asset register not attached"])];
  items.push({
    key: "complete",
    title: "The return is complete",
    how: "Declaration signed, audited financial statements and fixed asset register attached.",
    system: { ok: problems.length === 0, evidence: problems.length ? problems : ["Declaration signed; audited statements and asset register attached."] },
    needsOfficer: false
  });

  const months = payrollMonths(d, ret.companyId, ret.year);
  const filed = months.filter((p) => d.monthlyDeclarations.some((x) => x.companyId === ret.companyId && x.period === p && x.submissionStatus === "SUBMITTED"));
  items.push({
    key: "withholding",
    title: "Monthly TDS declarations are filed for the year",
    how: "Every month with employees on record should have a submitted declaration.",
    system: { ok: filed.length === months.length, evidence: months.length ? [`${filed.length} of ${months.length} months filed`, ...months.filter((p) => !filed.includes(p)).map((p) => `Missing: ${p}`)] : [`No employees on record in ${ret.year}.`] },
    needsOfficer: false
  });

  const f = ret.financials;
  items.push({
    key: "financials",
    title: "Figures agree with the audited financial statements",
    how: "Compare revenue, other income and expenses with the audited statements.",
    system: { ok: ret.auditedFsDocIds.length > 0, evidence: [`Revenue ${money(d, f.revenueMinor)}, other income ${money(d, f.otherIncomeMinor)}, expenses ${money(d, f.expensesMinor)}`] },
    needsOfficer: true,
    docIds: [...ret.auditedFsDocIds, ...ret.fixedAssetDocIds]
  });

  if (f.adjustments.length) {
    items.push({
      key: "companyAdjustments",
      title: "The company's own tax adjustments are reasonable",
      how: "Each add-back or deduction should follow from the statements.",
      system: { ok: true, evidence: f.adjustments.map((x) => `${x.label}: ${money(d, x.amountMinor)}`) },
      needsOfficer: true
    });
  }

  const incentive = activeIncentive(d.incentives, ret.companyId, ret.year);
  if (incentive) {
    items.push({
      key: "incentive",
      title: "The incentive rate matches GMCA's approval",
      how: "The rate applied must be an approval GMCA recorded for this year.",
      system: { ok: true, evidence: [`${incentive.ratePct}% under ${incentive.approvalReference}, ${incentive.effectiveFrom} to ${incentive.effectiveTo}`] },
      needsOfficer: false
    });
  }

  items.push(documentsItem(d, a));

  if (ret.calculation && c) {
    const rules = d.ruleSets.find((r) => r.id === ret.calculation!.ruleSetId) ?? ruleSetForYear(d.ruleSets, ret.year);
    const again = calculateCorporate(f, rules, classForCompany(rules, c.type, ret.year), incentive, ret.calculation.reportingCurrency);
    const same = again.taxMinor === ret.calculation.taxMinor;
    items.push({
      key: "calculation",
      title: "The tax calculation is correct",
      how: "The platform recalculated the return with the rules it was filed under.",
      system: { ok: same, evidence: same ? [`Recalculated with rules ${rules.version}: tax ${money(d, again.taxMinor)}, the same as the return.`] : [`Return: tax ${money(d, ret.calculation.taxMinor)}. Recalculated today: ${money(d, again.taxMinor)}.`, "A difference usually means GMCA changed the incentive after filing."] },
      needsOfficer: false
    });
  }
  return items;
}

export function checklistFor(d: Db, a: Assessment): CheckItem[] {
  const ind = a.returnKind === "INDIVIDUAL" ? d.individualReturns.find((r) => r.id === a.returnId) : undefined;
  const cor = a.returnKind === "CORPORATE" ? d.corporateReturns.find((r) => r.id === a.returnId) : undefined;
  const drafts = ind ? individualItems(d, a, ind) : cor ? corporateItems(d, a, cor) : [];
  return drafts.map((x) => {
    const record = a.checks[x.key];
    const done = !!record || (!!x.system?.ok && !x.needsOfficer);
    return { ...x, docIds: x.docIds ?? [], record, done, issue: record?.result === "ISSUE" };
  });
}

export function checkingProgress(d: Db, a: Assessment) {
  const items = checklistFor(d, a);
  return { done: items.filter((x) => x.done).length, total: items.length, issues: items.filter((x) => x.issue).length };
}
