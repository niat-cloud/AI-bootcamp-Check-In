# Event Check-In & Smart Team Seat Allocation

Check-in for offline AI Bootcamp events across many locations. A student scans the event's QR code, enters their phone number, confirms their details and gets a permanent, balanced, random team + seat + room.

- **Event page (public):** `/<location>/<event>`, for example `/hyderabad/18-oct-2026`. A second event at the same location on the same day gets `-2`. Print its QR code from Event Setup.
- **Live events (public):** `/` lists every event whose check-in is open.
- **Gate kiosk (admin only):** `/gate/<event id>`. Volunteers search by name or phone. It needs an admin of that location signed in on the device.
- **Admin:** `/admin`. Location admins request access at `/admin/signup`.

## Roles

- **Super admin:** creates locations, approves or rejects access requests, assigns locations to admins, can disable accounts, and sees every location (Platform → All Locations, Locations, Admins).
- **Location admin:** everything for their own locations only: event setup, import, rooms & teams, dashboard, participants, export. Other locations' events behave as if they don't exist.

The super admin account is created on the first sign-in from `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD` (falling back to `ADMIN_EMAIL` / `ADMIN_PASSWORD`, then `admin@niat.edu` / `admin123`). With the built-in default password, the first sign-in has to set a new one. Passwords are stored hashed (scrypt). Changing the environment variables later doesn't change an existing account.

## Setup

```bash
cp .env.example .env        # set DATABASE_URL to your managed Postgres (Neon / Supabase / Render …)
npm install
npm run migrate             # create tables (the dev server also runs migrations on startup)
npm run dev                 # API on :4000, web app on http://localhost:5173
```

## Event workflow

1. **Super admin → Locations:** add each city or campus. Its link name starts every event URL there.
2. **Admin → Event Setup:** create the event (location, date, expected students, team size, seat labels), then add rooms with capacity and priority. The public link and QR code appear right away.
3. **Participants arrive by themselves.** A check-in event lists everyone registered in its city who hasn't attended yet (see [Registrations](#registrations)). To add people who aren't in the registrations sheet, use **Admin → Import Participants:** upload `.xlsx` / `.csv` (Name, Phone, School/College and Source; Class, Parent Phone and Area are optional, in any column order), or copy the list from a previous event of the same location.
   - **Source** is the marketing channel the person came through (CBA, Pass, DM, Outbound …). Only admins see it: it is on the dashboard, the participants list and the export, and never on the student check-in pages. Re-importing a file fills in or corrects the source of people already on the list.
   - The dashboard's **Marketing** tab ranks sources by show-up rate (registered → arrived), lists the top areas and schools, and has a **call list** of registered people who haven't arrived yet (filter by source, export as CSV). Areas come from the Area column, and students give theirs when they check in.
4. **Activate** the event. This opens the event page and the gate kiosk. Team size, seat labels, the location and the link are fixed after this. Rooms and their capacity can still change.
5. **Check-in:** students enter their phone number on the event page.
   - **Registered:** they check their details and confirm.
   - **Known from an earlier event:** their details are pre-filled.
   - **New:** they fill in a short form.

   They then get a seat. Reopening the link on the same phone shows the seat again. When every seat is taken they go on the waiting list until capacity is added (Rooms & Teams → Auto-Allocate).
6. **Dashboard → Live operations** during the event: what needs attention now (waiting list, last seats, quiet periods), arrivals per time slot with a forecast of when seats run out, the live check-in feed, room and table occupancy. It refreshes every 5 seconds.
7. **Projects & AI Judging:**
   - **Student page:** `/<location>/<event>/project` (or click "Show QR on screen" in Admin → Projects to project the room QR with live progress bar and countdown).
   - **Submission flow:** teams select their room (auto-selected when scanning a room QR), pick their team number, select their name from team members, choose a theme, describe the problem statement, and paste their published Lovable link. Editor links (`lovable.dev/projects/...`) and unrendered preview links are rejected with instructions to click Publish.
   - **Admin controls:** per-room submission window controls (Open with 15–90 min deadline, +10 min, Close, Open all rooms). Submissions after deadline are accepted and flagged as late; Close is the hard stop.
   - **AI scoring:** automatically evaluates submissions in the background (OpenAI first, then Gemini, then Claude, using whichever keys are set) against 5 rubric criteria (Problem Clarity, Solution Fit, Working App & Experience, Creativity & Wow Factor, Impact & Usefulness, /50 total). Rendered screenshots and page text are captured via Browserless.
   - **Judges review & ranking:** ranked shortlist table per room with flags (duplicate links, late, un-evaluable, failed). Judges can override scores with notes, disqualify, re-queue, select Winner / Runner-up / 2nd Runner-up ("Fill from top 3"), lock room results, and export all results to CSV.
