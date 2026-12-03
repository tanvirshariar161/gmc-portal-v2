import { beforeEach, describe, expect, it } from "vitest";
import { buildSeed } from "../domain/seed";
import type { Actor } from "../domain/store";
import type { Db } from "../domain/types";
import { formatAmount, toMinor } from "../lib/money";
import { addAdjustment, assessmentFigures, assignToMe, closeRequest, completeAssessment, finishChecking, recordCheck, requestInformation, respondToRequest, sendReminder, startReview } from "./assessment";
import { checklistFor } from "./checklist";
import { conversationsFor, sendMessage, startConversation, unreadIn } from "./chat";
import { addPersonalNote, addTask, concerns, officerWork, setTaskDone, tasksOf } from "./officerWork";
import { setDocumentReview } from "./documents";
import { bracketFor, calculateCorporate, calculateIndividual, monthlyTds, progressiveTax, ruleSetForYear } from "./calc";
import { convert } from "./currency";
import { classForCompany, classForTaxpayer, resolveTaxpayerClass } from "./classification";
import { createStaffUser, publishRuleSet, setResidency, setStaffRole, setUserStatus, validateRuleSet } from "./admin";
import { officerForOwner, setOrganizationOfficer } from "./assignments";
import { buildRuleWorkbook } from "./ruleWorkbook";
import { checkNewContact, lookupCitizen, lookupCompany, lookupForeign, registerCitizen, registerCompany, registerForeign } from "./registration";
import { checkOrganizationCsv, importOrganizations, organizationTemplate } from "./organizationImport";
import { checkCredentials, hashPassword, passwordProblem, issueOtp, maskDestination, otpDestination, SAMPLE_PASSWORD, signInFactor, startNdiSignIn, verifyOtp } from "./auth";
import { corporateIssues, declarationByCurrency, ensureCorporateDraft, ensureDeclaration, saveCorporateDraft, saveDeclarationLines, submitDeclaration } from "./employer";
import { ensureDraftReturn, payAndSubmit, returnScope, saveDraft, submitReturn, syncDkBankStatement, validateReturn } from "./individual";
import { initiatePayment, liabilityStatus, recheckPayment, settlePayment } from "./payments";
import { uploadDocument } from "./documents";
import { withClock } from "./clock";

let d: Db;
const actor = (id: string): Actor => {
  const u = d.users.find((x) => x.id === id)!;
  return { id: u.id, name: u.name, role: u.role, taxpayerId: u.taxpayerId, companyId: u.companyId };
};

beforeEach(() => {
  d = buildSeed();
});

describe("money", () => {
  it("shows Nu and $ signs, other currencies by code, and drops decimals on whole amounts", () => {
    expect(formatAmount(toMinor(95_000), "BTN")).toBe("Nu\u00a095,000");
    expect(formatAmount(toMinor(-2_400), "USD")).toBe("−$2,400");
    expect(formatAmount(toMinor(1_234.5), "BTN")).toBe("Nu\u00a01,234.50");
    expect(formatAmount(toMinor(8_000), "SGD")).toBe("SGD 8,000");
  });
});

describe("seed", () => {
  it("builds the demo story", () => {
    expect(d.individualReturns.filter((r) => r.submissionStatus === "SUBMITTED").length).toBeGreaterThanOrEqual(4);
    expect(d.assessments.map((a) => a.status)).toEqual(expect.arrayContaining(["ASSIGNED", "UNDER_REVIEW", "INFO_REQUIRED", "COMPLETED"]));
    const karma25 = d.individualReturns.find((r) => r.taxpayerId === "tp-karma" && r.year === 2025)!;
    expect(karma25.ackDocId).toBeTruthy();
    expect(d.documents.some((x) => x.category === "PAYMENT_RECEIPT" && x.owner.id === "tp-karma")).toBe(true);
    const june = d.monthlyDeclarations.find((x) => x.companyId === "co-gge" && x.period === "2027-06")!;
    expect(liabilityStatus(d, d.liabilities.find((l) => l.id === june.liabilityId)!)).toBe("UNPAID");
    // The foreign taxpayer starts clean: nothing filed, nothing owed.
    expect(d.individualReturns.filter((r) => r.taxpayerId === "tp-anika")).toEqual([]);
    expect(d.liabilities.filter((l) => l.owner.id === "tp-anika")).toEqual([]);
  });
});

describe("currency", () => {
  it("keeps the original and converts with the latest rate on or before the date", () => {
    const c = convert(d.config, toMinor(1000), "SGD", "2026-03-31");
    expect(c).toMatchObject({ originalMinor: 100000, currency: "SGD", reportingCurrency: "USD", status: "CONVERTED", rate: 0.75, rateDate: "2026-01-01", reportingMinor: toMinor(750) });
    expect(convert(d.config, toMinor(100_000), "BTN", "2025-06-30")).toMatchObject({ rate: 0.01, reportingMinor: toMinor(1_000) });
  });
  it("reports pending when no rate is configured", () => {
    const c = convert(d.config, toMinor(50), "GBP", "2026-06-30");
    expect(c.status).toBe("PENDING");
    expect(c.reportingMinor).toBeNull();
  });
});

