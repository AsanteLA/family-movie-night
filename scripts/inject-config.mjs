// Adds browser-safe keys from the build environment to the published config.json,
// so they never have to be committed. Usage: GOOGLE_MAPS_KEY=... node scripts/inject-config.mjs _site
import { readFileSync, writeFileSync } from "node:fs";
const file = `${process.argv[2] || "_site"}/config.json`;
const config = JSON.parse(readFileSync(file, "utf8"));
if (process.env.GOOGLE_MAPS_KEY) {
  config.googleMapsKey = process.env.GOOGLE_MAPS_KEY.trim();
  console.log("Google ratings: on");
} else {
  console.log("Google ratings: off (no GOOGLE_MAPS_KEY secret)");
}
writeFileSync(file, JSON.stringify(config, null, 2));