8. **Complete** the event when it's over. Data stays available for export.

Several events (in different locations, or the same one) can be live at the same time. Each event has its own lock, so they never slow each other down.

## Registrations

Every sign-up from the registration page lives in one table, `registrations`, whatever the city. The Google Sheet sends new rows every minute; [`integrations/google-sheet`](integrations/google-sheet/README.md) has the script and a guide for the person who manages the sheet. The server needs `REGISTRATION_SYNC_KEY`.

- **City, not slot, decides the list.** Most people miss the slot they booked and are called for a later one, so an event lists everyone in its city who hasn't checked in at any event. The slot is shown as a label and a filter: *booked this date*, *missed an earlier slot*, *booked a later slot*.
- **Counts stay honest.** People who booked another date count towards an event only once they arrive, and the show-up rate compares only this date's bookings.
- **An event's city** is its location's City field, or the city in its name, so *Hyderabad – Madhapur* uses Hyderabad's registrations.
- **Unknown places** wait under **Admin → Registrations** until the super admin picks a city, which is remembered. An area or a blank counts as Hyderabad for slots up to 18 Oct 2026, when events ran only there (`server/src/lib/cities.ts`).
- **Changes made by hand win.** Someone removed from an event isn't added back, and an imported person stays. Details given at check-in are never overwritten by the sheet.
- **When an event is completed,** people who were only invited leave its list, and those who attended leave the lists of the city's other open events.
- The automatic list can be switched off per event on the Import page. Events created before this feature have it off. College events never use it.

### The Registrations page

**Admin → Registrations** opens on a dashboard with everything on one page; each part of it has a view of its own with the rest. The filters (state or city, date, source, invite code) are part of the address, so a filtered page can be shared. Location admins see only their own cities.

| View | What it shows | Built from |
| --- | --- | --- |
| **Dashboard** | The totals, how full the next event will be, whom to call, and the main points of the views below | `server/src/services/registrationsDashboard.ts` |
| **Regions** | Where do people register, turn up and come from? | `server/src/services/registrationInsights.ts`, areas in `server/src/lib/areas.ts` |
| **Who brings people** | Which callers and sources bring people who come? | `registrationInsights.ts` |
| **Past events** | How full were the rooms, and who was in them? | `registrationInsights.ts` |
| **Registered people**, **Attendees** | The lists behind the numbers, with a CSV export | `registrationInsights.ts` |

What the numbers mean, everywhere on the page (`server/src/lib/metrics.ts`):

- **Show-up** is the people who came on the date they booked, out of those whose date had a check-in event. For anyone else nobody recorded whether they came, so they are neither "came" nor "missed". Below 20 people it is written "8 of 17", not as a percentage.
- **Likely to come** = (bookings up to yesterday + the bookings that usually still arrive in the days left) × everyone who attended ÷ everyone booked, over the city's last six events. It needs three past events with at least 20 bookings each and appears seven days before the date. The range is 0.7 to 1.4 times the estimate. Replayed on six past events it was typically 11–13% off at two to four days before, 20% at five and 32% at seven.
- **Against average** is how many more or fewer of someone's students came than each event's average would give, so callers in different cities can be compared. The words "more" and "fewer than usual" need at least 20 people and a difference of more than two standard deviations.
- **Areas** come from what attendees typed at check-in, grouped into zones. They show who came, not where demand is: the registration form doesn't ask for an area.

Good to know:

