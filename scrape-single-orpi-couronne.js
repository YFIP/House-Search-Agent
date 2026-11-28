// scrape-single-orpi-couronne.js
//
// NEW (2026-11-27). Runs Orpi's petite couronne (93/94) towns as their
// own GitHub Actions job, same pattern as scrape-single-orpi.js.
//
// Usage:
//   node scrape-single-orpi-couronne.js rent
//   node scrape-single-orpi-couronne.js sale
//
// Writes output-orpi-couronne.json or output-orpi-couronne-sale.json,
// which merge-and-generate.js picks up.
const fs = require('fs');
const { scrapeOrpiCouronne } = require('./orpi-scraper');
async function main() {
  const searchType = process.argv[2] === 'sale' ? 'sale' : 'rent';
  console.log(`[Orpi couronne] Scraping ${searchType}...`);
  const start = Date.now();
  const result = await scrapeOrpiCouronne(searchType);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`[Orpi couronne] Done in ${elapsed}s: ${result.listings.length} listings${result.error ? ', ERROR: ' + result.error : ''}`);
  const filename = searchType === 'sale' ? 'output-orpi-couronne-sale.json' : 'output-orpi-couronne.json';
  const scrapedAt = new Date().toISOString();
  result.listings.forEach(l => { l.scrapedAt = scrapedAt; });
  fs.writeFileSync(filename, JSON.stringify(result, null, 2));
  console.log(`[Orpi couronne] Wrote ${filename}`);
}
main().then(() => process.exit(0)).catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
