import distribution from "../../packages/shared/src/distribution.json" with { type: "json" };

export const mobileDevAppId = `${distribution.runtime.id}.dev`;
export const mobileDevScheme = `${distribution.runtime.namespace}-dev`;
