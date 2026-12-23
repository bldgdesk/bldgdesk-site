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


## New-deal emails

A member with buy boxes hears only about deals that fit one, and hears early. A member with no buy box gets one email for every deal when it opens to all members, with its public facts and a link, until they set a buy box up. The seller is skipped. WhatsApp follows the same rule. Each email carries a one-click stop link, and members can switch the emails on or off under Dashboard, Account. Set `MAILING_ADDRESS` so the footer carries a postal address, which U.S. law requires on marketing email. `DEAL_EMAILS=0` turns the feature off. Resend's free plan sends at most 100 emails a day.

## WhatsApp

One business number on Meta's official WhatsApp Cloud API, private chats only. The site does not automate WhatsApp groups: Meta's group feature for businesses is limited to verified accounts and 8 people, and unofficial automation gets numbers banned.

What it does:

- A member connects under Dashboard, Account. The site shows a one-time code; the member sends `JOIN 123456` from their own WhatsApp. That proves the number is theirs and records their consent.
- New deals are sent to connected members by the same rule as email: only matching deals, early, to members with a buy box; every deal, when it opens, to members without one. Only public facts and a link are sent.
- Members can message the number. An assistant answers questions about deals and about their own agreements and offers, and passes call and tour requests to the seller through the deal room. It is never given a deal's address, seller or documents. `TEAM` reaches a person (listed under Admin, WhatsApp), `STOP` ends deal messages, `START` resumes them.
- For a WhatsApp group you run by hand, admins and the deal's owner have a "Copy group post" button on each live deal.

Setup, once:

1. In Meta Business Manager, create a business portfolio and a WhatsApp Business Account, and add a phone number that is not already on WhatsApp. Complete business verification.
2. At developers.facebook.com, create an app with the WhatsApp product. Note the Phone number ID and the App secret. Create a System User with a permanent token that has `whatsapp_business_messaging`.
3. Set `WHATSAPP_NUMBER`, `WHATSAPP_PHONE_ID`, `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET` and a `WHATSAPP_VERIFY_TOKEN` of your choosing on the host.
4. In the app's WhatsApp configuration, set the webhook to `https://your-domain/api/whatsapp/webhook` with the same verify token, and subscribe to `messages`.
5. Create a message template named `new_deal` (category Marketing, language English US) with the body `New on BLDGDESK: {{1}}. {{2}}. See it: {{3}}` and, once approved, set `WHATSAPP_DEAL_TEMPLATE=new_deal`. Without it, deals reach only members who wrote within the last 24 hours.
6. Set `ANTHROPIC_API_KEY` to turn the assistant on. Without it, members' messages are passed to the admins.

Meta charges per template message sent. Free-form replies within 24 hours of a member's message are not charged.


## Sales news, the Data page and prompts

- **Sales news.** The city refreshes its public deed file about once a month, so sales appear in batches: after each refresh the site works through the new deeds at up to 15 articles a day. Once a day the site reads deeds newly recorded with the city at or above `NEWS_MIN_PRICE` (default $2,000,000) and writes a short article for each under News, signed BLDGDESK Research. Each article has its own page for search engines and links to the property record and the deed. Partial interests, multi-lot deeds, condo units and transfers with the same name on both sides are left out. Companies are named as recorded; private individuals are not named. Admins can delete an article or fetch new sales on demand from the News page. `AUTO_NEWS=0` turns it off.
- **News leads.** Signed-in members can send a lead from the News page. Leads are held until an admin edits and publishes or discards them under Admin, News leads. One- and two-family house sales are left out of the sales news.
- **What stays sealed.** A listing's public title and summary are refused at save time if they hold the street address, a phone number, an email, an outside link, or the name of the owner, contact or lister. Every WhatsApp message is checked again before it is sent; a reply that would name an address, person, phone, email or outside link is held back, logged for the team under Admin, WhatsApp, and replaced with a pointer to the deal room.
- **House deal summary and original material.** Each deal has a summary page in one house layout at `/deals/<id>/book`, open after signing, with print or save as PDF. A broker's offering memorandum goes under Original material on the listing form: only the lister and admins can open it, and buyers are never told it exists.
- **Data.** The navigation item "Data" opens a page linking property records, rankings, air rights and recorded sales.
- **Prompts.** A visitor who is not signed in sees one dismissible invitation to join, after opening a second deal or a third article. A new buyer sees one welcome prompt pointing to buy boxes and WhatsApp. Each shows once per browser.


## More data pages

All of these read the same public city records as the property report.

- **Borough pages** (`/nyc/brooklyn` and the other four, public). Off-market deals in the borough, a monthly sales report, a year of sales and prices, and recorded sales. The monthly report is also posted under News once per borough per month.
- **Find a lender** (`/lender-match`). Lenders ranked by mortgages recorded in the past two years on comparable property: same borough, same kind of building, same loan size, with up to three example loans each. The first search for a combination can take a minute; results are kept for the cache period. Free members see the top three.
- **Distressed buildings** (`/distressed`). Buildings on the latest city tax lien sale list by borough, largest first. Free members see the first ten.
- **Seller signals score.** Each property report carries a 0 to 100 score that adds up public-record facts (lien list, long hold, an old mortgage, violations, court cases). It is labelled as not a prediction. The city does not record loan maturity dates, so "loan may be near its end" is inferred from the age of the last mortgage.
- **Watch alerts.** Every saved property is checked once a day; its saver gets an alert and an email when a new deed, mortgage, permit or violation is recorded.
- **Property map** (`/map`). Recorded sales, the lien list, or the largest buildings in view. Map images come from OpenStreetMap's public tile service, which is meant for light use; if traffic grows, switch to a paid tile provider by changing the tile address in `public/app.js` and the image source in the security header in `server.js`.

Checked against the live city data on December 23, 2026. Three things learned: the city's deed and mortgage file is refreshed about monthly, so recorded sales, new-loan alerts and lender rankings run up to a month behind; the latest lien sale list in the city's file is the June 2025 final sale; and the deed file's borough column is not the property's borough, so borough is taken from each document's lot.

## Photo stamp

Every photo added through the listing form is stamped with the logo in its lower right corner in the browser, before it is uploaded, and brought down to 2,400 pixels on the long side. The site never receives the unstamped original. The stamp image is `public/logo-stamp.svg`. Someone who bypasses the form and calls the upload address directly could add an unstamped photo to their own listing; admin review is the check on that.