describe("calculation engine", () => {
  const rules = () => ruleSetForYear(d.ruleSets, 2026);
  it("applies progressive demo bands", () => {
    // $40,000: nothing on the first $10,000, 5% of $20,000, 7% of $10,000.
    expect(progressiveTax(toMinor(40_000), rules().individualBands)).toBe(toMinor(1_000 + 700));
  });
  it("uses the GMCA TDS table: inclusive upper limits, rate on the whole month", () => {
    const r = (usd: number) => bracketFor(toMinor(usd), rules().tdsBands)?.ratePct;
    expect([r(1_000), r(1_000.01), r(3_000), r(3_000.01), r(25_000), r(25_000.01)]).toEqual([0, 2, 2, 5, 5, 10]);
    expect(monthlyTds(toMinor(4_200), rules(), classForTaxpayer(rules(), { category: "CITIZEN", residencyStatus: "NOT_DETERMINED" }, 2026)).tdsMinor).toBe(toMinor(210));
  });
  it("puts ngultrum pay on the US dollar brackets at Nu 100 = US$1", () => {
    const usdOf = (nu: number) => convert(d.config, toMinor(nu), "BTN", "2026-05-31").reportingMinor!;
    const r = (nu: number) => bracketFor(usdOf(nu), rules().tdsBands)?.ratePct;
    expect([r(100_000), r(100_100), r(300_000), r(300_100), r(2_500_000), r(2_500_100)]).toEqual([0, 2, 2, 5, 5, 10]);
  });
  it("caps reliefs, excludes exempt income and nets TDS", () => {
    const s = calculateIndividual(
      {
        employment: [{ employerName: "X", months: 12, grossMinor: toMinor(40_000), tdsMinor: toMinor(1_000), healthMinor: 0, currency: "USD", source: "EMPLOYER_DECLARATIONS" }],
        incomeSources: [{ id: "a", category: "GIFT", description: "Gift", payer: "", amountMinor: toMinor(5000), currency: "USD", periodFrom: "", periodTo: "", classification: "EXEMPT", conversion: convert(d.config, toMinor(5000), "USD", "2026-12-31"), supportingDocIds: [] }],
        reliefs: [{ id: "r", reliefKey: "SPOUSE", declaredMinor: toMinor(5_000), note: "", docIds: [] }],
        citizenship: "CITIZEN",
        residency: "NOT_DETERMINED",
        year: 2026
      },
      rules(),
      "USD"
    );
    // Spouse relief is capped at $2,000.
    expect(s.taxMinor).toBe(progressiveTax(toMinor(38_000), rules().individualBands));
    expect(s.balanceMinor).toBe(s.taxMinor - toMinor(1_000));
    expect(s.warnings.join(" ")).toMatch(/cap/);
  });
  it("taxes foreign nationals at 0% and citizens on the bands unless recorded as not resident (Income Tax Act 2025, s.42, s.43)", () => {
    const input = { employment: [{ employerName: "X", months: 12, grossMinor: toMinor(80_000), tdsMinor: 0, healthMinor: 0, currency: "USD", source: "EMPLOYER_DECLARATIONS" as const }], incomeSources: [], reliefs: [], year: 2026 };
    expect(calculateIndividual({ ...input, citizenship: "FOREIGN", residency: "NOT_DETERMINED" }, rules(), "USD").taxMinor).toBe(0);
    expect(calculateIndividual({ ...input, citizenship: "FOREIGN", residency: "RESIDENT" }, rules(), "USD").taxMinor).toBe(0);
    expect(calculateIndividual({ ...input, citizenship: "CITIZEN", residency: "NON_RESIDENT" }, rules(), "USD").taxMinor).toBe(0);
    expect(calculateIndividual({ ...input, citizenship: "CITIZEN", residency: "NOT_DETERMINED" }, rules(), "USD").taxMinor).toBeGreaterThan(0);
  });
  it("applies an approved incentive rate", () => {
    const f = { revenueMinor: toMinor(1_000_000), otherIncomeMinor: 0, expensesMinor: toMinor(600_000), adjustments: [] };
    const company = classForCompany(rules(), "COMPANY", 2026);
    expect(calculateCorporate(f, rules(), company, undefined, "USD").taxMinor).toBe(toMinor(60_000));
    expect(calculateCorporate(f, rules(), company, d.incentives[0], "USD").taxMinor).toBe(toMinor(20_000));
  });
});

describe("taxpayer classes and tax items", () => {
  const rules = () => ruleSetForYear(d.ruleSets, 2026);
  const admin = () => actor("usr-admin");
  const input = { employment: [{ employerName: "X", months: 12, grossMinor: toMinor(80_000), tdsMinor: 0, healthMinor: 0, currency: "USD", source: "EMPLOYER_DECLARATIONS" as const }], incomeSources: [], reliefs: [], residency: "NOT_DETERMINED" as const };

  it("seeds a publishable rule set", () => {
    expect(() => validateRuleSet(rules())).not.toThrow();
  });
  it("uses the first enabled class in order, and honours its last income year", () => {
    const r = structuredClone(rules());
    r.taxpayerClasses.find((c) => c.key === "IND_NON_CITIZEN_2030")!.enabled = true;
    const foreign = { regime: "INDIVIDUAL" as const, citizenship: "FOREIGN" as const, residency: "NOT_DETERMINED" as const };
    expect(resolveTaxpayerClass(r, foreign, 2030).key).toBe("IND_NON_CITIZEN_2030");
    expect(resolveTaxpayerClass(r, foreign, 2031).key).toBe("IND_STANDARD");
    expect(calculateIndividual({ ...input, citizenship: "FOREIGN", year: 2030 }, r, "USD").taxMinor).toBe(0);
    expect(calculateIndividual({ ...input, citizenship: "CITIZEN", year: 2030 }, r, "USD").taxMinor).toBeGreaterThan(0);
  });
  it("leaves foreign-source income out for a class taxed on GMC-source income only", () => {
    const r = structuredClone(rules());
    r.taxpayerClasses.find((c) => c.key === "IND_STANDARD")!.incomeScope = "GMC_SOURCE";
    const src = { id: "f", category: "FOREIGN_EMPLOYMENT", description: "Payslips", payer: "", amountMinor: toMinor(20_000), currency: "USD", periodFrom: "", periodTo: "", classification: "TAXABLE" as const, conversion: convert(d.config, toMinor(20_000), "USD", "2026-12-31"), supportingDocIds: [] };
    const s = calculateIndividual({ ...input, incomeSources: [src], citizenship: "CITIZEN", year: 2026 }, r, "USD");
    expect(s.figures!.taxableMinor).toBe(toMinor(80_000));
    expect(s.lines.some((l) => l.key === "out-of-scope")).toBe(true);
  });
  it("taxes a business class on the Income Tax Act bands when configured", () => {
    const r = structuredClone(rules());
    const sole = r.taxpayerClasses.find((c) => c.key === "CORP_SOLE_PROP")!;
    Object.assign(sole, { rateBasis: "INDIVIDUAL_BANDS", flatRatePct: null });
    const f = { revenueMinor: toMinor(40_000), otherIncomeMinor: 0, expensesMinor: 0, adjustments: [] };
    expect(calculateCorporate(f, r, sole, undefined, "USD").taxMinor).toBe(progressiveTax(toMinor(40_000), r.individualBands));
  });
  it("publishes a changed catalogue as a new version and rejects broken ones", () => {
    const base = rules();
    const items = base.taxItems.map((i) => (i.key === "AST_PLANT" ? { ...i, ratePct: 25 } : i));
    const next = publishRuleSet(d, admin(), base.id, { taxItems: items }, "Plant allowance confirmed");
    expect(next.version).not.toBe(base.version);
    expect(ruleSetForYear(d.ruleSets, 2026).taxItems.find((i) => i.key === "AST_PLANT")!.ratePct).toBe(25);
    const noFallback = next.taxpayerClasses.map((c) => (c.key === "IND_STANDARD" ? { ...c, enabled: false } : c));
    expect(() => publishRuleSet(d, admin(), next.id, { taxpayerClasses: noFallback }, "x")).toThrow(/covers/);
    const badRate = next.taxItems.map((i) => (i.key === "AST_PLANT" ? { ...i, ratePct: null } : i));
    expect(() => publishRuleSet(d, admin(), next.id, { taxItems: badRate }, "x")).toThrow(/allowance/);
    const wrongKind = next.taxItems.map((i) => (i.key === "LIA_PROVISIONS" ? { ...i, treatment: "TAXABLE" as const } : i));
    expect(() => publishRuleSet(d, admin(), next.id, { taxItems: wrongKind }, "x")).toThrow(/treatment/);
  });
});

