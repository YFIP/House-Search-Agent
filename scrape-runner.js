// netlify/functions/scrape-runner.js
// Scoped to Barnes only. Handles the "Next listings" AJAX pagination
// (javascript:annonces_suivantes()) to reach up to MAX_LISTINGS before any
// price/room/etc. filtering happens — filtering is applied later, in
// search.js, on the full pulled set.
//
// FIXES (this pass), three separate issues found:
//
// 1. This file never called extractDetailFeatures() on the summary-card
//    text at all — elevator/balcony/furnished only ever came from the
//    (optional, see #2) detail-page enrichment step. Added a summary-card
//    pass in scrapeBarnes(), same pattern already proven for Junot/
//    DanielFeau/Book-a-Flat/Perenium/Barnes-Suburbs, so these fields have
//    a real value even before/without detail-page enrichment.
//
// 2. `fetchDetails` defaulted to `false`, meaning any call site that
//    forgot to explicitly opt in got a furnished-blind dataset with no
//    indication anything was wrong. Given elevator/balcony/furnished are
//    genuinely richer on the detail page (per the live evidence in this
//    file's own comments), defaulted to `true` instead — the caller can
//    still explicitly pass `fetchDetails: false` to skip it if needed for
//    a time-budget reason.
//
// 3. enrichWithDetails() used `{ ...listing, ...details[i] }`, which (a)
//    unconditionally overwrote elevator/balcony/furnished with a failed
//    fetch's nulls, erasing whatever the new summary-card pass (#1) had
//    already found, and (b) added bathroomsFromDetail/bedroomsFromDetail
//    as their OWN new keys on the listing object without ever merging
//    them into the actual bathrooms/bedrooms fields the rest of the app
//    reads — meaning that data was captured then silently discarded.
//    Rewritten to use the shared mergeFeature() helper and to merge into
//    the correct field names.

const { getBarnesConfig } = require('./source-config');
const parseListing = require('./parse-listing');
const { extractDetailFeatures, mergeFeature } = require('./parse-listing');

// FIX (2026-08-31): rent and sale used different, tiered caps (rent:
// 200 listings/15 page-clicks, sale: 1000/50) based on the live listing
// counts observed when this was first built (146 rent vs 938 sale).
// Per explicit request, rent now gets the same exhaustive caps as sale
// — "check every possible page" — rather than stopping early just
// because rent's inventory happened to be smaller at verification time.
const MAX_LISTINGS_BY_TYPE = { rent: 1000, sale: 1000 };
const MAX_PAGE_CLICKS_BY_TYPE = { rent: 50, sale: 50 };
const DETAIL_FETCH_CONCURRENCY = 3;

