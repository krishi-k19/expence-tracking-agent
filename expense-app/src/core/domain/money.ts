import { Prisma } from "@prisma/client";
import { HttpError } from "@/core/http";

const AMOUNT_PATTERN = /^\d{1,7}(\.\d{1,2})?$/;
const MAX_AMOUNT = "999999.99";

export function parseAmount(input: unknown): string {
  if (typeof input !== "string" && typeof input !== "number") {
    throw new HttpError(422, "Amount is required");
  }
  const s = String(input).trim();
  if (!AMOUNT_PATTERN.test(s)) {
    throw new HttpError(422, "Invalid amount; use digits with up to two decimals, e.g. 12.50");
  }
  const value = new Prisma.Decimal(s);
  if (value.lte(0)) throw new HttpError(422, "Amount must be greater than zero");
  if (value.gt(new Prisma.Decimal(MAX_AMOUNT))) {
    throw new HttpError(422, "Amount exceeds the maximum allowed");
  }
  return value.toFixed(2);
}

export function toDecimal(s: string): Prisma.Decimal {
  return new Prisma.Decimal(s);
}