describe("permissions", () => {
  it("stops a taxpayer editing another taxpayer's return", () => {
    const tashiReturn = d.individualReturns.find((r) => r.taxpayerId === "tp-tashi")!;
    expect(() => saveDraft(d, actor("usr-karma"), tashiReturn.id, { declarationAccepted: true })).toThrow(/own records/);
  });
  it("stops an assessor acting on a case assigned to someone else", () => {
    const lucas = d.assessments.find((a) => a.owner.id === "tp-lucas")!;
    expect(() => startReview(d, actor("usr-ugyen"), lucas.id)).toThrow(/Pick up/);
    expect(() => assignToMe(d, actor("usr-ugyen"), lucas.id)).toThrow(/assigned to Kinley/);
  });
  it("stops an administrator assessing", () => {
    const a = d.assessments.find((x) => x.status === "ASSIGNED")!;
    expect(() => assignToMe(d, actor("usr-admin"), a.id)).toThrow(/role/);
  });
});

describe("individual return submission", () => {
  it("requires a bank statement per source, then locks the return and opens an assessment", () => {
    d.config.payBeforeSubmit = false;
    const karma = actor("usr-karma");
    const ret = ensureDraftReturn(d, karma, 2026);
    expect(ret.employment[0]?.months).toBe(12);
    const src = { id: "s1", category: "RENTAL", description: "Rent", payer: "Tenant", amountMinor: toMinor(3000), currency: "SGD", periodFrom: "2026-01-01", periodTo: "2026-10-31", classification: "TAXABLE" as const, supportingDocIds: [] };
    saveDraft(d, karma, ret.id, { incomeSources: [src], declarationAccepted: true });
    expect(validateReturn(d, ret).map((i) => i.message).join(" ")).toMatch(/bank statement/);
    const doc = uploadDocument(d, karma, { category: "BANK_STATEMENT", fileName: "s.pdf", mimeType: "application/pdf", sizeBytes: 1000, owner: { kind: "INDIVIDUAL", id: "tp-karma" }, related: { kind: "INDIVIDUAL_RETURN", id: ret.id, incomeSourceId: "s1" } });
    saveDraft(d, karma, ret.id, { incomeSources: [{ ...src, bankStatementDocId: doc.id }] });
    submitReturn(d, karma, ret.id);
    expect(ret.submissionStatus).toBe("SUBMITTED");
    expect(ret.reference).toMatch(/^IIT-2026-/);
    // Karma works for Gelephu Green Energy, whose assigned officer is Ugyen: the case goes straight to him.
    expect(d.assessments.find((a) => a.id === ret.assessmentId)).toMatchObject({ status: "ASSIGNED", assignedTo: "usr-ugyen" });
    expect(() => saveDraft(d, karma, ret.id, { declarationAccepted: false })).toThrow(/submitted/);
  });

  it("checks, asks, assesses with an income adjustment and issues the notice", () => {
    const ugyen = actor("usr-ugyen");
    const kezangCase = d.assessments.find((a) => a.owner.id === "tp-kezang")!;
    assignToMe(d, ugyen, kezangCase.id);
    startReview(d, ugyen, kezangCase.id);
    // The platform ticks identity, completeness and the calculation; officer judgement items stay open.
    const items = checklistFor(d, kezangCase);
    expect(items.find((x) => x.key === "identity")?.done).toBe(true);
    expect(items.find((x) => x.key === "calculation")?.done).toBe(true);
    expect(items.find((x) => x.key === "otherIncome")?.done).toBe(false);
    expect(() => finishChecking(d, ugyen, kezangCase.id)).toThrow(/still to check/);
    // Ask for something; checking can't finish until the answer is reviewed.
    const req = requestInformation(d, ugyen, kezangCase.id, "Send invoices", ["Invoices"], undefined, "otherIncome");
    expect(req.checkKey).toBe("otherIncome");
    sendReminder(d, ugyen, req.id, "2099-01-01");
    expect(req.reminders).toHaveLength(1);
    expect(req.dueDate).toBe("2099-01-01");
    expect(() => finishChecking(d, ugyen, kezangCase.id)).toThrow(/still open/);
    respondToRequest(d, actor("usr-kezang"), req.id, "Attached", []);
    expect(kezangCase.status).toBe("RESPONSE_RECEIVED");
    closeRequest(d, ugyen, req.id);
    expect(kezangCase.status).toBe("UNDER_REVIEW");
    // Adjustments belong to the assessment, not the checking.
    expect(() => addAdjustment(d, ugyen, kezangCase.id, "INCOME", "x", toMinor(1), "y")).toThrow(/Finish checking/);
    for (const doc of d.documents.filter((x) => !x.generated && x.related.kind === "INDIVIDUAL_RETURN" && x.related.id === kezangCase.returnId)) setDocumentReview(d, ugyen, doc.id, "ACCEPTED");
    recordCheck(d, ugyen, kezangCase.id, "otherIncome", "ISSUE", "Interest on the statement is not declared.");
    finishChecking(d, ugyen, kezangCase.id);
    expect(kezangCase.status).toBe("CHECKED");
    expect(() => completeAssessment(d, ugyen, kezangCase.id, "ADJUSTED", "x")).toThrow(/at least one adjustment/);
    // $30,000 income is $30,000 chargeable: $1,000 tax, paid with the return.
    // $10,000 more income makes $40,000: $1,000 + 7% of $10,000 = $1,700, so $700 is left to pay.
    addAdjustment(d, ugyen, kezangCase.id, "INCOME", "Unreported interest", toMinor(10_000), "Found on bank statement");
    const f = assessmentFigures(d, kezangCase);
    expect(f.declared.taxMinor).toBe(toMinor(1_000));
    expect(f.taxMinor).toBe(toMinor(1_700));
    expect(f.balanceMinor).toBe(toMinor(700));
    expect(() => completeAssessment(d, ugyen, kezangCase.id, "AS_FILED", "x")).toThrow(/Remove them/);
    completeAssessment(d, ugyen, kezangCase.id, "ADJUSTED", "Assessed with one adjustment.");
    expect(kezangCase.status).toBe("COMPLETED");
    expect(kezangCase.noaDocId).toBeTruthy();
    const l = d.liabilities.find((x) => x.sourceId === kezangCase.id)!;
    expect(l.amountMinor).toBe(toMinor(700));
    // One month to pay (s.85); 30 days to object for an individual (s.76(3)).
    expect(l.dueDate).toBe(kezangCase.outcome!.paymentDueDate);
    expect(kezangCase.outcome!.objectionDueDate > kezangCase.outcome!.at.slice(0, 10)).toBe(true);
  });

  it("gives the demo officer one clean case to check and assess", () => {
    const work = officerWork(d, "usr-ugyen");
    expect(work.now.map((w) => w.name)).toEqual(["Kezang Choden"]);
    expect(work.now[0]).toMatchObject({ action: "Start checking", overdue: false });
  });
});

