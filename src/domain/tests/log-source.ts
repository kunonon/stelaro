import type { LogSource } from "@/domain/log-sources"

// The source attached to test lines and targets.
export const logSource = (
  pod: string,
  overrides: Partial<LogSource> = {},
): LogSource => ({
  group: "Deployment/shop/web",
  namespace: "shop",
  pod,
  uid: `${pod}-uid`,
  container: "app",
  ...overrides,
})
