const { withGradleProperties, withSettingsGradle } = require("expo/config-plugins");

module.exports = function withTailnetNotifications(config) {
  withGradleProperties(config, (mod) => {
    mod.modResults.push({ type: "property", key: "t3TailnetNotifications", value: "true" });
    return mod;
  });
  return withSettingsGradle(config, (mod) => {
    const marker = "expoAutolinking.useExpoModules()";
    if (!mod.modResults.contents.includes(marker)) {
      throw new Error("Cannot isolate notification dependencies in this Android template.");
    }
    mod.modResults.contents = mod.modResults.contents.replace(
      marker,
      "expoAutolinking.exclude = (expoAutolinking.exclude ?: []) + ['expo-notifications', '@clerk/expo-native-components', '@clerk/expo']\n" +
        marker,
    );
    return mod;
  });
};