describe("officer tools", () => {
  it("allows several requests on a case and tracks the case status across them", () => {
    const ugyen = actor("usr-ugyen");
    const c = d.assessments.find((a) => a.owner.id === "tp-kezang")!;
    assignToMe(d, ugyen, c.id);
    const r1 = requestInformation(d, ugyen, c.id, "Send invoices", ["Invoices"]);
    const r2 = requestInformation(d, ugyen, c.id, "Send the school fee receipts", ["Receipts"]);
    expect(c.status).toBe("INFO_REQUIRED");
    respondToRequest(d, actor("usr-kezang"), r1.id, "Attached", []);
    expect(c.status).toBe("RESPONSE_RECEIVED");
    closeRequest(d, ugyen, r1.id);
    expect(c.status).toBe("INFO_REQUIRED");
    closeRequest(d, ugyen, r2.id);
    expect(c.status).toBe("UNDER_REVIEW");
  });

  it("links notes and to-dos to a taxpayer, directly or through a case", () => {
    const ugyen = actor("usr-ugyen");
    const sonamCase = d.assessments.find((a) => a.owner.id === "tp-sonam")!;
    const n = addPersonalNote(d, ugyen, "Prefers email", { about: { kind: "INDIVIDUAL", id: "tp-sonam" } });
    const t = addTask(d, ugyen, { title: "Call Sonam", assessmentId: sonamCase.id });
    expect(t.about).toEqual({ kind: "INDIVIDUAL", id: "tp-sonam" });
    expect(concerns(d, n, { kind: "INDIVIDUAL", id: "tp-sonam" })).toBe(true);
    expect(concerns(d, t, { kind: "INDIVIDUAL", id: "tp-karma" })).toBe(false);
  });

  it("keeps to-dos private to their officer", () => {
    const ugyen = actor("usr-ugyen");
    addTask(d, ugyen, { title: "Call the employer", dueDate: "2026-12-01" });
    const t = tasksOf(d, "usr-ugyen").find((x) => x.title === "Call the employer")!;
    expect(() => setTaskDone(d, actor("usr-kinley"), t.id, true)).toThrow(/not found/);
    setTaskDone(d, ugyen, t.id, true);
    expect(t.done).toBe(true);
    expect(() => addTask(d, actor("usr-karma"), { title: "x" })).toThrow(/role/);
  });

  it("keeps officer conversations away from taxpayers", () => {
    const ugyen = actor("usr-ugyen");
    const sonam = actor("usr-sonam");
    const staff = startConversation(d, ugyen, { kind: "STAFF", subject: "Sonam's relief", staffIds: ["usr-kinley"], text: "Is a renewed certificate enough?" });
    expect(conversationsFor(d, sonam).some((c) => c.id === staff.id)).toBe(false);
    expect(() => sendMessage(d, sonam, staff.id, "hi")).toThrow(/not found/);
    expect(unreadIn(staff, "usr-kinley")).toBe(1);
    withClock("2026-11-19T08:00:00.000Z", () => startConversation(d, ugyen, { kind: "TAXPAYER", subject: "Your 2026 return", owner: { kind: "INDIVIDUAL", id: "tp-sonam" }, text: "I'm checking your return." }));
    const withTaxpayer = conversationsFor(d, sonam).find((c) => c.kind === "TAXPAYER")!;
    sendMessage(d, sonam, withTaxpayer.id, "Sending the letter now.");
    expect(unreadIn(withTaxpayer, "usr-ugyen")).toBeGreaterThan(0);
    expect(() => startConversation(d, sonam, { kind: "TAXPAYER", subject: "x", text: "y", owner: { kind: "INDIVIDUAL", id: "tp-sonam" } })).toThrow(/Only GMCA/);
  });
});