async function getBrowser() {
  const browserWSEndpoint = process.env.CATALYST_CDP_URL;

  if (browserWSEndpoint) {
    const puppeteerCore = require('puppeteer-core');
    const browser = await withTimeout(
      puppeteerCore.connect({
        browserWSEndpoint,
        defaultViewport: { width: 1920, height: 1080 }
      }),
      30000,
      'Connecting to remote browser (CATALYST_CDP_URL)'
    );
    return { browser, mode: 'remote' };
  }

  const puppeteer = require('puppeteer');
  const browser = await withTimeout(
    puppeteer.launch({
      headless: true,
      defaultViewport: { width: 1920, height: 1080 },
      args: ['--disable-dev-shm-usage', '--disable-gpu', '--no-sandbox', '--disable-setuid-sandbox']
    }),
    30000,
    'Launching local Chrome via Puppeteer'
  );
  return { browser, mode: 'local' };
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Timed out after ${ms}ms: ${label}`)), ms)
    )
  ]);
}

async function dismissCookieBanner(page) {
  await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll('button'));
    for (const btn of candidates) {
      const t = (btn.innerText || '').toLowerCase();
      if (t.includes('autoriser') || t.includes('accepter') || t.includes('accept')) {
        btn.click();
        break;
      }
    }
  }).catch(() => {});
}

async function countUniqueListings(page, selector) {
  return page.evaluate((sel) => {
    const anchors = Array.from(document.querySelectorAll(sel));
    return new Set(anchors.map(a => a.href)).size;
  }, selector);
}

async function collectWithPagination(page, config, maxListings, maxPageClicks) {
  let previousCount = 0;
  let clicks = 0;

  page.on('console', msg => console.log(`[Barnes][page console] ${msg.type()}: ${msg.text()}`));
  page.on('pageerror', err => console.log(`[Barnes][page error] ${err.message}`));

  while (clicks < maxPageClicks) {
    const currentCount = await countUniqueListings(page, config.waitForSelector);

    console.log(`[Barnes] Unique listings on page: ${currentCount} (after ${clicks} click(s))`);

    if (currentCount >= maxListings) break;
    if (clicks > 0 && currentCount === previousCount) {
      console.log('[Barnes] No new listings after triggering "Next listings" — reached the end of real results.');
      break;
    }

    const nextButton = await page.$(config.nextPageSelector);
    if (!nextButton) {
      console.log('[Barnes] "Next listings" button not found — assuming all results already loaded.');
      break;
    }

    previousCount = currentCount;

    const calledDirectly = await page.evaluate(() => {
      if (typeof window.annonces_suivantes === 'function') {
        try {
          window.annonces_suivantes();
          return 'called';
        } catch (e) {
          return `threw: ${e.message}`;
        }
      }
      return 'not found on window';
    });
    console.log(`[Barnes] Direct function call result: ${calledDirectly}`);

    if (calledDirectly === 'not found on window') {
      console.log('[Barnes] Falling back to simulated click...');
      await nextButton.click().catch(e => console.log(`[Barnes] Click threw: ${e.message}`));
    }

    try {
      await page.waitForFunction(
        (sel, prev) => {
          const anchors = Array.from(document.querySelectorAll(sel));
          return new Set(anchors.map(a => a.href)).size > prev;
        },
        { timeout: 10000 },
        config.waitForSelector,
        previousCount
      );
    } catch (e) {
      console.log('[Barnes] Timed out waiting for more listings to load after triggering pagination.');
      break;
    }

    clicks++;
  }

  return page.evaluate(config.extract);
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await fn(items[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  await Promise.all(workers);
  return results;
}

// Barnes office/shop listings: annual rent or an Office/Commercial title.
const NOT_HOME_RE = /€\s*[\d.,\s\u202f]+\/\s*(year|an)\b|\b(office|offices|commercial premises|retail space|shop|business premises|bureaux?|local commercial)\s+(for rent|for sale|à louer|à vendre)\b|property type\s*:?\s*(office|commercial|retail|business)/i;

const YEAR_PRICE_RE = /€\s*[\d.,\s\u202f]+\/\s*(year|an)\b/i;
const MONTH_PRICE_RE = /€\s*[\d.,\s\u202f]+\/\s*(month|mois)\b/i;

async function fetchListingDetails(browser, url, attempt = 1) {
  let page;
  try {
    page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
    await page.setDefaultNavigationTimeout(20000);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });

    const { bodyText, headline } = await page.evaluate(() => {
      const visible = document.body.innerText || '';
      const all = document.body.textContent || '';
      const spaced = all.replace(/([a-z])([A-Z])/g, '$1 $2');
      const h1 = document.querySelector('h1');
      return {
        bodyText: visible + ' ' + spaced,
        headline: (h1 ? h1.innerText : '') + ' | ' + document.title
      };
    });

    await page.close();
    const features = extractDetailFeatures(bodyText);
    // Offices / shops are listed with an ANNUAL rent ("€ 59,057 / year")
    // and were showing up as €59k/month "apartments". Flag them here.
    // Only trust the title/heading (menus mention "Offices" on every page),
    // or an annual price with no monthly price anywhere on the page.
    features.notHome = NOT_HOME_RE.test(headline) ||
      (YEAR_PRICE_RE.test(bodyText) && !MONTH_PRICE_RE.test(bodyText));
    return features;
  } catch (error) {
    if (page) { try { await page.close(); } catch (e) {} }

    if (attempt === 1) {
      console.log(`[Barnes] Detail fetch failed for ${url} (attempt 1): ${error.message} — retrying once...`);
      return fetchListingDetails(browser, url, 2);
    }

    console.log(`[Barnes] Detail fetch failed for ${url} (attempt 2, giving up): ${error.message}`);
    return { elevator: null, balcony: null, furnished: null, bathroomsFromDetail: null, bedroomsFromDetail: null, notHome: false };
  }
}

async function enrichWithDetails(browser, listings) {
  console.log(`[Barnes] Fetching detail pages for ${listings.length} listings (concurrency: ${DETAIL_FETCH_CONCURRENCY})...`);
  const start = Date.now();
  let completed = 0;

  const details = await mapWithConcurrency(listings, DETAIL_FETCH_CONCURRENCY, async (listing) => {
    const result = await fetchListingDetails(browser, listing.url);
    completed++;
    if (completed % 10 === 0 || completed === listings.length) {
      const elapsed = ((Date.now() - start) / 1000).toFixed(0);
      console.log(`[Barnes] Detail progress: ${completed}/${listings.length} (${elapsed}s elapsed)`);
    }
    return result;
  });

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`[Barnes] Detail fetch complete in ${elapsed}s`);

  // FIXED: was `{ ...listing, ...details[i] }` — unconditionally
  // overwrote elevator/balcony/furnished with a failed fetch's nulls,
  // and left bathroomsFromDetail/bedroomsFromDetail stranded as unused
  // extra keys instead of merging them into bathrooms/bedrooms.
  const dropped = listings.filter((l, i) => details[i].notHome).length;
  if (dropped) console.log(`[Barnes] Dropped ${dropped} office/commercial listings (annual rent).`);
  return listings.filter((l, i) => !details[i].notHome).map((listing) => {
    const d = details[listings.indexOf(listing)];
    return {
      ...listing,
      elevator: mergeFeature(d.elevator, listing.elevator),
      balcony: mergeFeature(d.balcony, listing.balcony),
      furnished: mergeFeature(d.furnished, listing.furnished),
      bathrooms: listing.bathrooms != null ? listing.bathrooms : d.bathroomsFromDetail,
      bedrooms: listing.bedrooms != null ? listing.bedrooms : d.bedroomsFromDetail
    };
  });
}

// FIX (2026-08-31): scrapeBarnes() previously scraped ONE aggregate URL
// (.../france/paris.html) using its "Load more" AJAX pagination alone.
// Confirmed live this was badly under-counting: the aggregate page
// topped out around 162 rent listings, while Barnes' own dedicated
// per-arrondissement pages show real counts that don't add up anywhere
// close to that (16th ème alone: 49; 7th ème alone: 21 — and there are
// 20 arrondissements). Whether the aggregate page's AJAX endpoint has
// a server-side cap or our own pagination loop was timing out on a
// later batch isn't fully diagnosable from outside — either way, the
// per-arrondissement pages are the more reliable source of truth, so
// scrapeBarnes() now iterates all 20 of them (1er, 2eme, ... 20eme),
// running the SAME collectWithPagination loop on each (several
// arrondissements — like the 16th — have enough listings to need their
// own "Load more" clicks too), and dedupes by URL across all of them.
const ARRONDISSEMENT_SLUGS = [
  '1er', '2eme', '3eme', '4eme', '5eme', '6eme', '7eme', '8eme', '9eme', '10eme',
  '11eme', '12eme', '13eme', '14eme', '15eme', '16eme', '17eme', '18eme', '19eme', '20eme'
];

function arrondissementUrl(baseUrl, slug) {
  // baseUrl looks like .../france/paris.html -> .../france/paris-16eme.html
  return baseUrl.replace(/paris\.html$/, `paris-${slug}.html`);
}

async function scrapeBarnes(searchType, options = {}) {
  const { fetchDetails = true } = options;
  const { key, config } = getBarnesConfig(searchType);
  let browser;

  try {
    const conn = await getBrowser();
    browser = conn.browser;
    console.log(`✅ Connected to browser (${conn.mode} mode)`);

    const maxListings = MAX_LISTINGS_BY_TYPE[config.searchType] || 200;
    const maxPageClicks = MAX_PAGE_CLICKS_BY_TYPE[config.searchType] || 15;

    const allRaw = [];
    const seenUrls = new Set();

    for (const slug of ARRONDISSEMENT_SLUGS) {
      const url = arrondissementUrl(config.url, slug);
      let page;
      try {
        page = await browser.newPage();
        await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
        await page.setDefaultNavigationTimeout(30000);
        await page.setDefaultTimeout(30000);

        console.log(`[${key}] Navigating to ${url}`);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(err => {
          console.warn(`[${key}] Navigation warning (${slug}): ${err.message}`);
        });

        await dismissCookieBanner(page);

        try {
          await page.waitForSelector(config.waitForSelector, { timeout: 15000 });
        } catch (e) {
          console.warn(`[${key}] Selector timeout on ${slug} ("${config.waitForSelector}") — likely zero listings in this arrondissement, continuing.`);
          await page.close();
          continue;
        }

        try {
          await page.waitForFunction(
            () => typeof window.annonces_suivantes === 'function',
            { timeout: 15000 }
          );
        } catch (e) {
          console.warn(`[${key}] annonces_suivantes never became available on ${slug} within 15s — pagination will likely fail or fall back to a click.`);
        }

        const rawForArr = await collectWithPagination(page, config, maxListings, maxPageClicks);
        let newCount = 0;
        for (const item of rawForArr) {
          if (seenUrls.has(item.url)) continue;
          seenUrls.add(item.url);
          allRaw.push(item);
          newCount++;
        }
        console.log(`[${key}] ${slug}: ${rawForArr.length} on page, ${newCount} new (running total ${allRaw.length})`);

        await page.close();
      } catch (arrError) {
        console.warn(`[${key}] Error scraping arrondissement ${slug}: ${arrError.message} — continuing with the rest.`);
        if (page) { try { await page.close(); } catch (e) {} }
      }
    }

    console.log(`[${key}] Raw extracted across all arrondissements (pre-filter): ${allRaw.length}`);

    const parsed = allRaw.filter(item => {
      if (NOT_HOME_RE.test(item.rawText)) {
        console.log(`[Barnes] Skipping office/commercial card: ${item.url}`);
        return false;
      }
      return true;
    }).map(item => {
      const listing = parseListing(item.rawText);
      const details = extractDetailFeatures(item.rawText);
      listing.url = item.url;
      listing.source = 'Barnes';
      listing.searchType = config.searchType;
      listing.isExactListing = true;
      listing.elevator = details.elevator;
      listing.balcony = details.balcony;
      listing.furnished = details.furnished;
      if (listing.bathrooms == null) listing.bathrooms = details.bathroomsFromDetail;
      if (listing.bedrooms == null) listing.bedrooms = details.bedroomsFromDetail;
      return listing;
    });

    const finalListings = fetchDetails
      ? await enrichWithDetails(browser, parsed)
      : parsed;

    if (browser.disconnect) await browser.disconnect();
    else await browser.close();

    return { source: 'Barnes', searchType: config.searchType, listings: finalListings, error: null };

  } catch (error) {
    console.error(`[Barnes] Error: ${error.message}`);
    if (browser) {
      try {
        if (browser.disconnect) await browser.disconnect();
        else await browser.close();
      } catch (e) {}
    }
    return { source: 'Barnes', searchType, listings: [], error: error.message };
  }
}

module.exports = { scrapeBarnes };