- **The dates ahead** are about everyone booked for them, so the dashboard leaves them out while a date, source or invite code is chosen.
- **People to call** opens two lists, also under *Registered people*: those who booked more than a week ahead for an event in the next seven days, and those whose date in the last 14 days had no recorded check-in and who haven't booked a later one. Fewer than five people are not mentioned on the dashboard.
- **An invite code is a person who calls students.** The super admin adds their name under *Who brings people*, and it then appears everywhere the code does. A student counts for the code of their latest registration.
- **Someone who attended before and comes back** is shown as *Came again*, never as a walk-in, and stays credited to whoever brought them. If they register for the new date they are on its list like anyone else. The page also looks up each walk-in's number, so a person the desk added by hand counts as registered if they had registered.
- **Dates in the sheet** come both month first and day first ("1/12/2026" can be 1 December). The slot settles which one it is: people register at most three weeks ahead (`parseTimestamp` in `server/src/lib/registrationRow.ts`).

To check or load an exported sheet by hand: `npm run registrations:load -- "path/to/file.tsv"` prints a report and saves nothing; add `--write` to save.

## WhatsApp links and classroom slides

On **Event Setup → Slides**, an admin gives a room's two links, the WhatsApp group and the feedback form, and presses
**Generate slides**. The room gets its own copy of one master Google Slides deck with the QR codes (made here with the
open-source `qrcode` library), its name and its submission link. The award slides say "To be announced" until the winners
and the Active Champ are saved on the Projects page; then the same slides are updated. **Announce winners** reveals them
full screen straight away, without waiting for the slides.

Google Slides can't be changed by the server directly, so a small script inside the master deck asks the platform what is
due, does it and reports back. Connect it once: **Platform → Classroom slides**, then
[`integrations/google-slides`](integrations/google-slides/README.md).

- Slides are kept up to date until the end of the event's day, and left alone after that.
- The event itself can also have a WhatsApp community link; its QR code can be downloaded on the same card.
- `server/src/services/slides.ts` decides what each room's slides should show; `Code.gs` only fills in marked places.

## College events (no check-in)

For a group from one college (for example 200 students who sit in their own classrooms), choose **College event (no check-in)** under *Kind of event* in Event Setup. It is fixed once the event is activated.

1. **Import the college's list** with Name, Phone and **Classroom** (School/College, Class and Source are optional). Each classroom name becomes a room of the event. Rows without a classroom are not imported.
2. **Activate.** No tables or seats are created, and the event link opens the project page directly (there is no check-in).
3. **Projects → Open submissions** per classroom, as for any event.
4. **One student per team (the lead) submits:** they choose their classroom, enter their own number (it must be on the list for that classroom), add their teammates from the classroom's list (search by name, the last 4 digits or the full number), then fill in the project and submit. Teams have up to *Team size* students. Classmates already in a submitted team can't be picked again. The team appears as *Team 1, Team 2 …* in its classroom, and AI scoring, judging, winners and export work as usual.
5. The Projects page shows, per classroom, the students **not in a team yet**. Removing a team's submission also dissolves the team, so its students can form a team and submit again.

## How seats are allocated

- **Tables:** each room holds `floor(capacity / team size)` full tables, plus one smaller table for any leftover seats. Table numbers restart at Team 1 in every room.
- **Rooms** fill strictly in priority order.
- **Active team pool:** only the first *N* tables of a room are open at the start. When those reach the configured fill level (60% by default), the next *N* tables open.
- **Random but balanced:** each arriving student goes to a random table among the open tables with the fewest people. Within a table, seats fill A → B → C.
- **Permanent:** each assignment runs in one database transaction that locks the event row. Unique constraints guarantee one seat per participant and one participant per seat. Repeating a request returns the same seat.

## Tests

```bash
npm test     # unit tests; with DATABASE_URL set, also the full DB scenarios (in a temporary schema that is dropped afterwards)
```

## Deploy (Vercel + Supabase)

1. Import the GitHub repo in Vercel (Framework preset: **Other**, root directory: the repo root). `vercel.json` already sets:
   - the build command
   - the output directory (`client/dist`)
   - the `/api` serverless function
   - the Seoul region (`icn1`), next to the Supabase database
