// Deployment-only overlay. This file is not part of the change being released.
export const isDestinationUat = () => process.env.STOCK_UAT_HOSTED_BROWSER === "reviewed-preview-movement-destination-v1";
export const destinationUatShops = ["UAT-DEST-SOURCE-20261204", "UAT-DEST-TARGET-20261204"] as const;