describe("pay, then submit (version 1 flow)", () => {
  it("blocks direct submission with a balance, then submits on confirmed payment", () => {
    const karma = actor("usr-karma");
    const ret = ensureDraftReturn(d, karma, 2026);
    const doc = uploadDocument(d, karma, { category: "BANK_STATEMENT", fileName: "s.pdf", mimeType: "application/pdf", sizeBytes: 1000, owner: { kind: "INDIVIDUAL", id: "tp-karma" }, related: { kind: "INDIVIDUAL_RETURN", id: ret.id, incomeSourceId: "s1" } });
    saveDraft(d, karma, ret.id, { incomeSources: [{ id: "s1", category: "BUSINESS", description: "Consulting", payer: "Client", amountMinor: toMinor(20_000), currency: "USD", periodFrom: "2026-01-01", periodTo: "2026-10-31", classification: "TAXABLE", bankStatementDocId: doc.id, supportingDocIds: [] }], declarationAccepted: true });
    expect(ret.calculation!.balanceMinor).toBeGreaterThan(0);
    expect(() => submitReturn(d, karma, ret.id)).toThrow(/Pay the balance/);
    const p = payAndSubmit(d, karma, ret.id);
    settlePayment(d, karma, p.id, "PENDING");
    expect(ret.submissionStatus).toBe("DRAFT");
    expect(() => saveDraft(d, karma, ret.id, { declarationAccepted: true })).toThrow(/pending/);
    recheckPayment(d, karma, p.id);
    expect(ret.submissionStatus).toBe("SUBMITTED");
    expect(ret.reference).toMatch(/^IIT-2026-/);
  });
});

describe("payments", () => {
  it("only success reduces the balance; pending then recheck settles", () => {
    const pema = actor("usr-pema");
    const june = d.monthlyDeclarations.find((x) => x.companyId === "co-gge" && x.period === "2027-06")!;
    const l = d.liabilities.find((x) => x.id === june.liabilityId)!;
    const p1 = initiatePayment(d, pema, l.id);
    settlePayment(d, pema, p1.id, "FAILURE");
    expect(l.paidMinor).toBe(0);
    expect(liabilityStatus(d, l)).toBe("FAILED");
    const p2 = initiatePayment(d, pema, l.id);
    settlePayment(d, pema, p2.id, "PENDING");
    expect(liabilityStatus(d, l)).toBe("PENDING");
    expect(() => initiatePayment(d, pema, l.id)).toThrow(/pending/);
    recheckPayment(d, pema, p2.id);
    expect(liabilityStatus(d, l)).toBe("PAID");
    expect(p2.receiptDocId).toBeTruthy();
  });
});

describe("employer declaration", () => {
  it("converts per-employee currency and creates a liability on submit", () => {
    const pema = actor("usr-pema");
    const decl = ensureDeclaration(d, pema, "co-gge", "2027-07");
    expect(decl.lines.find((l) => l.employeeId === "emp-jigme")).toBeUndefined();
    const anikaLine = decl.lines.find((l) => l.employeeId === "emp-anika")!;
    expect(anikaLine.currency).toBe("BTN");
    // Remuneration is paid in US dollars or ngultrum only.
    expect(() => saveDeclarationLines(d, pema, decl.id, [{ employeeId: "emp-karma", amountMinor: toMinor(1000), currency: "EUR" }])).toThrow(/USD or BTN/);
    saveDeclarationLines(d, pema, decl.id, decl.lines.map((l) => ({ employeeId: l.employeeId, amountMinor: l.amountMinor || toMinor(1000), currency: l.employeeId === "emp-karma" ? "BTN" : l.currency })));
    const karmaLine = decl.lines.find((l) => l.employeeId === "emp-karma")!;
    expect(karmaLine.conversion).toMatchObject({ currency: "BTN", rate: 0.01, reportingMinor: Math.round(karmaLine.amountMinor * 0.01) });
    // Foreign employees: no TDS and no health contribution.
    expect(anikaLine).toMatchObject({ tdsMinor: 0, healthMinor: 0 });
    submitDeclaration(d, pema, decl.id);
    expect(decl.reference).toMatch(/^TDS-202707-/);
    expect(d.liabilities.find((l) => l.id === decl.liabilityId)?.amountMinor).toBe(decl.calculation!.balanceMinor);
  });
});

describe("easy numbers", () => {
  it("pays round salaries that convert to round US dollars", () => {
    const oct = d.monthlyDeclarations.find((x) => x.companyId === "co-gge" && x.period === "2026-10")!;
    const usd = Object.fromEntries(oct.lines.map((l) => [l.employeeId, l.conversion!.reportingMinor]));
    expect(usd).toMatchObject({ "emp-karma": toMinor(5_000), "emp-anika": toMinor(10_000), "emp-sonam": toMinor(5_000), "emp-lucas": toMinor(30_000) });
    expect(oct.lines.find((l) => l.employeeId === "emp-karma")).toMatchObject({ tdsMinor: toMinor(250), healthMinor: toMinor(50) });
    // Totals come out round too: $80,000 pay, $2,000 TDS, $400 health. Anika and Lucas (foreign) pay neither.
    expect(oct.calculation!.lines.map((l) => l.amountMinor)).toEqual([toMinor(80_000), toMinor(2_000), toMinor(400), toMinor(2_400)]);
  });
});

describe("declaration by pay currency", () => {
  it("adds up pay and the amount due per currency, matching the total", () => {
    const oct = d.monthlyDeclarations.find((x) => x.companyId === "co-gge" && x.period === "2026-10")!;
    const rows = declarationByCurrency(oct);
    expect(rows.map((r) => r.currency).sort()).toEqual(["BTN", "USD"]);
    expect(rows.find((r) => r.currency === "USD")).toMatchObject({ employees: 5, payMinor: toMinor(70_000), reportingMinor: toMinor(70_000) });
    expect(rows.reduce((s, r) => s + r.dueMinor, 0)).toBe(oct.calculation!.balanceMinor);
  });
});

