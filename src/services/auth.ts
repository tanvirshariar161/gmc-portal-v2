import { ServiceError } from "../domain/store";
import type { Db, User } from "../domain/types";

/**
 * Sign-in for this browser-only build: email and password, then a second step for taxpayers.
 * Bhutanese citizens approve in the Bhutan NDI app. Foreign nationals and company representatives
 * have no NDI identity, so they enter a one-time code sent by SMS (simulated). A password alone
 * never opens a taxpayer's records. Every seeded account shares one sample password; a real
 * deployment uses the GMC identity service, a live NDI verifier and an SMS gateway.
 */
export const SAMPLE_PASSWORD = "Gmca@2026";

/** A password needs 8 or more characters with at least one letter and one number. Returns the problem, if any. */
export function passwordProblem(password: string, confirm?: string): string | undefined {
  if (password.length < 8) return "Use at least 8 characters.";
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return "Use at least one letter and one number.";
  if (confirm !== undefined && confirm !== password) return "The two passwords don't match.";
  return undefined;
}

const hex = (bytes: ArrayBuffer | Uint8Array) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Salted SHA-256, stored as "sha256$salt$digest". A real deployment keeps passwords in the GMC identity service. */
export async function hashPassword(password: string, salt = hex(crypto.getRandomValues(new Uint8Array(16)))) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${password}`));
  return ["sha256", salt, hex(digest)].join("$");
}

async function passwordMatches(user: User, password: string) {
  if (!user.passwordHash) return password === SAMPLE_PASSWORD;
  const salt = user.passwordHash.split("$")[1];
  return (await hashPassword(password, salt)) === user.passwordHash;
}

/** Finds the account by email, or by the ID number on the taxpayer record (CID, work permit or passport). */
export function findAccount(d: Db, login: string): User | undefined {
  const l = login.trim();
  if (!l) return undefined;
  const byEmail = d.users.find((u) => u.email && u.email.toLowerCase() === l.toLowerCase());
  if (byEmail) return byEmail;
  const taxpayer = d.taxpayers.find((t) => t.identifierValue.toUpperCase() === l.toUpperCase());
  return taxpayer ? d.users.find((u) => u.taxpayerId === taxpayer.id) : undefined;
}

export async function checkCredentials(d: Db, login: string, password: string): Promise<User> {
  if (!login.trim() || !password) throw new ServiceError("Enter your email or ID number, and your password.");
  const user = findAccount(d, login);
  if (!user || !(await passwordMatches(user, password))) throw new ServiceError("The sign-in details are not right. Check them and try again.");
  if (user.status !== "ACTIVE") throw new ServiceError("This account is deactivated. Contact GMCA to reactivate it.");
  return user;
}

export type SignInFactor = "NDI" | "OTP" | null;

/** The second step a sign-in needs: NDI for citizens, a one-time code for foreign nationals and representatives. */
export function signInFactor(d: Db, user: User): SignInFactor {
  if (user.role === "EMPLOYER") return "OTP";
  if (user.role !== "INDIVIDUAL") return null;
  return d.taxpayers.find((t) => t.id === user.taxpayerId)?.category === "CITIZEN" ? "NDI" : "OTP";
}

/** Where the one-time code goes: the mobile number on the taxpayer or representative record. */
export function otpDestination(d: Db, user: User): string {
  const taxpayer = d.taxpayers.find((t) => t.id === user.taxpayerId);
  if (taxpayer?.phone) return taxpayer.phone;
  const rep = d.companies.find((c) => c.id === user.companyId)?.representatives.find((r) => r.email.toLowerCase() === user.email.toLowerCase());
  return rep?.phone || user.email;
}

/** Shows only the last three digits of a number, or the first letter of an email's name. */
export function maskDestination(destination: string) {
  if (destination.includes("@")) {
    const [name, domain] = destination.split("@");
    return `${name!.slice(0, 1)}•••@${domain}`;
  }
  const digits = destination.replace(/\D/g, "");
  return `•••• ${digits.slice(-3)}`;
}

export const OTP_TTL_MS = 5 * 60_000;
export const OTP_ATTEMPTS = 3;

export type OtpChallenge = { reference: string; destination: string; code: string; expiresAt: number; attemptsLeft: number };

/** Issues a 6-digit one-time code. The simulated SMS shows it on screen; nothing is sent. */
export function issueOtp(destination: string, now = Date.now()): OtpChallenge {
  const n = new Uint32Array(1);
  crypto.getRandomValues(n);
  const code = String(n[0]! % 1_000_000).padStart(6, "0");
  return { reference: `OTP-${now.toString(36).toUpperCase()}`, destination, code, expiresAt: now + OTP_TTL_MS, attemptsLeft: OTP_ATTEMPTS };
}

export type OtpResult = { ok: true } | { ok: false; reason: "EMPTY" | "WRONG" | "EXPIRED" | "LOCKED"; challenge: OtpChallenge };

/** Checks a code. Three wrong tries, or five minutes, and a new code is needed. */
export function verifyOtp(challenge: OtpChallenge, input: string, now = Date.now()): OtpResult {
  if (challenge.attemptsLeft <= 0) return { ok: false, reason: "LOCKED", challenge };
  if (now > challenge.expiresAt) return { ok: false, reason: "EXPIRED", challenge };
  const code = input.replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return { ok: false, reason: "EMPTY", challenge };
  if (code === challenge.code) return { ok: true };
  const next = { ...challenge, attemptsLeft: challenge.attemptsLeft - 1 };
  return { ok: false, reason: next.attemptsLeft <= 0 ? "LOCKED" : "WRONG", challenge: next };
}

export type NdiSignInRequest =
  | { status: "WAITING"; reference: string }
  | { status: "UNAVAILABLE"; reference: string }
  | { status: "NO_MATCH"; reference: string };

/** Starts an NDI proof request for the account. The simulator follows the NDI mode set by an administrator. */
export function startNdiSignIn(d: Db, user: User): NdiSignInRequest {
  const reference = `NDI-LOGIN-${Date.now().toString(36).toUpperCase()}`;
  const mode = d.config.integrations.ndi;
  if (mode === "FORCE_UNAVAILABLE") return { status: "UNAVAILABLE", reference };
  if (mode === "FORCE_NO_MATCH" || !user.taxpayerId) return { status: "NO_MATCH", reference };
  return { status: "WAITING", reference };
}
