import autoprefixer from "autoprefixer";
import tailwindcss from "tailwindcss";
import dynamicViewportFallback from "./scripts/postcss-dynamic-viewport-fallback.mjs";

export default {
  plugins: [tailwindcss(), dynamicViewportFallback(), autoprefixer()],
};
