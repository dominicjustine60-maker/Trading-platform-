/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#060A12",      // page background
        navy: "#0B1220",     // sidebar
        panel: "#0F172A",    // cards
        line: "#1C2842",     // borders
        muted: "#8A97B1",    // secondary text
        accent: "#3B82F6",   // blue accent
        profit: "#22C55E",
        loss: "#EF4444",
      },
      fontFamily: { sans: ["Manrope", "system-ui", "sans-serif"] },
      borderRadius: { xl2: "1.125rem" },
    },
  },
  plugins: [],
};
