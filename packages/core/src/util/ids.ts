import type { IdGenerator } from "../ports/index.js";

export const randomIds: IdGenerator = {
  next: (prefix) => (prefix ? `${prefix}_` : "") + crypto.randomUUID().replace(/-/g, "").slice(0, 20),
};
