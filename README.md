# BLDGDESK

Off-market buildings, on one desk. The deal marketplace for bldgdesk.com.

A complete marketplace for off-market real estate deals. It has no third-party code to install: it needs only Node.js 22.5 or newer.

## Run it on your computer

1. Install Node.js 22 from nodejs.org.
2. Copy `.env.example` to `.env` and set `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
3. In this folder run `npm start`, then open http://localhost:3000.
4. Optional: `npm run seed` adds 14 sample deals, each tagged "Sample". `npm run seed:clear` removes them. Clear them before launch.

## Put it online

Any host that runs Node or Docker and gives you a persistent disk works (Render, Railway, Fly.io, a VPS).

1. Create a web service from this folder. Start command: `npm start`. A `Dockerfile` is included if the host prefers Docker.
2. Attach a persistent disk and set `DATA_DIR` to its path (for example `/data`). The database and every uploaded file live there. Without a persistent disk, everything is lost on each redeploy.
3. Set the environment variables from `.env.example`. At minimum: `NODE_ENV=production`, `TRUST_PROXY=1`, `BASE_URL=https://yourdomain.com`, `SITE_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`.
4. Point your domain at the service. The host provides HTTPS.
5. Back up the `DATA_DIR` disk on a schedule.

## The brand

The site is BLDGDESK. The logo is in `public/index.html` and `public/favicon.svg`; colours and type are the variables at the top of `public/styles.css`. `SITE_NAME` and `SITE_TAGLINE` set the name used in page titles, emails and the footer.

## Taking payments (Pro plan)

1. In Stripe, create a recurring product and copy its price ID into `STRIPE_PRICE_ID`. Put your secret key in `STRIPE_SECRET_KEY`.
2. In Stripe, add a webhook pointing to `https://yourdomain.com/api/billing/webhook` for the events `checkout.session.completed` and `customer.subscription.deleted`. Copy its signing secret into `STRIPE_WEBHOOK_SECRET`.
3. Set `PRO_PRICE_LABEL` to the price shown on the pricing page.

Until Stripe is set up, the upgrade button says billing is not available, and you can grant Pro by hand on the Admin page. Set `CONTACT_REQUIRES_PRO=0` to show seller contact details to every buyer who signs.

## Email

Create a Resend account, verify your domain, and set `RESEND_API_KEY` and `EMAIL_FROM`. Until then, emails (including password-reset and confirmation links) are written to the server log and alerts still appear in each user's dashboard. Email confirmation is enforced automatically once `RESEND_API_KEY` is set.

## Settings worth knowing

- `CONTACT_EMAIL`: shown in the footer and wherever the site says to contact you (upgrade requests, proof of funds, lost two-step phone). Set it before launch.
- `TRUST_PROXY=1` and `TRUSTED_PROXY_HOPS=1`: set when the app sits behind a host's proxy, so sign-in limits and signature records use the visitor's real address.
- `BASE_URL`: must be the public https address. It decides whether cookies are marked secure and which site may post to the app.
- The app is built to run as one instance. Sign-in limits and the email queue live in memory, and the hourly job (deal expiry, weekly digests) assumes it is the only one running.

## What is in it