describe("paid in DK Bank before submitting", () => {
  it("needs a reference and a receipt, then records the month as paid", () => {
    const pema = actor("usr-pema");
    const decl = ensureDeclaration(d, pema, "co-gge", "2027-07");
    expect(() => submitDeclaration(d, pema, decl.id, { bankTransactionRef: "DKB-1", evidenceDocId: "nope" })).toThrow(/receipt/);
    const doc = uploadDocument(d, pema, { category: "PAYMENT_EVIDENCE", fileName: "receipt.pdf", mimeType: "application/pdf", sizeBytes: 1000, owner: { kind: "COMPANY", id: "co-gge" }, related: { kind: "MONTHLY_DECLARATION", id: decl.id } });
    expect(() => submitDeclaration(d, pema, decl.id, { bankTransactionRef: " ", evidenceDocId: doc.id })).toThrow(/reference/);
    submitDeclaration(d, pema, decl.id, { bankTransactionRef: "DKB-TXN-1", evidenceDocId: doc.id });
    const l = d.liabilities.find((x) => x.id === decl.liabilityId)!;
    expect(liabilityStatus(d, l)).toBe("PAID");
    expect(d.payments.find((p) => p.liabilityId === l.id)).toMatchObject({ method: "EVIDENCE", evidenceDocId: doc.id, amountMinor: l.amountMinor });
  });
});

describe("return scope", () => {
  it("keeps foreign nationals to employment income, with no assets step", () => {
    const anika = actor("usr-anika");
    const draft = ensureDraftReturn(d, anika, 2026);
    expect(returnScope(d, draft)).toEqual({ additionalIncome: false, balanceSheet: false });
    expect(() => syncDkBankStatement(d, anika, draft.id)).toThrow(/employment income only/);
    expect(() => saveDraft(d, anika, draft.id, { balanceSheet: [{ id: "x", itemKey: "AST_CASH", description: "Cash", valueMinor: 1, docIds: [] }] })).toThrow(/assets/);
  });

  it("syncs a DK Bank statement into income sources, replacing an earlier sync", () => {
    const karma = actor("usr-karma");
    const ret = d.individualReturns.find((r) => r.taxpayerId === "tp-karma" && r.year === 2026)!;
    syncDkBankStatement(d, karma, ret.id);
    syncDkBankStatement(d, karma, ret.id);
    expect(ret.incomeSources.filter((s) => s.statementSource === "DK_BANK").map((s) => [s.category, s.conversion?.reportingMinor])).toEqual([["RENTAL", toMinor(9_000)], ["INTEREST", toMinor(1_000)]]);
    expect(validateReturn(d, ret).filter((i) => i.step === "income")).toEqual([]);
  });

  it("checks declared assets and liabilities before submission", () => {
    const karma = actor("usr-karma");
    const ret = d.individualReturns.find((r) => r.taxpayerId === "tp-karma" && r.year === 2026)!;
    saveDraft(d, karma, ret.id, { balanceSheet: [{ id: "a", itemKey: "AST_SHARES", description: "", valueMinor: 0, docIds: [] }] });
    expect(validateReturn(d, ret).filter((i) => i.step === "assets").map((i) => i.message)).toEqual(["Investment 1: add a description.", "Investment 1: enter a value greater than zero."]);
    const pema = actor("usr-pema");
    const cit = ensureCorporateDraft(d, pema, "co-gge", 2026);
    saveCorporateDraft(d, pema, cit.id, { balanceSheet: [{ id: "b", itemKey: "LIA_BANK_LOANS", description: "Loan", valueMinor: toMinor(1_000), docIds: [] }] });
    expect(corporateIssues(d, cit).some((i) => i.step === "assets")).toBe(false);
  });
});

describe("sign-in", () => {
  it("checks the password, then asks citizens to approve in Bhutan NDI", async () => {
    await expect(checkCredentials(d, "karma.dorji@demo.gmca.test", "wrong")).rejects.toThrow(/sign-in details/);
    const karma = await checkCredentials(d, " Karma.Dorji@demo.gmca.test ", SAMPLE_PASSWORD);
    expect(signInFactor(d, karma)).toBe("NDI");
    expect(startNdiSignIn(d, karma).status).toBe("WAITING");
    expect(signInFactor(d, await checkCredentials(d, "ugyen.tshering@gmca.demo.test", SAMPLE_PASSWORD))).toBeNull();
    // Individual taxpayers can also sign in with their ID number.
    expect((await checkCredentials(d, "10000000001", SAMPLE_PASSWORD)).id).toBe("usr-karma");
    expect((await checkCredentials(d, "wp-demo-2026-0001", SAMPLE_PASSWORD)).id).toBe("usr-anika");
    d.config.integrations.ndi = "FORCE_UNAVAILABLE";
    expect(startNdiSignIn(d, karma).status).toBe("UNAVAILABLE");
    d.config.integrations.ndi = "FORCE_NO_MATCH";
    expect(startNdiSignIn(d, karma).status).toBe("NO_MATCH");
  });
});

describe("one-time codes for foreign nationals and corporate tax payers", () => {
  it("sends them a code instead of an NDI request, to the phone on their record", () => {
    const anika = d.users.find((u) => u.id === "usr-anika")!;
    const pema = d.users.find((u) => u.id === "usr-pema")!;
    expect(signInFactor(d, anika)).toBe("OTP");
    expect(signInFactor(d, pema)).toBe("OTP");
    expect(otpDestination(d, pema)).toBe("+975 17 111 222");
    expect(maskDestination("+975 17 111 222")).toBe("•••• 222");
    expect(maskDestination("maya@mvh.demo.test")).toBe("m•••@mvh.demo.test");
  });

  it("accepts the right code once, allows three tries and expires after five minutes", () => {
    const now = 1_000_000;
    const c = issueOtp("+975 17 111 222", now);
    expect(c.code).toMatch(/^\d{6}$/);
    expect(verifyOtp(c, c.code, now + 1000)).toEqual({ ok: true });
    expect(verifyOtp(c, c.code, now + 5 * 60_000 + 1)).toMatchObject({ ok: false, reason: "EXPIRED" });
    const wrong = c.code === "000000" ? "111111" : "000000";
    let r = verifyOtp(c, wrong, now);
    expect(r).toMatchObject({ ok: false, reason: "WRONG", challenge: { attemptsLeft: 2 } });
    r = verifyOtp((r as { challenge: typeof c }).challenge, wrong, now);
    r = verifyOtp((r as { challenge: typeof c }).challenge, wrong, now);
    expect(r).toMatchObject({ ok: false, reason: "LOCKED" });
    expect(verifyOtp((r as { challenge: typeof c }).challenge, c.code, now)).toMatchObject({ ok: false, reason: "LOCKED" });
  });

  it("checks sign-up contact details before a code is sent", () => {
    expect(() => checkNewContact(d, { email: "pema@gge.demo.test", phone: "+975 17 000 001" })).toThrow(/already used/);
    expect(() => checkNewContact(d, { email: "new.person@example.com", phone: "+975 17 000 001" })).not.toThrow();
  });
});

