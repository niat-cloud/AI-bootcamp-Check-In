# Connecting the registrations Google Sheet

For the person who manages the registrations sheet. You do this once, in about 10 minutes. After that,
every new row in the sheet reaches the check-in platform within a minute or two, including people who
register an hour before an event. Nobody imports lists any more.

## Before you start

- **The platform's address:** `https://niataicampcheckin.vercel.app`
- **The sync key.** The platform's owner gives it to you. Share it privately; it lets a sheet add registrations.
- **A Google account that can edit the sheet and will keep access to it.** Use a company (Workspace) account
  if you can: the sync runs under the account that sets it up, and Google gives personal accounts much less
  running time per day.

## Set it up

1. Open the registrations sheet and choose **Extensions → Apps Script**.
2. Delete what is in the editor, paste everything from [`Code.gs`](Code.gs), and press **Save**.
3. Go back to the sheet and reload the page. A **Bootcamp sync** menu appears after a few seconds.
4. Open the tab that receives the registrations, then choose **Bootcamp sync → Set up**.
5. Google asks for permission the first time. It is your own script, so Google shows "Google hasn't verified
   this app": choose **Advanced → Go to … → Allow**. Then choose **Set up** again.
6. Enter the address and the key. The whole sheet is sent once (a few thousand rows take about a minute),
   and a message says how many rows were sent.

## What it does

| When | What is sent |
|---|---|
| Every minute | Rows that are new, or changed among the last 25 |
| Every night around 3 am | The whole sheet, which picks up corrections to older rows |

It only reads the registrations tab and never changes it. Rows it can't use, such as a phone number with
a missing digit, are listed in a tab called **Sync errors** with their row number. Correct them in the
registrations tab and they are picked up by the next nightly send, or straight away with
**Bootcamp sync → Send the whole sheet now**.

## Please keep

- The headings in row 1. Columns can move and new ones can be added, but these four must exist: *Your Name*,
  *Your Mobile Number*, *School/College Location* and *Slot*.
- One city name per registration in *School/College Location*. A drop-down on the form is best. The city
  decides which event a person is listed for.
- The slot written like `Sunday, 3rd January, 2027`.

Deleting a row from the sheet does not delete the person from the platform.

## If something looks wrong

Choose **Bootcamp sync → Status**. It shows when the platform was last reached and the last problem.
Nothing is lost while the sync is stopped: missed rows are sent when it runs again.

| Message | What to do |
|---|---|
| The sync key is not correct | Run **Set up** again with the current key |
| This address has moved | Run **Set up** again with the address in the message |
| The sheet is missing: … | Put that heading back in row 1 |
| Not syncing for your account | Someone else set it up. Ask them, or run **Set up** yourself after they choose **Stop syncing** |

## For developers: sending registrations directly

The registration platform can also call the check-in platform itself, alongside writing to the sheet. The same
person arriving both ways is saved once.

```http
POST https://niataicampcheckin.vercel.app/api/registrations/sync
Authorization: Bearer <sync key>
Content-Type: application/json

{ "registrations": [{
    "name": "Asha Rao", "phone": "9876543210", "college": "Sri Chaitanya", "city": "Hyderabad",
    "slot": "2027-01-03", "standard": "Studying Intermediate 2nd year / 12th standard",
    "stream": "MPC / PCM (Maths Background)", "source": "direct",
    "registeredAt": "2026-12-31T13:44:31+05:30"
}] }
```

Only `name` and `phone` are required, but without a `city` no event lists the person. Also accepted: `address`,
`medium`, `campaign`, `inviteCode`, `url`, `bootcampId`. Up to 1,000 registrations per call. The answer counts
what was `added`, `updated` and `unchanged`, and lists `rejected` ones with the reason. Sending the same
registration again is safe, so retry on any network error or 5xx answer. Call it from a server, never from the
browser: the key must stay secret.
