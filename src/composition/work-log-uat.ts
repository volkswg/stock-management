// UAT-only constants. Do not merge this preview overlay into the release branch.
export const workLogUatEnabled = () => process.env.STOCK_UAT_HOSTED_BROWSER === "reviewed-preview-work-logs-uat-v1";
export const workLogUatEmployees = [
  { id: "UAT-WORK-LOG-20261130-USER", name: "UAT Test Employee" },
  { id: "UAT-WORK-LOG-20261130-SMOKE", name: "UAT Verification Employee" },
] as const;
export const workLogUatShopIds: ReadonlySet<string> = new Set(["UAT-WORK-LOG-CENTRAL", "UAT-WORK-LOG-NORTH"]);
