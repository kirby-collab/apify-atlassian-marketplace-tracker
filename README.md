# Atlassian Marketplace Scraper: Jira & Confluence App Reviews

**Atlassian Marketplace scraper** and tracker for **Jira apps** and **Confluence apps**. Track any public app on [Atlassian Marketplace](https://marketplace.atlassian.com) and get clean, structured data: listing details, ratings, review counts, installs, downloads, categories, supported hosting (Cloud, Server, Data Center), **pricing**, versions, and public vendor details. Optionally pull **app reviews** with vendor replies. Run it on a schedule and the tracker compares each run with the previous one, so you see **rating changes, new reviews, version updates, and pricing changes**.

This Actor works as an Atlassian Marketplace API alternative for spreadsheets, market research, AI agents, and MCP clients. Built HTTP-only (no browser, no proxy, no Atlassian API key needed), so runs are fast and cheap. You pay only for app snapshots and reviews that are actually returned.

## What you can do with it

- **Competitor monitoring for Atlassian app developers**: watch competitor ratings, installs, releases, review activity, and pricing changes over time.
- **Jira and Confluence app reviews analysis**: export app reviews, star ratings, hosting types, and vendor replies for sentiment analysis or product research.
- **Atlassian Marketplace research**: collect apps for a search keyword with their pricing and ratings to size a niche or find gaps in the market.
- **Marketplace partner leads**: collect public vendor names, Marketplace vendor pages, support links, and documentation links.
- **Software selection**: compare the pricing and reviews of Cloud, Server, and Data Center apps before choosing one.
- **AI agents and MCP**: stable, typed JSON fields with a documented dataset schema, ready for pipelines and agents.

## How to scrape Atlassian Marketplace

1. Open the **Input** tab.
2. Add Atlassian Marketplace app keys or URLs, search keywords, or both.
3. Optionally choose Cloud, Server, or Data Center hosting and set the maximum number of apps and reviews.
4. Click **Start**.
5. Open the **Output** tab and download the dataset as JSON, CSV, Excel, XML, or HTML.

## What data the Atlassian Marketplace scraper extracts

| Field | Type | Description |
| --- | --- | --- |
| appKey, appId, appUrl | string | App key, listing ID, and Marketplace URL |
| name, tagline, appDescription | string | App listing details |
| rating, reviewCount | number | Public average rating and total number of public reviews |
| ratingDistribution | object | Review counts for each star rating |
| totalInstalls, totalUsers, downloads | number | Adoption figures reported by Atlassian |
| hosting, worksWith | array | Available hosting types and compatible Atlassian products |
| latestVersions | array | Latest version, release date, and deployment type per hosting type |
| categories, keywords | array | Listing categories and keywords |
| pricingPlans | array | Published price tiers, billing intervals, and renewal prices |
| developerName, developerUrl | string | Vendor name and Marketplace vendor page |
| changeStatus, changes | string, array | Changes detected since the previous run |

## Input

See the Input tab for full configuration options.

| Field | Description |
| --- | --- |
| `appUrls` | App keys or URLs, e.g. `is.origo.jira.tempo-plugin` or `https://marketplace.atlassian.com/apps/6572/timesheets-by-tempo-jira-time-tracking` |
| `searchQueries` | Atlassian Marketplace search keywords; apps are tracked in search-result order |
| `hosting` | `all` (default), `cloud`, `server`, or `datacenter` |
| `maxApps` | Maximum total number of unique apps (default 24). Direct apps are processed before search keywords |
| `includeReviews` | Also scrape reviews (default true) |
| `maxReviewsPerApp` | Max reviews per app (default 20, up to 2000) |
| `reviewSort` | `newest`, `helpful`, `highest_rated`, or `lowest_rated` |
| `includePricing` | Include published pricing tiers (default true) |
| `trackChanges` | Compare with the previous run of the same monitor (default true) |
| `monitorName` | Keep separate histories, e.g. per competitor set or schedule |
| `outputChangesOnly` | Output only changed apps and new reviews after the baseline (unchanged snapshots are not charged) |

Example input:

```json
{
  "appUrls": ["is.origo.jira.tempo-plugin", "https://marketplace.atlassian.com/apps/1219004/worklogs-time-tracking-time-reports-timesheets"],
  "searchQueries": ["time tracking"],
  "hosting": "cloud",
  "maxApps": 10,
  "includeReviews": true,
  "maxReviewsPerApp": 20,
  "includePricing": true,
  "trackChanges": true,
  "monitorName": "default"
}
```

## Output

The dataset mixes two record types, distinguished by `recordType`. You can download the dataset in various formats such as JSON, HTML, CSV, or Excel.

**App snapshot** (`recordType: "app"`, shortened example):

```json
{
  "recordType": "app",
  "status": "found",
  "appKey": "com.example.time-tracker",
  "appId": "123456",
  "appUrl": "https://marketplace.atlassian.com/apps/123456/example-time-tracker",
  "name": "Example Time Tracker",
  "tagline": "Track time and create reports",
  "rating": 4.5,
  "reviewCount": 120,
  "ratingDistribution": { "star5": 80, "star4": 25, "star3": 8, "star2": 4, "star1": 3 },
  "totalInstalls": 5100,
  "hosting": ["cloud"],
  "worksWith": ["jira"],
  "categories": ["Time tracking"],
  "pricingSummary": "Free plan available. From $12/month (cloud, 15 users)",
  "pricingPlans": [
    { "hosting": "cloud", "name": "15 users", "priceLabel": "$12/month", "priceUsd": 12, "renewalPriceUsd": 12, "interval": "month", "monthsValid": 12, "unitCount": 15, "priceType": "fixed", "editionType": "user-tier", "licenseType": "COMMERCIAL" }
  ],
  "hasFreePlan": true,
  "developerName": "Example Vendor",
  "developerUrl": "https://marketplace.atlassian.com/vendors/100001/example-vendor",
  "changeStatus": "changed",
  "changes": [{ "field": "reviewCount", "before": 119, "after": 120 }],
  "scrapedAt": "2025-01-15T12:00:00.000Z"
}
```

**Review** (`recordType: "review"`):

```json
{
  "recordType": "review",
  "appKey": "com.example.time-tracker",
  "appId": "123456",
  "appName": "Example Time Tracker",
  "reviewId": "000000000000000000000001",
  "reviewUrl": "https://marketplace.atlassian.com/apps/123456/example-time-tracker?reviewId=000000000000000000000001",
  "rating": 5,
  "reviewDate": "2025-01-14T09:30:00.000Z",
  "body": "This app works well for our team.",
  "hosting": "cloud",
  "totalVotes": 3,
  "helpfulVotes": 3,
  "developerReply": "Thank you for your feedback.",
  "isNewSinceLastRun": true,
  "scrapedAt": "2025-01-15T12:00:00.000Z"
}
```

A run summary (apps found, not found, failed, filtered out, reviews scraped, baseline/changed/unchanged apps, and charged events) is saved to the key-value store under `SUMMARY`.

## Change tracking

With `trackChanges` on, each monitor (`monitorName`) keeps the last snapshot of every app in a named key-value store. Different hosting filters keep separate histories. On later runs each app gets a `changeStatus`:

- `baseline`: first time this monitor sees the app
- `changed`: rating, review count, pricing, versions, name, or vendor changed, or new reviews appeared
- `unchanged`: nothing changed

Schedule the Actor (for example daily) with the same `monitorName` to build a history of changes. Turn on `outputChangesOnly` to receive only changed apps and new reviews.

## Pricing

Pay per event:

- **App snapshot** (`app-snapshot`): **$0.0025** per app ($2.50 per 1,000 apps), charged once per app listing successfully scraped, including pricing when requested.
- **Review** (`review-scraped`): **$0.0008** per review ($0.80 per 1,000 reviews), charged once per review returned.

For example, 10 apps with 20 reviews each cost $0.025 + $0.16 = **$0.185** in result events. Check the Actor's Pricing tab for current prices.

Apps that are not found, blocked, failed, filtered out by hosting, or invalid are never charged, and snapshots hidden by `outputChangesOnly` are not charged. The Actor stops when it reaches the maximum charge you set for the run.

## Tips for faster, cheaper Atlassian Marketplace scraping

- Set `includeReviews` to `false` when you only need ratings, installs, and pricing.
- Set `includePricing` to `false` when you don't need price tiers.
- Choose a single `hosting` type to make fewer requests per app.
- Use Apify schedules, the Apify API, webhooks, or integrations to send results to your own workflow. See the Actor's **API** tab.

## FAQ

### Do I need an Atlassian account or API key?

No. The Actor reads publicly available Atlassian Marketplace data. No Atlassian login is required.

### Can I scrape both Jira apps and Confluence apps?

Yes. Search for any keyword or enter specific apps. The `worksWith` field lists compatible products such as Jira and Confluence.

### Where do I find an app key?

The app key is returned as `appKey` in every result. If you only have the Marketplace page, paste the page URL instead; the Actor resolves it automatically.

### Does the hosting filter affect reviews?

Yes. When you choose Cloud, Server, or Data Center, only apps available for that hosting are returned, along with that hosting's pricing and reviews. The app-level `rating` and `reviewCount` always cover all hosting types.

### Why can ratings differ from values elsewhere in the API?

The Actor uses the public reviews data shown on Marketplace listing pages. Some other Atlassian endpoints include additional historical reviews and can report different totals.

### Does the Actor include private customer or license data?

No. It does not collect private licenses, customer accounts, or reviewer profiles. Reviewer names and profile links are not included in the output.

### Can I schedule this Actor to monitor pricing and app reviews?

Yes. Create an Apify schedule and keep the same `monitorName`. Use `outputChangesOnly` to get only changes.

### What happens if Atlassian Marketplace is temporarily unavailable?

The Actor paces requests and retries timeouts, HTTP 429, and server errors automatically. If a requested app cannot be retrieved, it returns a free error record.

## Disclaimer and support

This Actor only extracts publicly available information from Atlassian Marketplace. Your results could contain personal data, for example in review text. Personal data is protected by the GDPR in the European Union and by other regulations around the world. Use personal data only if you have a legitimate reason to do so. If you're unsure whether your reason is legitimate, consult your lawyers.

This Actor is independent and is not affiliated with or endorsed by Atlassian. If you find a problem or have a suggestion, open a report in the Actor's **Issues** tab.
