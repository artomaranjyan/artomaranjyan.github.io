module.exports = {
  content: ["_site/**/*.html", "_site/**/*.js"],
  css: ["_site/assets/css/*.css"],
  output: "_site/assets/css/",
  skippedContentGlobs: ["_site/assets/**/*.html"],
  safelist: {
    standard: ["medium-zoom-overlay", "medium-zoom-image--opened"],
    // The chart builds series class names at runtime. MathJax inserts its own elements.
    greedy: [/^pt-loss-key-/, /^mjx-container$/],
  },
};