describe("GMCA roles", () => {
  it("splits users and roles (System Admin) from tax rules (Tax Administrator)", () => {
    const deki = actor("usr-admin");
    const tandin = actor("usr-sysadmin");
    expect(() => createStaffUser(d, deki, { name: "New Officer", email: "new.officer@gmca.demo.test", role: "ASSESSOR", title: "" })).toThrow(/role cannot/);
    const u = createStaffUser(d, tandin, { name: "New Officer", email: "new.officer@gmca.demo.test", role: "ASSESSOR", title: "" });
    setStaffRole(d, tandin, u.id, "SYSADMIN");
    expect(u.role).toBe("SYSADMIN");
    expect(() => publishRuleSet(d, tandin, ruleSetForYear(d.ruleSets, 2026).id, { healthRatePct: 2 }, "x")).toThrow(/role cannot/);
    expect(() => setStaffRole(d, tandin, "usr-admin", "ASSESSOR")).toThrow(/tax administrator/);
    setUserStatus(d, tandin, u.id, "DEACTIVATED");
    expect(() => setUserStatus(d, actor(u.id), "usr-sysadmin", "DEACTIVATED")).toThrow();
  });
});

describe("officer assignments by organization", () => {
  it("sends returns from an organization and its employees to the assigned officer", () => {
    expect(officerForOwner(d, { kind: "COMPANY", id: "co-gge" })).toBe("usr-ugyen");
    expect(officerForOwner(d, { kind: "INDIVIDUAL", id: "tp-anika" })).toBe("usr-ugyen");
    expect(officerForOwner(d, { kind: "INDIVIDUAL", id: "tp-tashi" })).toBeUndefined();
    expect(() => setOrganizationOfficer(d, actor("usr-ugyen"), "co-gge", "usr-kinley")).toThrow(/role cannot/);
    expect(() => setOrganizationOfficer(d, actor("usr-admin"), "co-gge", "usr-pema")).toThrow(/tax officer/);
    // One officer can cover several organizations.
    setOrganizationOfficer(d, actor("usr-admin"), "co-gge", "usr-kinley");
    expect(d.officerAssignments.filter((a) => a.officerId === "usr-kinley").map((a) => a.companyId).sort()).toEqual(["co-gge", "co-mvh"]);
    const anika = actor("usr-anika");
    const ret = ensureDraftReturn(d, anika, 2026);
    saveDraft(d, anika, ret.id, { declarationAccepted: true });
    submitReturn(d, anika, ret.id);
    expect(d.assessments.find((a) => a.id === ret.assessmentId)).toMatchObject({ status: "ASSIGNED", assignedTo: "usr-kinley" });
  });
});

