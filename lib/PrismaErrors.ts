import { Prisma } from "@prisma/client";

/** Names the Prisma failures commands expect, so an ordinary refusal isn't reported as a server fault. */
export class PrismaErrors {
  /** The row already exists. */
  static isUniqueViolation(error: unknown): boolean {
    return PrismaErrors.hasCode(error, "P2002");
  }

  /** The row this one points at doesn't exist (any more). */
  static isMissingReference(error: unknown): boolean {
    return PrismaErrors.hasCode(error, "P2003");
  }

  private static hasCode(error: unknown, code: string): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
  }
}