- Accounts for buyers, owners, brokers (license number required) and admins.
- The tape: every live deal with market, type, size, asking price, cap rate and source. Filters, sorting, search, portfolios.
- Deal pages with a confidential deal room. Address, documents, seller notes and seller contact are hidden until the buyer signs a click-through confidentiality agreement (name, time and IP address are recorded).
- Listing a deal: details, photos, documents, then admin review before it goes live. Owners can mark deals under contract, sold or withdrawn.
- Buy boxes with deal alerts, in the dashboard and by email.
- Watchlist, messages between buyer and seller, and offers the seller can accept, counter or decline.
- Admin page: review queue, feature or take down deals, change roles and plans, disable accounts.
- Free and Pro plans, with Stripe Checkout and a "Manage billing" link to Stripe's customer portal.
- Password reset by email, email confirmation, and two-step sign-in with an authenticator app. In production, admins must turn on two-step sign-in before the Admin page opens.
- Matching: sellers see how many buy boxes a deal fits; matched buyers and Pro members see a new deal `EARLY_ACCESS_HOURS` before the open tape.
- Seller checks: each deal records who is listing it and the owner of record, the lister accepts listing terms, and the reviewer ticks "authority to sell verified".
- Stale-deal control: a live deal comes off the tape after `LISTING_DAYS` unless the seller confirms it, with a warning 7 days before.
- Buyer profiles ("cash buyer", a short description, and "funds verified" set by an admin) shown to sellers.
- Weekly email digest of new deals matching each buyer's buy boxes.
- Market pages by state and a `sitemap.xml` for search engines.
- Invitation links with a count of who joined through them.
- 1031 exchange tracker (45-day and 180-day deadlines).
- Admin metrics for the last 7 days.
- Offers with counters: a seller counters with a price and note; the buyer accepts, revises or withdraws. A new offer replaces the buyer's open one. The seller's contact details open to a buyer once an offer is accepted.
- Figures can be typed the way people write them ("12.5M", "$750k", "18 units"); the cap rate is always calculated from income and price.
- Editing the reviewed details of a live deal sends it back for review; deleting a deal that anyone has signed for hides it and keeps the records.
- Underwriting tool, member forum, news, and pages that search engines can read.
- Automated tests: `npm test`.
- New York City property records: address search, then a report on any building with owner of record, deeds, mortgages, development potential, Buildings Department and ECB violations, and permits. Read live from the city's public data and cached for a day. Free members get `NYC_FREE_REPORTS` reports a day; Pro is unlimited and adds an air rights screen.
- Lender directory (profiles reviewed by an admin) and loan requests that approved lenders can answer.

## New York City property records

This feature calls two public services from your server: NYC Open Data (`data.cityofnewyork.us`) and the city's address search (`geosearch.planninglabs.nyc`). A property report shows the tax lot, deeds and mortgages, Buildings Department and Environmental Control Board violations, permits, the owner registration and housing violations on file with Housing Preservation and Development, and recent sales of similar buildings in the same ZIP code.

The report also shows seller signals (tax lien sale listings including water and sewer debt, open hazardous violations, unpaid penalties, long holds), housing court cases brought by the city, marshal evictions, and the New York Department of State record for an owner that is a company. The Rankings page lists the most active lenders, buyers and sellers from a year of recorded mortgages and deeds of $5 million or more, rebuilt daily.

Not available from public data, and so not in the site: foreclosure lawsuits (lis pendens) and auction dates, which are court records sold by data vendors; phone numbers and emails for owners; and the members of a limited liability company, which New York does not publish.

No account is needed. A free app token from NYC Open Data, set as `NYC_APP_TOKEN`, stops the city from slowing your requests at busy times; get one before launch.

Every query the site sends was run against the live city services on 22 December 2026 and returned the expected fields. The server also checks every source once an hour: Admin, Data feeds shows which ones answered, admins get an alert when one stops, and `/api/health` reports the same for an uptime monitor. If a source is down, a request is retried twice, and a report that was loaded before is shown from the last saved copy with a note. `npm run check:nyc` runs the same check by hand.

## Other things the site does

- **Ask the analyst.** With `ANTHROPIC_API_KEY` set, Pro members can ask a question about a deal's numbers and get a written answer from an AI model. The deal's public figures (and the seller's notes, once the member has signed) are sent; the address and the seller's name never are. Without a key the feature is hidden.
- **Deal feed.** `/feed.xml` is an RSS feed of deals open to everyone. Any feed reader, or a service that posts a feed to a WhatsApp, Slack or email list, can follow it. Each public deal page also has WhatsApp, email and copy-link share buttons.
- **Install on a phone.** The site can be added to a phone's home screen and opens like an app (`/manifest.webmanifest`).
- **Markets map.** The Markets page shows deals by state on a grid map. Deals are never pinned to a street map, because addresses are confidential.

## Before launch

- The terms, privacy policy and confidentiality agreement are starting drafts. Have an attorney replace them. The agreement text is in `public/app.js` (`ndaText`); bump `NDA_VERSION` in `server.js` when it changes.
- The site charges the buyer a fee of 1% of the purchase price at closing (`FEE_PERCENT`). In most states, including New York, being paid a fee that depends on a real estate sale closing requires a real estate broker's license. Have counsel confirm who may lawfully charge and collect this fee before the first deal closes.
- Remove sample deals with `npm run seed:clear`.

## Files

- `server.js` - web server and every API route
- `db.js` - database tables (SQLite, stored in `DATA_DIR/app.db`)
- `public/` - the site itself (`index.html`, `app.js`, `styles.css`)
- `seed.js` - sample deals
