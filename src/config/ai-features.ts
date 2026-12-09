type AiFeature = "movement" | "product_name" | "order_photo_search";

export function aiFeatureEnabled(feature: AiFeature, env: NodeJS.ProcessEnv): boolean {
  if (env.AI_FEATURE !== undefined) {
    try {
      const flags: unknown = JSON.parse(env.AI_FEATURE);
      return flags !== null && typeof flags === "object" && !Array.isArray(flags) &&
        Object.hasOwn(flags, feature) && (flags as Record<string, unknown>)[feature] === true;
    } catch {
      return false;
    }
  }

  const preview = env.VERCEL_ENV === "preview";
  switch (feature) {
    case "movement":
      return preview || (env.AI_MOVEMENT_ENABLED ?? env.STOCK_MOVEMENT_AI_ENABLED) === "true";
    case "product_name":
      return preview || (env.AI_PRODUCT_NAME_ENABLED ?? env.STOCK_PRODUCT_NAME_ENABLED) === "true";
    case "order_photo_search":
      return (env.AI_ORDER_PHOTO_SEARCH_ENABLED ?? env.STOCK_ORDER_IMAGE_SEARCH_ENABLED) === "true";
  }
}