2. Add these environment variables in Vercel → Settings → Environment Variables:
   - `DATABASE_URL`: the Supabase **Transaction pooler** connection string (port **6543**). Write any `@` in the password as `%40`.
   - `DATABASE_SSL` = `true`
   - `AUTH_SECRET`: a long random string that signs admin sessions. If it isn't set, a key derived from `DATABASE_URL` is used.
   - `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD`: the first super admin. **Required in production**: the server refuses to create a super admin with the documented default password on Vercel.
   - `REGISTRATION_SYNC_KEY`: a long random string that lets the registrations Google Sheet send new sign-ups (see [Registrations](#registrations)). Until it is set, nothing can be sent in.
   - `EVENT_TIMEZONE` = `Asia/Kolkata` (optional)
   - `ANTHROPIC_API_KEY` (main), `OPENAI_API_KEY` and/or `GEMINI_API_KEY`: API keys for AI project scoring. Every provider with a key is used in that order: if one fails for a project, the next one scores it. `PROJECT_EVAL_MODEL` (Claude, default `claude-sonnet-5-5`), `OPENAI_MODEL` and `GEMINI_MODEL` pick the models.
   - `PROJECT_EVAL_BUDGET_USD` (default `10`): spending limit for Claude scoring across all events. Each evaluation records its tokens and cost; the Projects page shows the spend, and scoring stops once the limit is reached. A typical project costs about $0.017 on Sonnet 5.5 (about 3,700 tokens in, 1,000 out).
   - `BROWSERLESS_TOKEN` (optional): Browserless headless browser token to render client-side Lovable apps and capture screenshots for the AI evaluator.
3. Deploy. **Migrations apply themselves**: the first request on each new deploy brings the database up to that deploy's migrations before anything is served, so the code never runs against an older schema. Several instances starting at once are safe (they take turns through a database lock). Set `AUTO_MIGRATE=false` in Vercel to turn this off and run `npm run migrate` by hand instead. A local `npm run dev` pointed at a remote database never migrates it unless `ALLOW_REMOTE_MIGRATE=1` is set.
4. Open `/api/health`. It answers `{"ok":true,"db":"up","migration":"…"}`; the migration name should match the newest file in `server/src/db/migrations`.

**Rule for new migrations:** keep them additive (new tables, columns, indexes). A preview deploy or the previous deploy may still be serving against the same database while the new one migrates it, so never rename or drop something the running code uses in the same release.

Note: Vercel limits request bodies to 4.5 MB, which is plenty for participant imports of a few thousand rows.

## Operations (event day)

- **Health:** `GET /api/health` checks the database and reports the schema version. Point a free uptime monitor (UptimeRobot, Better Stack) at it on event days.
- **Tracing a problem:** every API response carries an `x-request-id` header, every error body has `requestId`, and server errors show its last 8 characters to the user as "Ref: …". Each request is one JSON line in the Vercel logs; search for the id. Set `LOG_REQUESTS=false` to silence the per-request lines.
- **Audit:** admin changes (lunch edits, admin approvals and roles, project reviews, awards, result locks, deleted submissions) are stored in the `admin_audit` table; seat changes and removals in `allocation_log`.
- **Signing out everywhere:** changing the password signs the admin out on every other device. `POST /api/admin/auth/logout-all` does the same without a password change (a lost gate laptop).
- **Backups:** confirm Supabase daily backups are on for the project's plan. Before each event and after check-in closes, take a manual copy: `pg_dump "$DATABASE_URL" -Fc -f bootcamp-$(date +%F).dump`, and export the participant list from Admin → Export as a second safety net.
- **Load test:** with `npm run demo` running, `npx tsx demo/loadtest.ts 130 25` simulates 130 walk-ins, 25 at a time, reports p50/p95 per step and checks that no seat was given twice. Then `npm run demo:reset`.
- **CI:** `.github/workflows/ci.yml` builds both apps and runs every test, including the database tests against a Postgres service. In Vercel → Settings → Git, require it to pass before production deploys.

