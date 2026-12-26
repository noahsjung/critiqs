/** Most extra Critiqs AI credits an admin may allow in a month. */
export const MAX_OVERAGE_CAP = 100_000_000;

/**
 * Whether a numeric overage cap is a valid whole number of credits within
 * the allowed range (`0` to `MAX_OVERAGE_CAP`). Rejects non-finite values
 * (`Infinity`, `NaN`), fractions, negative numbers, and values above the limit.
 */
export function isValidOverageCapNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_OVERAGE_CAP;
}

/** Error message shown when an overage cap value is out of range or not a whole number. */
export const OVERAGE_CAP_INVALID_MESSAGE = `The cap must be a whole number of credits from 0 to ${MAX_OVERAGE_CAP.toLocaleString("en-US")}, none, or the plan's default.`;