describe("importing organizations", () => {
  it("checks the CSV, imports good rows with their officer, and lets the representative claim it later", () => {
    const template = checkOrganizationCsv(d, organizationTemplate());
    expect(template.problems).toEqual([]);
    expect(template.rows.map((r) => [r.uen, r.type, r.officerId])).toEqual([["GMC-UEN-2026-0101", "COMPANY", "usr-ugyen"], ["GMC-SP-2026-0102", "SOLE_PROPRIETORSHIP", null]]);
    const bad = checkOrganizationCsv(d, "Name,UEN,Type,Tax officer email\nDup,GMC-UEN-2025-0001,Company,\nX,GMC-UEN-9,Trust,\nY,GMC-UEN-10,Company,pema@gge.demo.test");
    expect(bad.rows).toEqual([]);
    expect(bad.problems.map((p) => p.message).join(" ")).toMatch(/already in the portal.*Company or Sole proprietorship.*isn't an active GMCA tax officer/);
    expect(checkOrganizationCsv(d, "Company,Number\nA,B").problems[0]!.message).toMatch(/Missing: Name, UEN, Type/);
    expect(() => importOrganizations(d, actor("usr-ugyen"), template.rows)).toThrow(/role cannot/);
    const [solar] = importOrganizations(d, actor("usr-admin"), template.rows);
    expect(solar).toMatchObject({ representatives: [], importedBy: "usr-admin" });
    expect(officerForOwner(d, { kind: "COMPANY", id: solar!.id })).toBe("usr-ugyen");
    // The registry has no record of it, but GMCA does: the representative registers and takes it over.
    const found = lookupCompany(d, "gmc-uen-2026-0101");
    expect(found.status).toBe("MATCH");
    if (found.status !== "MATCH") return;
    const rep = registerCompany(d, found.record, found.reference, { name: "Dawa Lham", designation: "Director", email: "dawa@drukselar.test", phone: "+975 17 555 000" });
    expect(rep.companyId).toBe(solar!.id);
    expect(d.companies.filter((c) => c.uen === "GMC-UEN-2026-0101")).toHaveLength(1);
    expect(() => registerCompany(d, found.record, found.reference, { name: "Other", designation: "Director", email: "other@x.test", phone: "+975 17 555 001" })).toThrow(/already has a tax account/);
  });
});

describe("individual sign-up", () => {
  it("needs the ID, date of birth and the mobile registered with NDI, without saying which one is wrong", () => {
    const wrongPhone = lookupCitizen(d, "10000000004", "1996-06-18", "+975 17 999 999");
    const wrongDob = lookupCitizen(d, "10000000004", "1996-06-19", "+975 17 110 004");
    expect(wrongPhone.status).toBe("NO_MATCH");
    expect(wrongDob.status).toBe("NO_MATCH");
    const ok = lookupCitizen(d, "10000000004", "1996-06-18", "17110004");
    expect(ok).toMatchObject({ status: "MATCH", record: { fullName: "Dechen Yangzom", mobile: "+975 17 110 004" } });
    // An existing account can't be taken over by registering again.
    expect(() => lookupCitizen(d, "10000000001", "1988-04-12", "+975 17 110 001")).toThrow(/already exists/);
  });

  it("creates the account from the record and the password the citizen set", async () => {
    expect(passwordProblem("short1")).toMatch(/8 characters/);
    expect(passwordProblem("longenough")).toMatch(/letter and one number/);
    expect(passwordProblem("Gelephu2026", "Gelephu2027")).toMatch(/don't match/);
    const found = lookupCitizen(d, "10000000004", "1996-06-18", "+975 17 110 004");
    if (found.status !== "MATCH") throw new Error("no match");
    const user = registerCitizen(d, found.record, found.reference, await hashPassword("Gelephu2026"));
    const t = d.taxpayers.find((x) => x.id === user.taxpayerId)!;
    expect(t).toMatchObject({ fullName: "Dechen Yangzom", identifierValue: "10000000004", phone: "+975 17 110 004", email: "" });
    expect(user.passwordHash).toMatch(/^sha256\$/);
    expect((await checkCredentials(d, "10000000004", "Gelephu2026")).id).toBe(user.id);
    await expect(checkCredentials(d, "10000000004", SAMPLE_PASSWORD)).rejects.toThrow(/sign-in details/);
  });

  it("does the same for foreign nationals with the Immigration System", async () => {
    expect(lookupForeign(d, "WORK_PERMIT", "WP-DEMO-2026-0003", "1984-12-01", "+975 17 000 000").status).toBe("NO_MATCH");
    expect(lookupForeign(d, "WORK_PERMIT", "WP-DEMO-2026-0003", "1984-12-02", "+975 77 220 003").status).toBe("NO_MATCH");
    const found = lookupForeign(d, "WORK_PERMIT", "wp-demo-2026-0003", "1984-12-01", "+975 77 220 003");
    if (found.status !== "MATCH") throw new Error("no match");
    const user = registerForeign(d, found.record, found.reference, await hashPassword("Gelephu2026"));
    expect(d.taxpayers.find((x) => x.id === user.taxpayerId)).toMatchObject({ fullName: "Maya Fischer", phone: "+975 77 220 003" });
    expect((await checkCredentials(d, "WP-DEMO-2026-0003", "Gelephu2026")).id).toBe(user.id);
  });
});

describe("rule impact workbook", () => {
  it("builds an .xlsx with the demo taxpayer, the rules and live formulas", () => {
    const rules = ruleSetForYear(d.ruleSets, 2026);
    const wb = buildRuleWorkbook(d, rules, "reliefs", { draft: true });
    expect(wb.fileName).toBe("GMCA-rule-impact-FY2026-draft.xlsx");
    expect(String.fromCharCode(wb.bytes[0]!, wb.bytes[1]!)).toBe("PK");
    expect(wb.sheets.map((s) => s.name)).toEqual(["Read me", "Individual tax", "Monthly TDS", "Reliefs", "Classification", "Corporate tax", "Currencies"]);
    const ind = wb.sheets[1]!;
    expect(ind.rows[5]).toEqual(["Monthly salary (US$)", { v: 5_000, style: "input" }]);
    expect(JSON.stringify(ind.rows)).toContain("'Monthly TDS'!$B$");
    expect(new TextDecoder().decode(wb.bytes)).toContain('activeTab="3"');
  });
});

describe("rules per financial year", () => {
  it("publishes the first rule set for a new year without touching earlier years", () => {
    const base = ruleSetForYear(d.ruleSets, 2027);
    expect(base.effectiveFromYear).toBe(2026);
    const next = publishRuleSet(d, actor("usr-admin"), base.id, { effectiveFromYear: 2027, healthRatePct: 2 }, "2027 health rate");
    expect(next).toMatchObject({ effectiveFromYear: 2027, version: "FY2027.1", status: "ACTIVE" });
    expect(ruleSetForYear(d.ruleSets, 2027).id).toBe(next.id);
    expect(ruleSetForYear(d.ruleSets, 2026).id).toBe(base.id);
    expect(() => publishRuleSet(d, actor("usr-admin"), base.id, { effectiveFromYear: 1999 }, "x")).toThrow(/2025 to 2100/);
    // Any future year can be set directly, not only the next one.
    expect(publishRuleSet(d, actor("usr-admin"), base.id, { effectiveFromYear: 2035 }, "Long-range plan")).toMatchObject({ version: "FY2035.1" });
    expect(ruleSetForYear(d.ruleSets, 2034).effectiveFromYear).toBe(2027);
  });
});

describe("tax officer records", () => {
  it("lets a tax officer, not an administrator, record residency", () => {
    setResidency(d, actor("usr-ugyen"), "tp-karma", "RESIDENT", "Lives in GMC all year");
    expect(d.taxpayers.find((t) => t.id === "tp-karma")?.residencyStatus).toBe("RESIDENT");
    expect(() => setResidency(d, actor("usr-admin"), "tp-karma", "NON_RESIDENT", "x")).toThrow(/role/);
  });
});

describe("foreign taxpayer happy path", () => {
  it("files 2026 from the employer's figures with nothing to pay (Income Tax Act 2025, s.43(1)(ba))", () => {
    const anika = actor("usr-anika");
    const ret = ensureDraftReturn(d, anika, 2026);
    saveDraft(d, anika, ret.id, { declarationAccepted: true });
    expect(ret.calculation).toMatchObject({ taxMinor: 0, balanceMinor: 0 });
    expect(() => payAndSubmit(d, anika, ret.id)).toThrow(/nothing to pay/);
    submitReturn(d, anika, ret.id);
    expect(ret.submissionStatus).toBe("SUBMITTED");
  });
});
